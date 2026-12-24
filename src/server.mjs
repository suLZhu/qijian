import {listMcpToolCatalog} from './mcpToolCatalog.mjs'
import {upstreamErrorBody,readHttpErrorDetail} from './chatHttpError.mjs'
import {isPrivateMemory} from './memoryPrivacy.mjs'
import { subscriptionFetch, directFetch } from './server/outboundFetch.mjs'
import { createServer } from 'node:http'
import { randomBytes, createHash, timingSafeEqual, createCipheriv, createDecipheriv, randomUUID } from 'node:crypto'
import { isIP } from 'node:net'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { createMcpConnectionPool } from './server/mcpConnectionPool.mjs'
import { DatabaseSync } from 'node:sqlite'
import { mkdirSync, readdirSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { initMemoryIndex, rebuildMemoryIndex, searchMemoryIndex } from './memoryIndex.mjs'
import { initAttachments, saveAttachment, getAttachment, deleteAttachment, listBackupAttachments, restoreBackupAttachments, ATTACH_MAX_BODY } from './server/attachments.mjs'
import { initInbox, addInboxMessage, listInbox, markInboxRead } from './inbox.mjs'
import { createRollingBackup } from './server/backup.mjs'
import { initToolLogs, createToolLog, finishToolLog, listToolLogs } from './toolLog.mjs'
import { initProactive, settings as proactiveSettings, events as proactiveEvents, configure as configureProactive, proactiveTokenUsage, wake as wakeProactive, dismiss as dismissProactive } from './proactive.mjs'
import { migrateDatabase, migrateSnapshot, isValidAssistantId } from './server/identity.mjs'
import { embedTexts, encodeVector, decodeVector, rankByVector } from './server/agent/memoryVectors.mjs'
function memoryVectorConfig(person) {
  const row = db.prepare('SELECT * FROM memory_embed_config WHERE person=?').get(person)
  if (!row || !row.enabled) return null
  let apiKey = ''
  try { apiKey = decryptSecret(row.key_enc) } catch {}
  return { endpoint: row.endpoint, model: row.model, apiKey }
}
// 时间词 → 天数窗口：不依赖模型，纯规则，用来支持「前几天那件事」这类问法。
function parseTimeWindow(text) {
  const rules = [['今天', 1], ['昨天', 2], ['前天', 3], ['这几天', 5], ['前几天', 7], ['上周', 10], ['上个星期', 10], ['上个月', 30], ['前阵子', 30], ['最近', 14]]
  const hit = rules.find(([word]) => String(text || '').includes(word))
  return hit ? hit[1] : 0
}
async function embedRecordById(person, id) {
  const config = memoryVectorConfig(person)
  if (!config) return
  const row = db.prepare('SELECT id,title,content,keywords,category,privacy_level FROM memory_records WHERE id=? AND person=?').get(id,person)
  if (!row||isPrivateMemory(row)) return
  const [vector] = await embedTexts(config, [row.title + '\n' + row.content + '\n' + row.keywords])
  db.prepare('UPDATE memory_records SET embedding=?, embed_model=? WHERE id=? AND person=? AND title=? AND content=? AND keywords=? AND privacy_level=?').run(encodeVector(vector), config.model, id,person,row.title,row.content,row.keywords,row.privacy_level)
}
import { initAgentRuns, createAgentRun, getAgentRun, listAgentRuns } from './server/agent/AgentRunStore.mjs'
import { AgentEventBus } from './server/agent/AgentEventBus.mjs'
import { AgentRunner } from './server/agent/AgentRunner.mjs'
import { initToolPolicies, setPolicy, listPolicies } from './server/agent/ToolPolicy.mjs'
import { decideApproval, isPending } from './server/agent/ApprovalGate.mjs'
import { createChatActivity } from './server/chatActivity.mjs'
import { initProactiveHeat, coolHeat, readHeat, dispatchProactiveRun, recoverInterruptedWakes } from './server/agent/ProactiveHeat.mjs'
import { initMemoryStore, SQLiteMemoryProvider, MEMORY_LIFECYCLES, importMemoryRecords } from './server/agent/MemoryStore.mjs'
import { initMemoryAutoOrganize, autoConfigStatus, saveAutoConfig, maintainMemoryWithoutModel, tickMemoryMaintenance, triggerAutoOrganize } from './server/agent/MemoryAutoOrganize.mjs'
import { initWorkspace, readWorkspaceConfig, saveWorkspaceConfig, runWorkspaceAction } from './server/workspace.mjs'
import { handleSubscriptionChat } from './server/subscriptionChat.mjs'
import { initWidgets, listWidgets, createWidget, updateWidget, deleteWidget } from './server/widgets.mjs'
import { runWebSearch } from './webSearch.mjs'
import { readWebPage } from './webRead.mjs'
import { lookup as dnsLookup } from 'node:dns/promises'
import { injectTimeContext } from './timeContext.mjs'
import { readKeyCandidates, isRetryableKeyStatus } from './vendors.mjs'
import { subscriptionOperations } from './subscriptionOperations.mjs'
import { fetchProviderModels } from './providerModels.mjs'
import { runRouteChat } from './chatRouteRunner.mjs'
import { routeTraceHeader } from './routeFallback.mjs'
import { ensureMcpSchema, listMcpServices, boundMcpIds, replaceMcpBindings, boundMcpService, deleteMcpService } from './server/mcpStore.mjs'
import { exportMcpBackup, restoreMcpBackup } from './server/mcpBackup.mjs'
import { normalizeMcpHeaders } from './mcpCredentials.mjs'
import { exportRecordBackup, restoreRecordBackup } from './server/recordBackup.mjs'
import { hasUnresolvedMemoryWork } from './memoryWorkState.mjs'


// ---- 云端快照 PUT 校验（P1-8/9/10）----
// 纯函数导出供集成测/复用；深形状 + 关键集合缩水 + force 收窄。
// 空读快照自带默认 assistants/memory 键、甚至带 1 条新消息时，旧的
// 「零消息才拒」会被绕过整包覆盖；现在按消息实数与关键集合计数
// 的大幅缩水拒绝，真删除走 intentionalShrink（须带当前 base 戳，
// 客户端先经用户确认），恢复/修复走带意图+新鲜度+内容非空的 force。
const isPlainObj = v => !!v && typeof v === 'object' && !Array.isArray(v)
export function cloudStateShapeProblem(state) {
  if (!isPlainObj(state)) return 'state 不是对象'
  const objField = (k, valueOk) => {
    if (state[k] === undefined) return null
    if (!isPlainObj(state[k])) return k + ' 不是对象'
    for (const [id, v] of Object.entries(state[k])) if (!valueOk(v)) return k + '.' + id + ' 形状无效'
    return null
  }
  const arrField = (k, itemOk) => {
    if (state[k] === undefined) return null
    if (!Array.isArray(state[k])) return k + ' 不是数组'
    for (const v of state[k]) if (!itemOk(v)) return k + ' 元素形状无效'
    return null
  }
  const msgOk = m => isPlainObj(m)
  const convOk = c => isPlainObj(c) && (c.messages === undefined || (Array.isArray(c.messages) && c.messages.every(msgOk)))
  return objField('conversations', v => Array.isArray(v) && v.every(convOk))
    || objField('messages', v => Array.isArray(v) && v.every(msgOk))
    || arrField('assistants', a => isPlainObj(a) && typeof a.id === 'string' && !!a.id.trim())
    || objField('memory', v => typeof v === 'string')
    || objField('memoryEntries', v => Array.isArray(v) && v.every(isPlainObj))
    || objField('prompt', v => typeof v === 'string')
    || objField('worldbook', v => typeof v === 'string')
    || (state.worldEntries === undefined || Array.isArray(state.worldEntries)
      ? arrField('worldEntries', isPlainObj)
      : objField('worldEntries', v => Array.isArray(v) && v.every(isPlainObj)))
    || objField('bindings', isPlainObj)
    || objField('modelConfig', isPlainObj)
    || objField('characters', isPlainObj)
    || objField('userSettings', isPlainObj)
    || objField('mcpConnections', v => Array.isArray(v) && v.every(isPlainObj))
    || objField('activeConversationIds', v => typeof v === 'string')
    || arrField('projects', isPlainObj)
    || arrField('modelProfiles', isPlainObj)
    // themePrefs/chatPool/timeZone 的 null/空串是合并墓碑（删除已
    // 生效），重存时必须放行，否则墓碑落不了云端、旧值复活。
    || (state.themePrefs === undefined || state.themePrefs === null || isPlainObj(state.themePrefs) ? null : 'themePrefs 不是对象')
    || (state.chatPool === undefined || state.chatPool === null || isPlainObj(state.chatPool) ? null : 'chatPool 不是对象')
    || (state.timeZone === undefined || state.timeZone === null || typeof state.timeZone === 'string' ? null : 'timeZone 不是字符串')
}
// 主题默认值（与 src/theme.ts DEFAULT_THEME 对齐）：themePrefs 只数
// 偏离默认的字段，空读快照自带的默认主题壳不算自定义内容。
const CLOUD_DEFAULT_THEME = { theme: 'lavender', font: 'sans', scale: 100, radius: 16, chatBackground: 'theme', chatBgOpacity: 100, bubble: 'soft' }
export function cloudStateCounts(state) {
  const counts = { messages: 0, messageChars: 0, conversations: 0, assistants: 0, memoryEntries: 0, memoryEntryChars: 0, memoryTexts: 0, memoryChars: 0, promptTexts: 0, promptChars: 0, worldbookTexts: 0, worldbookChars: 0, worldEntries: 0, worldEntryChars: 0, bindings: 0, characters: 0, projects: 0, modelProfiles: 0, mcpConnections: 0, modelConfigs: 0, userSettingsChars: 0, themeCustom: 0, chatPoolCustom: 0, timeZoneCustom: 0 }
  if (!isPlainObj(state)) return counts
  // 同数掏空（条目数不变、content 全清）计数看不出，另计正文字数。
  const msgChars = list => list.reduce((n, m) => n + (typeof m?.content === 'string' ? m.content.trim().length : 0), 0)
  let convMessages = 0, convChars = 0
  for (const list of Object.values(state.conversations || {})) if (Array.isArray(list)) {
    counts.conversations += list.length
    for (const c of list) if (Array.isArray(c?.messages)) { convMessages += c.messages.length; convChars += msgChars(c.messages) }
  }
  let legacyMessages = 0, legacyChars = 0
  for (const list of Object.values(state.messages || {})) if (Array.isArray(list)) { legacyMessages += list.length; legacyChars += msgChars(list) }
  // messages 是活跃会话镜像，与 conversations 重叠计数会稀释缩水比；
  // 有会话结构时以会话内消息为准，纯旧快照才用 messages。
  counts.messages = state.conversations !== undefined ? convMessages : legacyMessages
  counts.messageChars = state.conversations !== undefined ? convChars : legacyChars
  counts.assistants = Array.isArray(state.assistants) ? state.assistants.length : 0
  for (const list of Object.values(state.memoryEntries || {})) if (Array.isArray(list)) {
    counts.memoryEntries += list.length
    for (const e of list) if (isPlainObj(e)) for (const k of ['title', 'content'])
      if (typeof e[k] === 'string') counts.memoryEntryChars += e[k].trim().length
  }
  // 文本类（memory/prompt/worldbook）此前只数 memoryTexts 且无规则，
  // 整清不拦（残留 P1-D）；现按非空份数 + 总字数双计，字数防
  // 「留一份短文本、删光其余长文本」绕计数。
  const textCounts = (field, textsKey, charsKey) => {
    for (const v of Object.values(isPlainObj(state[field]) ? state[field] : {}))
      if (typeof v === 'string' && v.trim()) { counts[textsKey] += 1; counts[charsKey] += v.trim().length }
  }
  textCounts('memory', 'memoryTexts', 'memoryChars')
  textCounts('prompt', 'promptTexts', 'promptChars')
  textCounts('worldbook', 'worldbookTexts', 'worldbookChars')
  const worldLists = Array.isArray(state.worldEntries) ? [state.worldEntries]
    : Object.values(state.worldEntries || {}).filter(Array.isArray)
  for (const list of worldLists) {
    counts.worldEntries += list.length
    for (const e of list) if (isPlainObj(e)) for (const k of ['title', 'keywords', 'content'])
      if (typeof e[k] === 'string') counts.worldEntryChars += e[k].trim().length
  }
  // bindings/characters/modelConfig 空读快照自带默认空壳，数键数
  // 看不出自定义被清掉；只数「有实际内容」的份数，1 份被清也拦。
  if (isPlainObj(state.bindings)) for (const v of Object.values(state.bindings))
    if (isPlainObj(v) && (v.modelProfileId || v.keyId || (Array.isArray(v.mcpIds) && v.mcpIds.length))) counts.bindings += 1
  if (isPlainObj(state.characters)) {
    // name 与助手显示名一致是默认卡自带、不算自定义；改过的名字、
    // 头像、语言与描述/定义/开场/备注/标签任一非空都算有内容——
    // 只填了头像/语言/自定义名的卡被清同样要拦。
    const assistantNames = new Map((Array.isArray(state.assistants) ? state.assistants : [])
      .filter(a => isPlainObj(a) && typeof a.id === 'string').map(a => [a.id, String(a.name || '').trim()]))
    for (const [id, v] of Object.entries(state.characters))
      if (isPlainObj(v) && (['description', 'definition', 'greeting', 'notes', 'avatar', 'language'].some(k => typeof v[k] === 'string' && v[k].trim())
        || (typeof v.name === 'string' && v.name.trim() && v.name.trim() !== assistantNames.get(id))
        || (Array.isArray(v.tags) && v.tags.length))) counts.characters += 1
  }
  if (isPlainObj(state.modelConfig)) for (const v of Object.values(state.modelConfig))
    if (isPlainObj(v) && ((typeof v.endpoint === 'string' && v.endpoint.trim()) || (typeof v.model === 'string' && v.model.trim()))) counts.modelConfigs += 1
  if (isPlainObj(state.userSettings)) for (const v of Object.values(state.userSettings))
    if (isPlainObj(v)) for (const [k, x] of Object.entries(v))
      if (k !== 'avatar' && typeof x === 'string') counts.userSettingsChars += x.trim().length
  for (const list of Object.values(isPlainObj(state.mcpConnections) ? state.mcpConnections : {}))
    if (Array.isArray(list)) counts.mcpConnections += list.length
  counts.projects = Array.isArray(state.projects) ? state.projects.length : 0
  counts.modelProfiles = Array.isArray(state.modelProfiles) ? state.modelProfiles.length : 0
  // themePrefs/chatPool/timeZone 此前无缩水规则（残留 P2）：只数
  // 自定义部分——主题偏离默认的字段数、勾选池显式清单（null=全部
  // 是默认、空数组=全不选是显式选择）、非默认时区。空读快照的
  // 默认壳三项皆 0，自定义被整清即命中清零规则。
  if (isPlainObj(state.themePrefs)) for (const [k, v] of Object.entries(state.themePrefs))
    if (v !== undefined && v !== null && v !== '' && CLOUD_DEFAULT_THEME[k] !== v) counts.themeCustom += 1
  if (isPlainObj(state.chatPool)) for (const v of Object.values(state.chatPool))
    if (Array.isArray(v)) counts.chatPoolCustom += 1 + v.filter(x => typeof x === 'string').length
  if (typeof state.timeZone === 'string' && state.timeZone.trim() && state.timeZone.trim() !== 'Asia/Shanghai')
    counts.timeZoneCustom = 1
  return counts
}
// 大幅缩水判定：[键, 标签, prev 下限, 保留比例上限, 最少减少量]。
// 下限压到小库量级（残留 P1-D：19 条消息小库整清此前不拦）：
// 真删除走 intentionalShrink 用户确认，误拦只是多一次确认；
// 小量日常删除（删几条消息/一条世界书/一个预设）仍不触发。
const CLOUD_SHRINK_RULES = [
  ['messages', '聊天消息', 4, 0.5, 3],
  // 正文字数比例比条数宽（0.4）：删一半消息时被删的偏长不误拦，
  // 同数掏空到四成以下/清零才拦。
  ['messageChars', '聊天消息正文', 100, 0.4, 50],
  ['conversations', '会话', 3, 0.5, 2],
  ['assistants', '助手', 1, 1, 1],
  ['memoryEntries', '记忆条目', 4, 0.5, 3],
  ['memoryEntryChars', '记忆条目正文', 100, 0.4, 50],
  // 文本下限压到小文本量级：99 字记忆缩到 1 字、49 字用户设定
  // 缩到 1 字此前都在门槛之下整清不拦（残留 P2 小量近清）。
  ['memoryChars', '长期记忆文本', 30, 0.5, 15],
  ['promptChars', '提示词文本', 30, 0.5, 15],
  ['worldbookChars', '世界书文本', 30, 0.5, 15],
  ['worldEntries', '世界书条目', 3, 0.5, 2],
  ['worldEntryChars', '世界书条目正文', 100, 0.4, 50],
  ['bindings', '模型绑定', 1, 1, 1],
  ['characters', '角色卡', 1, 1, 1],
  ['modelConfigs', '模型配置', 1, 1, 1],
  ['userSettingsChars', '用户设定', 20, 0.5, 10],
  ['projects', '项目', 3, 0.5, 2],
  ['modelProfiles', '模型预设', 2, 0.5, 2],
  ['mcpConnections', 'MCP 连接', 2, 0.5, 2],
  // 配置类只拦整清/大半清：改一两个主题字段、取消几项勾选不触发。
  ['themeCustom', '主题自定义', 3, 0.5, 2],
  ['chatPoolCustom', '勾选池选择', 4, 0.5, 3],
]
// 集合类清零/近清零：prev 再小，整清或只剩 1 条也要确认
// （空读快照的典型形态就是带 0~1 条新数据整包覆盖）。近清零
// 减少量下限 2：3 条消息缩到 1 条（小量近清）同样拦，2→1 的
// 日常删一份仍放行。
const CLOUD_WIPE_KEYS = [
  ['messages', '聊天消息'], ['conversations', '会话'], ['memoryEntries', '记忆条目'],
  ['worldEntries', '世界书条目'], ['projects', '项目'], ['modelProfiles', '模型预设'],
  ['mcpConnections', 'MCP 连接'],
]
const CLOUD_TEXT_WIPE_KEYS = [
  ['messageChars', '聊天消息正文'], ['memoryEntryChars', '记忆条目正文'],
  ['memoryChars', '长期记忆文本'], ['promptChars', '提示词文本'],
  ['worldbookChars', '世界书文本'], ['worldEntryChars', '世界书条目正文'],
  ['userSettingsChars', '用户设定'],
]
// 配置类清零：自定义整清（主题回默认壳/勾选池回 null/时区回默认
// 或缺席）要确认。配置日常来回改，不吃高水位累计——阶梯改配置
// 最后一步整清仍被清零规则拦住，不靠峰值。
const CLOUD_CONFIG_WIPE_KEYS = [
  ['themeCustom', '主题自定义'], ['chatPoolCustom', '勾选池选择'], ['timeZoneCustom', '时区设置'],
]
const CLOUD_PEAK_EXEMPT = new Set(CLOUD_CONFIG_WIPE_KEYS.map(([key]) => key))
export function cloudStateShrinkProblem(prev, next, peaks = null) {
  const before = cloudStateCounts(prev), after = cloudStateCounts(next)
  // peaks = 历史高水位计数（防阶梯缩水：每次保留 51% 分多次删光，
  // 单步不触发、累计过半触发；确认删除/force 后由调用方重置）。
  const peak = isPlainObj(peaks) ? peaks : {}
  const effective = {}
  for (const key of Object.keys(before))
    effective[key] = CLOUD_PEAK_EXEMPT.has(key) ? before[key] : Math.max(before[key], Number(peak[key]) || 0)
  // 全部命中字段一起返回（残留 P1-3：此前只报第一个，ack 它之后
  // 其余整清无人验、确认框也只看到一个数字）。首命中字段平铺在
  // 顶层兼容旧客户端，shrinks 是完整清单，ack 须逐项回显。
  const hits = []
  const seen = new Set()
  const hit = (key, label) => {
    if (seen.has(key)) return
    seen.add(key)
    hits.push({
      key, label: effective[key] > before[key] ? label + '（累计）' : label,
      prev: effective[key], next: after[key],
      ...(effective[key] > before[key] ? { peak: effective[key] } : {}),
    })
  }
  for (const [key, label] of CLOUD_WIPE_KEYS) {
    if (effective[key] >= 1 && after[key] === 0) hit(key, label)
    else if (effective[key] >= 3 && after[key] <= 1 && effective[key] - after[key] >= 2) hit(key, label)
  }
  for (const [key, label] of CLOUD_TEXT_WIPE_KEYS)
    if (effective[key] >= 30 && after[key] === 0) hit(key, label)
  for (const [key, label] of CLOUD_CONFIG_WIPE_KEYS)
    if (before[key] >= 1 && after[key] === 0) hit(key, label)
  for (const [key, label, minPrev, ratio, minDrop] of CLOUD_SHRINK_RULES) {
    if (effective[key] >= minPrev && after[key] < effective[key] * ratio && effective[key] - after[key] >= minDrop)
      hit(key, label)
  }
  if (!hits.length) return null
  return { ...hits[0], shrinks: hits, prevCounts: before, nextCounts: after }
}
// 高水位推进：普通保存取 max（只涨不跌），确认删除的字段以当前
// 计数重置——用户明示删的那项不该被历史峰值反复拦截，未确认的
// 字段峰值不动（献祭字段不能洗掉其他字段的累计缩水账）。
// shrinkAck 回显校验：确认删除/force 缩水须逐项回显服务端算出
// 的全部命中字段 [{key,prev,next},...]（残留 P1-3：只 ack 首个
// 字段整包放行，其余整清无人验）。旧客户端单对象 ack 只在命中
// 恰好一个字段时成立；只置 flag 的盲目自动重试不放行。
export function cloudShrinkAckMatches(ack, shrink) {
  if (!shrink) return false
  const required = Array.isArray(shrink.shrinks) && shrink.shrinks.length ? shrink.shrinks : [shrink]
  const offered = Array.isArray(ack) ? ack : isPlainObj(ack) ? [ack] : []
  return required.every(item => offered.some(entry => isPlainObj(entry) && entry.key === item.key
    && Number(entry.prev) === item.prev && Number(entry.next) === item.next))
}
// 缩水清单人读文案：确认框/错误信息列全每一项，不只首个。
export function cloudShrinkSummary(shrink) {
  const items = Array.isArray(shrink?.shrinks) && shrink.shrinks.length ? shrink.shrinks : shrink ? [shrink] : []
  return items.map(item => item.label + '从云端 ' + item.prev + ' 大幅缩水到 ' + item.next).join('；')
}
// resetKeys 只认已确认缩水的字段（scan77 P1-1 献祭字段）：确认任一
// 字段只重置该字段峰值，其余字段高水位原样保留——此前确认 bindings
// 就把 messages 峰值一并清零，累计删 74% 从未进确认框。true=首次
// 写入全重置；force/确认删除都只传命中且 ack 全对的字段清单。
// 峰值行内容校验（rescan53 P2-1）：主表与滚动备份同口径——
// 只验 plain object 时空对象/全零/无关字段的合法 JSON 会被当
// 「完好」放行，双损坏 force repair 静默按小数据重立峰值、
// 阶梯缩水也复活。完好峰值须：键全是已知计数键、值全是
// 有限非负数、至少一项为正（真峰值由 cloudStateCounts 立，
// 至少 assistants/messages 等一项为正；全零只可能是写坏）。
// 任一不满足按损坏处理：有完好快照时以快照计数为峰值，
// 双损坏时走滚动备份恢复/confirmPeaksReset 明示确认。
const CLOUD_PEAK_KEYS = new Set(Object.keys(cloudStateCounts(null)))
export function cloudShrinkPeaksValid(peaks) {
  if (!isPlainObj(peaks)) return false
  let anyPositive = false
  for (const [key, value] of Object.entries(peaks)) {
    if (!CLOUD_PEAK_KEYS.has(key)) return false
    if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) return false
    if (value > 0) anyPositive = true
  }
  return anyPositive
}
export function cloudShrinkPeaksNext(peaks, counts, resetKeys) {
  if (resetKeys === true || !isPlainObj(peaks)) return { ...counts }
  const reset = new Set(Array.isArray(resetKeys) ? resetKeys : [])
  const out = {}
  for (const key of Object.keys(counts))
    out[key] = reset.has(key) ? (counts[key] || 0) : Math.max(Number(peaks[key]) || 0, counts[key] || 0)
  return out
}
// force 收窄：裸 force:true 不再绕过全部校验。须声明意图
// （restore=备份恢复同步 / repair-cloud=云端损坏用本机修复）、
// 意图时间新鲜（15 分钟内，防残留 flag 跨模式/跨天触发）、
// 且内容非空（只有默认助手+空集合的空读快照不许 force 覆盖）。
export function cloudForceProblem(body, state, now = Date.now()) {
  if (!['restore', 'repair-cloud'].includes(body?.forceIntent)) return 'force 缺少恢复意图（forceIntent），已拒绝覆盖云端'
  const at = Number(body?.forceAt)
  if (!Number.isFinite(at) || Math.abs(now - at) > 15 * 60_000) return 'force 意图已过期或时间无效，已拒绝覆盖云端；请重新恢复/确认后再同步'
  const c = cloudStateCounts(state)
  if (!(c.messages > 0 || c.memoryEntries > 0 || c.worldEntries > 0 || c.projects > 0 || c.modelProfiles > 0 || c.memoryTexts > 0))
    return 'force 快照内容为空（无消息/记忆/世界书等），已拒绝覆盖云端数据'
  return null
}

const password = process.env.AI_HOME_PASSWORD
if (!password || password.length < 16) {
  console.error('AI_HOME_PASSWORD must be set to a password of at least 16 characters.')
  process.exit(1)
}
const secretKey = Buffer.from(process.env.AI_HOME_SECRET_KEY || '', 'hex')
if (secretKey.length !== 32) { console.error('AI_HOME_SECRET_KEY must be a 32-byte hex key.'); process.exit(1) }
const dbPath = resolve(process.env.AI_HOME_DB || './data/ai-home.sqlite')
mkdirSync(dirname(dbPath), { recursive: true, mode: 0o700 })
const db = new DatabaseSync(dbPath)
db.exec(`
  PRAGMA journal_mode=WAL;
  PRAGMA synchronous=FULL;
  -- 多进程共用同一 DB 时写事务排队等锁而非直接 SQLITE_BUSY：
  -- PUT 的 stale 检查在 BEGIN IMMEDIATE 内重读，后到者等先到者
  -- 提交后看到新戳被拒，而不是报错或覆盖（云 PUT 竞态）。
  PRAGMA busy_timeout=5000;
  CREATE TABLE IF NOT EXISTS app_state (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    payload TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  -- 缩水高水位（残留 P1-D 阶梯缩水）：与快照同事务推进，
  -- 确认删除/force 时重置；缺行时以现有快照计数为初始峰值。
  CREATE TABLE IF NOT EXISTS cloud_shrink_peaks (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    peaks TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS mcp_connections (
    id TEXT PRIMARY KEY, person TEXT NOT NULL,
    name TEXT NOT NULL, url TEXT NOT NULL, transport TEXT NOT NULL, enabled INTEGER NOT NULL DEFAULT 1,
    token_enc TEXT NOT NULL, updated_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS memory_embed_config (
    person TEXT PRIMARY KEY, endpoint TEXT NOT NULL, model TEXT NOT NULL,
    key_enc TEXT NOT NULL DEFAULT '', enabled INTEGER NOT NULL DEFAULT 1, updated_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS api_keys (
    person TEXT PRIMARY KEY,
    key_enc TEXT NOT NULL, updated_at TEXT NOT NULL
  );
`)
// 图片附件字节表：与 app_state 快照解耦，避免 Base64 撞 2 MB 整包上限（详见 REVIEW-2026-10-29）。
// 缩水高水位读取：缺行/坏 JSON 时以现有云端快照计数为初始峰值
// （升级前已有大库不因缺峰值被阶梯删光）；prev 为空且无行返回 null。
// source 区分峰值来源（rescan P2-9 双损坏）：row=峰值表完好、
// snapshot=从完好快照计数恢复、none=两处都拿不到（快照损坏且
// 峰值表缺失/损坏），此时重立峰值等于清零累计缩水账，force
// repair 不许静默做——先试滚动备份恢复，恢复不了须明示确认。
function readShrinkPeaksInfo(prev) {
  let corrupt = false
  try {
    const row = db.prepare('SELECT peaks FROM cloud_shrink_peaks WHERE id=1').get()
    if (row) {
      const parsed = JSON.parse(row.peaks)
      // 内容校验与滚动备份同口径（P2-1）：空/全零/无关字段/
      // 负数/非数字的合法 JSON 同样算损坏，不当完好峰值放行。
      if (cloudShrinkPeaksValid(parsed)) return { peaks: parsed, source: 'row', corrupt: false }
      corrupt = true
    }
  } catch { corrupt = true /* 坏峰值按缺行处理，但来源要明示 */ }
  if (prev) return { peaks: cloudStateCounts(prev), source: 'snapshot', corrupt }
  return { peaks: null, source: 'none', corrupt }
}
function readShrinkPeaks(prev) { return readShrinkPeaksInfo(prev).peaks }
// 双损坏时从启动滚动备份恢复峰值：新→旧逐份只读打开，第一份
// 峰值行完好的为准（最新份可能正是双损坏后启动的副本，须往旧
// 找）。只读峰值表、不碰备份其他数据；全坏/无备份返回 null。
function recoverPeaksFromRollingBackups() {
  try {
    const dir = join(dirname(dbPath), 'backups')
    const files = readdirSync(dir).filter(f => /^ai-home-.*\.sqlite$/.test(f)).sort().reverse()
    for (const file of files) {
      let backup = null
      try {
        backup = new DatabaseSync(join(dir, file), { readOnly: true })
        const row = backup.prepare('SELECT peaks FROM cloud_shrink_peaks WHERE id=1').get()
        const parsed = row ? JSON.parse(row.peaks) : null
        if (cloudShrinkPeaksValid(parsed)) return { peaks: parsed, file }
      } catch { /* 这份备份也坏/无峰值表，试更旧的 */ }
      finally { try { backup?.close() } catch { /* 忽略 */ } }
    }
  } catch { /* 无备份目录 */ }
  return null
}
initAttachments(db)
// MCP 5.0：旧版按 person 复制服务；启动时一次性迁移成全局服务 + 独立助手绑定。
ensureMcpSchema(db, readMcpCredentials)
migrateDatabase(db)

// 启动滚动备份：见 server/backup.mjs（VACUUM INTO 一致性快照，保留 5 份，
// 备份失败仅告警、绝不阻断启动）。
createRollingBackup(db, dbPath)
initMemoryIndex(db)
initProactive(db)
initProactiveHeat(db) // needs proactive_events to exist first (adds run_id column on old DBs)
initInbox(db)
initToolLogs(db)
initAgentRuns(db)
recoverInterruptedWakes(db)
initToolPolicies(db)
initMemoryStore(db)
initMemoryAutoOrganize(db)
initWorkspace(db)
initWidgets(db)
const memoryProvider = SQLiteMemoryProvider(db)
const sessions = new Map()
const failures = new Map()
const COOKIE = 'ai_home_session'
const ALLOWED_ORIGIN = process.env.AI_HOME_ALLOWED_ORIGIN || ''
// 会话 Cookie 的 SameSite 属性（Android WebView 跨源访问时需设为 None；默认 Strict 与历史行为一致）。
const COOKIE_SAMESITE = ['Strict', 'Lax', 'None'].includes((process.env.AI_HOME_COOKIE_SAMESITE || '').trim())
  ? (process.env.AI_HOME_COOKIE_SAMESITE || '').trim()
  : 'Strict'
const MAX_BODY = 2 * 1024 * 1024
const SESSION_TTL = 7 * 24 * 60 * 60 * 1000
const passwordHash = createHash('sha256').update(password).digest()
// sessions/failures 有界清理（云 P2）：此前只在登录成功且 >64 时
// 顺手清，攻击持续（无人成功登录）时失败账只涨不缩。现在每次
// 登录尝试都清过期项、另有定期清理；容量超上限时先清过期、仍超
// 则淘汰最早到期的（内存有界优先，单用户正常量级远够不到）。
const AUTH_MAP_CAPS = { sessions: 4096, failures: 2048 }
function pruneAuthMaps(now = Date.now()) {
  for (const [token, session] of sessions) if (session.expires <= now) sessions.delete(token)
  for (const [key, entry] of failures) if (entry.until <= now) failures.delete(key)
  const trim = (map, cap, expiryOf) => {
    if (map.size <= cap) return
    const oldestFirst = [...map.entries()].sort((a, b) => expiryOf(a[1]) - expiryOf(b[1]))
    for (const [key] of oldestFirst.slice(0, map.size - cap)) map.delete(key)
  }
  trim(sessions, AUTH_MAP_CAPS.sessions, session => session.expires)
  trim(failures, AUTH_MAP_CAPS.failures, entry => entry.until)
}
setInterval(() => pruneAuthMaps(), 10 * 60_000).unref()

function send(res, status, body, headers = {}) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', ...(res.corsHeaders || {}), ...headers })
  res.end(JSON.stringify(body))
}
// 附件字节流：id 是 uuid 且内容不可变，可长期私有缓存（仅同源登录态可取，故 private）。
function sendBinary(res, status, buf, contentType, headers = {}) {
  res.writeHead(status, {
    'Content-Type': contentType,
    'Content-Length': buf.length,
    'Cache-Control': 'private, max-age=31536000, immutable',
    'X-Content-Type-Options': 'nosniff',
    ...(res.corsHeaders || {}),
    ...headers,
  })
  res.end(buf)
}
function readBody(req, max = MAX_BODY) {
  return new Promise((resolveBody, reject) => {
    // Buffer 收集后一次解码：逐 chunk 转字符串会把跨 chunk 边界的
    // 多字节中文打成替换字符（大快照 PUT 实测回读多出 �），且
    // byteLength 全量重算 O(n²)。
    const chunks = []
    let bytes = 0
    let settled = false
    req.on('data', chunk => {
      bytes += chunk.length
      if (settled) {
        // 超限已拒绝：继续排空丢弃剩余正文，让处理方把 413 响应
        // 真正发出去（此前 req.destroy() 后响应常发不出去，客户端
        // 只看到连接断开）。远超上限仍在灌则硬断，防无限占用。
        if (bytes > max + 32 * 1024 * 1024) req.destroy()
        return
      }
      if (bytes > max) {
        settled = true
        chunks.length = 0
        reject(Object.assign(new Error('请求内容过大，单次最多 ' + Math.round(max / 1024 / 1024) + ' MB'), { status: 413 }))
        return
      }
      chunks.push(chunk)
    })
    req.on('end', () => {
      if (settled) return
      settled = true
      try { resolveBody(JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}')) }
      catch { reject(Object.assign(new Error('JSON 格式无效'), { status: 400 })) }
    })
    req.on('error', error => { if (!settled) { settled = true; reject(error) } })
  })
}
function cookieValue(req) {
  const header = req.headers.cookie || ''
  for (const part of header.split(';')) {
    const [key, ...value] = part.trim().split('=')
    if (key === COOKIE) return value.join('=')
  }
  return ''
}
function getSession(req, url) {
  const token = authToken(req, url)
  const session = sessions.get(token)
  if (!session) return null
  if (session.expires < Date.now()) { sessions.delete(token); return null }
  session.expires = Date.now() + SESSION_TTL
  return token
}
// 凭证解析：Cookie（Web 同源）→ Authorization: Bearer（Android 局域网跨源 JSON 请求）
// → ?token= 查询参数（EventSource 与 <img> 无法自定义请求头时的降级通道）。
// 三者共用同一张 sessions 表与同一 7 天滑动 TTL，注销即全部失效。
function authToken(req, url) {
  const cookie = cookieValue(req)
  if (cookie) return cookie
  const auth = String(req.headers.authorization || '')
  if (auth.startsWith('Bearer ')) {
    const bearer = auth.slice(7).trim()
    if (bearer) return bearer
  }
  const query = url && url.searchParams ? String(url.searchParams.get('token') || '') : ''
  return query
}
// 转发头只在显式信任反代时读取（AI_HOME_TRUST_PROXY=1）：直连暴露
// 时 cf-connecting-ip/x-forwarded-for/x-forwarded-host 都是客户端
// 可伪造的，信任它们等于登录限流可绕 + CSRF 同源判定可绕。
const TRUST_PROXY = process.env.AI_HOME_TRUST_PROXY === '1'
function sameOrigin(req) {
  const origin = req.headers.origin
  if (!origin) return true
  if (ALLOWED_ORIGIN && origin === ALLOWED_ORIGIN) return true
  try {
    const host = (TRUST_PROXY && (req.headers['x-forwarded-host'] || req.headers['x-original-host'])) || req.headers.host
    return new URL(origin).host === host
  } catch { return false }
}
function encryptSecret(value) {
  const iv = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', secretKey, iv)
  const ciphertext = Buffer.concat([cipher.update(value, 'utf8'), cipher.final()])
  return [iv.toString('hex'), cipher.getAuthTag().toString('hex'), ciphertext.toString('hex')].join(':')
}
function decryptSecret(value) {
  const [iv, tag, ciphertext] = value.split(':')
  const decipher = createDecipheriv('aes-256-gcm', secretKey, Buffer.from(iv, 'hex'))
  decipher.setAuthTag(Buffer.from(tag, 'hex'))
  return Buffer.concat([decipher.update(Buffer.from(ciphertext, 'hex')), decipher.final()]).toString('utf8')
}
function readMcpCredentials(row) {
  const raw = decryptSecret(row.token_enc)
  try {
    const saved = JSON.parse(raw)
    if (saved && typeof saved === 'object' && typeof saved.token === 'string') return saved
  } catch { /* older records store the token as plain text inside the encrypted field */ }
  return { token: raw, headers: {} }
}
function publicMcp(row) {
  const service = { id: row.id, name: row.name, url: row.url, transport: row.transport, enabled: !!row.enabled, updatedAt: row.updated_at }
  try { return { ...service, hasToken: !!readMcpCredentials(row).token } }
  catch { return { ...service, hasToken: null, credentialError: '已保存的 MCP 凭据无法解密' } }
}
function validateRemoteUrl(raw) {
  let u
  try { u = new URL(raw) } catch { throw Object.assign(new Error('MCP 地址格式无效'), { status: 400 }) }
  if (u.protocol !== 'https:') throw Object.assign(new Error('远程 MCP 必须使用 HTTPS'), { status: 400 })
  if (u.username || u.password || !u.hostname || u.hostname === 'localhost' || u.hostname.endsWith('.localhost') || u.hostname.endsWith('.local')) throw Object.assign(new Error('MCP 地址不允许包含凭证或指向本地网络'), { status: 400 })
  if (isIP(u.hostname)) {
    const ip = u.hostname.replace(/^\[|\]$/g, '')
    if (ip === '::1' || ip.startsWith('10.') || ip.startsWith('192.168.') || ip.startsWith('127.') || ip.startsWith('169.254.') || ip.startsWith('172.')) throw Object.assign(new Error('MCP 地址不能指向本地或私有 IP'), { status: 400 })
  }
  return u
}
const mcpConnectionPool = createMcpConnectionPool({
  createClient: async row => {
    const saved = readMcpCredentials(row)
    const token = typeof saved.token === 'string' ? saved.token : ''
    const headers = { ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(saved.headers && typeof saved.headers === 'object' ? saved.headers : {}) }
    const transport = new StreamableHTTPClientTransport(new URL(row.url), { requestInit: { headers, redirect: 'error' } })
    const client = new Client({ name: 'ai-home', version: '0.1.0' }, { capabilities: {} })
    try { await client.connect(transport); return { client } }
    catch (error) { await client.close().catch(() => {}); throw error }
  },
})
async function withMcpClient(row, operation) {
  if (!row || !row.enabled) throw Object.assign(new Error('找不到已启用且绑定当前人物的 MCP 服务'), { status: 404 })
  validateRemoteUrl(row.url)
  // 临时测试连接不进入长期池；已保存配置按 id / updated_at 复用。
  if (!row.id) {
    const tempId = 'test-' + randomUUID()
    try { return await mcpConnectionPool.use(tempId, 'test', row, operation) }
    finally { await mcpConnectionPool.drop(tempId) }
  }
  return mcpConnectionPool.use(row.id, row.updated_at, row, operation)
}

function getClientKey(req) {
  const forwarded = TRUST_PROXY ? (req.headers['cf-connecting-ip'] || req.headers['x-forwarded-for']) : ''
  return String(forwarded || req.socket.remoteAddress || 'unknown').split(',')[0].trim()
}

// Agent run context. Provider credentials are resolved server-side from the
// saved snapshot (endpoint/model) and api_keys (encrypted key) — the request
// body only names *who* is running, never *how* to authenticate.
const agentEvents = new AgentEventBus()
function providerFor(person) {
  const row = db.prepare('SELECT payload FROM app_state WHERE id=1').get()
  let endpoint = '', model = ''
  try {
    const state = migrateSnapshot(JSON.parse(row?.payload || 'null')) || JSON.parse(row?.payload || 'null')
    const cfg = state?.modelConfig?.[person]
    endpoint = String(cfg?.endpoint || '').trim()
    model = String(cfg?.model || '').trim()
  } catch { /* no snapshot yet */ }
  let apiKey = ''
  const keyRow = db.prepare('SELECT key_enc FROM api_keys WHERE person=?').get(person)
  if (keyRow) { try { apiKey = decryptSecret(keyRow.key_enc) } catch { /* undecryptable */ } }
  return { endpoint, apiKey, model }
}
function displayNameFor(person) {
  try {
    const row = db.prepare('SELECT payload FROM app_state WHERE id=1').get()
    const state = JSON.parse(row?.payload || 'null')
    const found = Array.isArray(state?.assistants) ? state.assistants.find(a => a?.id === person) : null
    if (found?.name) return String(found.name)
  } catch { /* fall through */ }
  return person
}
const chatActivity = createChatActivity()
const agentRunner = new AgentRunner({
  db,
  bus: agentEvents,
  providerFor,
  displayNameFor,
  // Run-level deadline: a hung upstream aborts as timed_out, never as a
  // silent success. Tools (30s) and approvals (5min) keep their own limits.
  runTimeoutMs: 5 * 60 * 1000,
  mcpList: row => withMcpClient(row, async client => {
    const tools = await listMcpToolCatalog(params=>client.listTools(params))
    return tools.map(t => ({ name: t.name, description: t.description || '', inputSchema: t.inputSchema }))
  }),
  mcpCall: (row, name, args) => withMcpClient(row, client => client.callTool({ name, arguments: args })),
})
// Proactive answers land in the same inbox the UI already polls.
function deliverProactive(person, content) {
  return addInboxMessage(db, { person, content, kind: 'proactive' })
}
// Timer-task results land in the same inbox too (kind='task_result'), keyed by
// runId so replays can never duplicate a delivered answer.

const apiServer = createServer(async (req, res) => {
  const url = new URL(req.url || '/', 'http://localhost')
  if (!url.pathname.startsWith('/api/')) return send(res, 404, { error: 'not found' })
  // 跨域（Android WebView / 独立部署）：仅当显式配置 AI_HOME_ALLOWED_ORIGIN 且请求 Origin 与之相等时，
  // 才回显 CORS 头并放行凭证；未配置时行为与历史版本完全一致（同源直连，无 CORS 头）。
  if (ALLOWED_ORIGIN && req.headers.origin === ALLOWED_ORIGIN) {
    res.corsHeaders = {
      'Access-Control-Allow-Origin': ALLOWED_ORIGIN,
      'Access-Control-Allow-Credentials': 'true',
      'Access-Control-Expose-Headers': 'X-Route-Used, X-Route-Label, X-Route-Trace',
      'Vary': 'Origin',
    }
  }
  if (req.method === 'OPTIONS') {
    return send(res, 204, {}, res.corsHeaders
      ? { ...res.corsHeaders, 'Access-Control-Allow-Methods': 'GET, POST, PUT, PATCH, DELETE, OPTIONS', 'Access-Control-Allow-Headers': req.headers['access-control-request-headers'] || 'Content-Type, Authorization', 'Access-Control-Max-Age': '600', 'Access-Control-Allow-Private-Network': 'true' }
      : {})
  }
  // 全部写方法查同源（含 PATCH 的 widget/memory record 端点，
  // 此前漏查、只靠 SameSite 兜底，云 P2）。
  if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method) && !sameOrigin(req)) return send(res, 403, { error: '跨站请求已拒绝' })

  if (url.pathname === '/api/session' && req.method === 'GET') {
    const token = getSession(req, url)
    return send(res, 200, { authenticated: !!token })
  }

  if (url.pathname === '/api/login' && req.method === 'POST') {
    // 每次尝试（成功或失败）都清过期账：攻击持续时失败账不再只涨。
    pruneAuthMaps()
    const key = getClientKey(req)
    const entry = failures.get(key)
    if (entry && entry.until > Date.now() && entry.count >= 10) return send(res, 429, { error: '尝试次数过多，请 15 分钟后再试。' })
    try {
      const body = await readBody(req)
      const candidate = createHash('sha256').update(String(body.password || '')).digest()
      if (!timingSafeEqual(candidate, passwordHash)) {
        const next = entry && entry.until > Date.now() ? entry : { count: 0, until: Date.now() + 15 * 60 * 1000 }
        next.count++
        failures.set(key, next)
        pruneAuthMaps()
        return send(res, 401, { error: '密码不正确。' })
      }
      failures.delete(key)
      const token = randomBytes(32).toString('hex')
      sessions.set(token, { expires: Date.now() + SESSION_TTL })
      pruneAuthMaps()
      // token 同时写进响应体：Android WebView 跨源（http://局域网地址）收不到 Secure Cookie，
      // 客户端改用 Authorization: Bearer / ?token= 携带同一凭证；Web 端 Cookie 路径不受影响。
      return send(res, 200, { authenticated: true, token }, { 'Set-Cookie': `${COOKIE}=${token}; Path=/; HttpOnly; SameSite=${COOKIE_SAMESITE}; Secure; Max-Age=${SESSION_TTL / 1000}` })
    } catch (error) { return send(res, error.status || 400, { error: error.message || '请求无效' }) }
  }

  if (url.pathname === '/api/logout' && req.method === 'POST') {
    const token = authToken(req, url)
    sessions.delete(token)
    return send(res, 200, { ok: true }, { 'Set-Cookie': `${COOKIE}=; Path=/; HttpOnly; SameSite=${COOKIE_SAMESITE}; Secure; Max-Age=0` })
  }

  if (!getSession(req, url)) return send(res, 401, { error: '请先登录' })

  // API Key 加密存储：跨设备同步，登录后带回。
  if (url.pathname === '/api/keys' && req.method === 'GET') {
    const rows = db.prepare('SELECT person, key_enc FROM api_keys').all()
    const keys = {}
    for (const row of rows) { try { keys[row.person] = decryptSecret(row.key_enc) } catch { /* skip undecryptable */ } }
    return send(res, 200, { keys })
  }
  function writeApiKey(person, apiKey) {
    if (!isValidAssistantId(person)) throw new Error('人物身份无效')
    if (apiKey.length > 8192) throw new Error('API Key 长度超出限制')
    if (!apiKey) {
      db.prepare('DELETE FROM api_keys WHERE person=?').run(person)
      return false
    }
    db.prepare('INSERT INTO api_keys (person,key_enc,updated_at) VALUES (?,?,?) ON CONFLICT(person) DO UPDATE SET key_enc=excluded.key_enc, updated_at=excluded.updated_at')
      .run(person, encryptSecret(apiKey), new Date().toISOString())
    return true
  }

  if (url.pathname === '/api/keys' && req.method === 'PUT') {
    try {
      const body = await readBody(req)
      const saved = writeApiKey(String(body.person || ''), String(body.apiKey || '').trim())
      return send(res, 200, { ok: true, saved })
    } catch (error) { return send(res, error.status || 400, { error: error.message || '保存 API Key 失败' }) }
  }

  if (url.pathname === '/api/backups/records' && req.method === 'GET') {
    try { return send(res, 200, exportRecordBackup(db)) }
    catch { return send(res, 500, {error:'服务器记录读取失败，备份未保存'}) }
  }

  if (url.pathname === '/api/backups/mcp' && req.method === 'GET') {
    try { return send(res, 200, exportMcpBackup(db, readMcpCredentials)) }
    catch { return send(res, 500, {error:'MCP 凭据无法读取，备份未保存'}) }
  }

  if (url.pathname === '/api/backups/attachments' && req.method === 'GET') {
    return send(res, 200, { version: 1, attachments: listBackupAttachments(db) })
  }

  if (url.pathname === '/api/backups/restore' && req.method === 'POST') {
    try {
      const { keys = {}, memory = {}, attachments = [], mcp, records } = await readBody(req, 64 * 1024 * 1024)
      const isMap = value => value && typeof value === 'object' && !Array.isArray(value)
      if (!isMap(keys) || !isMap(memory)) throw new Error('备份数据格式无效')
      db.exec('BEGIN')
      try {
        for (const [person, key] of Object.entries(keys)) {
          if (typeof key !== 'string') throw new Error('备份 Key 格式无效')
          writeApiKey(person, key.trim())
        }
        for (const [person, records] of Object.entries(memory)) {
          if (!isValidAssistantId(person) || !Array.isArray(records)) throw new Error('备份记忆格式无效')
          for (let offset = 0; offset < records.length; offset += 1000) {
            const batch = records.slice(offset, offset + 1000)
            if (importMemoryRecords(db, person, batch).imported !== batch.length) throw new Error('备份包含无效记忆')
          }
        }
        const restoredAttachments = restoreBackupAttachments(db, attachments)
        const restoredMcp = mcp === undefined ? null : restoreMcpBackup(db, mcp, {encrypt:encryptSecret,validateUrl:validateRemoteUrl,validPerson:isValidAssistantId})
        const restoredRecords = records === undefined ? null : restoreRecordBackup(db, records)
        db.exec('COMMIT')
        if (restoredMcp) for (const id of restoredMcp) void mcpConnectionPool.drop(id)
        return send(res, 200, { ok: true, attachmentsRestored: restoredAttachments, ...(restoredMcp ? {mcpRestored:restoredMcp.length} : {}), ...(restoredRecords !== null ? {recordsRestored:restoredRecords} : {}) })
      } catch (error) {
        db.exec('ROLLBACK')
        throw error
      }
    } catch (error) { return send(res, error.status || 400, { error: error.message || '服务器恢复失败' }) }
  }

  // Shared ledger for both assistants. All routes require the existing authenticated session.
  const subscriptionOperation = subscriptionOperations.get(url.pathname)
  if (req.method === 'POST' && subscriptionOperation) {
    try {
      const { status, data } = await subscriptionOperation(await readBody(req), subscriptionFetch)
      return send(res, status, data)
    } catch (error) {
      return send(res, error.status || 400, { error: error.message || '订阅请求无效' })
    }
  }

  // 代理请求 OpenAI 兼容接口的 /models 列表，绕过浏览器 CORS 限制。
  if (url.pathname === '/api/models' && req.method === 'POST') {
    try {
      const b = await readBody(req)
      const raw = String(b.endpoint || '').trim().replace(/\/+$/, '')
      if (!raw) return send(res, 400, { error: '请先填写 API 地址' })
      const apiKey = String(b.apiKey || '').trim()
      if (!apiKey) return send(res, 400, { error: '请先填写 API Key' })
      if (!/^https?:\/\//i.test(raw)) return send(res, 400, { error: 'API 地址需以 http:// 或 https:// 开头' })
      const customModelsUrl = String(b.modelsUrl || '').trim()
      const target = /^https?:\/\//i.test(customModelsUrl)
        ? customModelsUrl
        : b.accountType !== 'subscription' && b.providerProtocol === 'gemini' ? raw.replace(/\/models$/,'') + '/models' : /\/v1$/.test(raw) ? raw + '/models' : raw + '/v1/models'
      const fetchModels = b.accountType === 'subscription' ? subscriptionFetch : directFetch
      const models = await fetchProviderModels({target,apiKey,protocol:b.accountType === 'subscription' ? '' : b.providerProtocol,fetchImpl:fetchModels,signal:AbortSignal.timeout(15000)})
      return send(res, 200, { models })
    } catch (error) {
      if(error?.problem)return send(res,error.status,error.problem)
      if(error?.status===413||error?.status===400)return send(res,error.status,{error:error.message})
      const msg = error?.name === 'TimeoutError' || error?.name === 'AbortError' ? '请求上游超时' : (error?.cause?.code || error?.message || '请求失败')
      return send(res, 502, { error: '无法连接该接口：' + msg })
    }
  }

  // 代理转发 OpenAI 兼容 chat/completions（含 SSE 流式透传），绕过浏览器 CORS 限制。
  if (url.pathname === '/api/chat' && req.method === 'POST') {
    const controller = new AbortController()
    let finished = false
    res.on('close', () => { if (!finished) controller.abort() })
    let releaseChat = () => {}
    try {
      // 聊天请求可携带图片 base64，上限放宽到 32 MB。
      const b = await readBody(req, 32 * 1024 * 1024)
      if (isValidAssistantId(b.assistantId)) releaseChat = chatActivity.begin(b.assistantId)
      // 订阅账号：ChatGPT/Codex、Claude、Grok 的协议和 OpenAI 兼容接口不同，走专用适配器。
      if (b.subscriptionProtocol) {
        // 与标准链路一致：每次请求都用当前时间重新生成时间上下文。
        if (b.timeEnabled !== false && b.body && Array.isArray(b.body.messages)) {
          b.body.messages = injectTimeContext(b.body.messages, new Date(), b.timeZone)
        }
        const result = await handleSubscriptionChat({
          protocol: String(b.subscriptionProtocol),
          token: String(b.apiKey || ''),
          accountId: String(b.subscriptionAccountId || ''),
          body: b.body,
          res,
          signal: controller.signal,
          fetchImpl: subscriptionFetch,
        })
        finished = true
        if (result.streamed) return
        return send(res, result.status || 200, result.json ?? { error: result.error })
      }
      // 线路模式：前端给同一个逻辑模型配了多条线路时，走共享执行器
      // （主线路优先 → 只对网络/超时/429/部分 5xx 自动 fallback → 最多 3 次）。
      // 没有 routes 时沿用下面的老链路，多 KEY 行为与旧客户端完全一致。
      if ((Array.isArray(b.routes) && b.routes.length) || b.providerProtocol) {
        const routes = Array.isArray(b.routes) && b.routes.length ? b.routes : [{routeId:'provider',label:'供应商',source:'api',endpoint:b.endpoint,chatUrl:b.chatUrl,providerProtocol:b.providerProtocol,apiKeys:readKeyCandidates(b)}]
        const result = await runRouteChat({
          routes, timeEnabled: b.timeEnabled, body: b.body, timeZone: b.timeZone,
          signal: controller.signal, fetchImpl: directFetch, subscriptionFetchImpl: subscriptionFetch,
        })
        if (!result.ok) {
          finished = true
          return send(res, result.status || 502, { ...(result.responseText!==undefined?upstreamErrorBody(result.status,result.responseText):{error:result.error}), routeReport: result.report }, {'X-Route-Trace':routeTraceHeader(result.report)})
        }
        const upstream = result.upstream
        res.writeHead(upstream.status, {
          'Content-Type': upstream.headers.get('content-type') || 'application/json; charset=utf-8',
          'Cache-Control': 'no-cache, no-store',
          'X-Accel-Buffering': 'no',
          ...(res.corsHeaders || {}),
          'X-Route-Trace': routeTraceHeader(result.report),
          'X-Route-Used': String(result.routeId || ''),
          'X-Route-Label': encodeURIComponent(String(result.routeLabel || '')),
        })
        if (upstream.body) {
          try {
            for await (const chunk of upstream.body) { if (!res.write(chunk)) await new Promise(r => res.once('drain', r)) }
          } catch {
            // 流式正文已写出：只结束连接，绝不换线路重生成，避免聊天里出现两遍答案。
          }
        }
        finished = true
        res.end()
        return
      }
      const raw = String(b.endpoint || '').trim().replace(/\/+$/, '')
      if (!raw) return send(res, 400, { error: '请先填写 API 地址' })
      if (!/^https?:\/\//i.test(raw)) return send(res, 400, { error: 'API 地址需以 http:// 或 https:// 开头' })
      // 多 KEY：前端按「备用 → 主号」排好候选，上游 401/额度/限流时自动换下一把。
      // 旧客户端只带 apiKey 时长度为 1，行为与改造前完全一致。
      const apiKeys = readKeyCandidates(b)
      if (!apiKeys.length) return send(res, 400, { error: '请先填写 API Key' })
      const chatBody = b.body
      if (!chatBody || typeof chatBody !== 'object' || Array.isArray(chatBody)) return send(res, 400, { error: '缺少请求体' })
      // 动态时间上下文：每次转发前在服务端用当前时间实时生成，
      // 作为独立的 system 消息放在最前面；不覆盖人物设定/世界书/长期记忆。
      // 流式聊天与工具调用后的续轮都是独立的 /api/chat 请求，因此每轮都拿到当前时间。
      // 前端可在请求体外带 timeZone（IANA 时区名），非法或缺省回退 Asia/Shanghai。
      if (b.timeEnabled !== false) chatBody.messages = injectTimeContext(chatBody.messages, new Date(), b.timeZone)
      const target = /^https?:\/\//i.test(String(b.chatUrl || ''))
        ? String(b.chatUrl).trim()
        : /\/chat\/completions$/.test(raw) ? raw : raw.endsWith('/v1') ? raw + '/chat/completions' : raw + '/v1/chat/completions'
      for (let i = 0; i < apiKeys.length; i++) {
        let upstream
        try {
          upstream = await directFetch(target, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKeys[i]}` },
            body: JSON.stringify(chatBody),
            redirect: 'error',
            signal: controller.signal,
          })
        } catch (error) {
          if (i + 1 < apiKeys.length) continue
          finished = true
          if (res.headersSent) { try { res.end() } catch { /* 连接已断开 */ } return }
          const msg = error?.name === 'TimeoutError' || error?.name === 'AbortError' ? '请求被中断或超时' : (error?.cause?.code || error?.message || '请求失败')
          return send(res, 502, { error: '无法连接该接口：' + msg })
        }
        if (!upstream.ok) {
          const text = await readHttpErrorDetail(upstream)
          if (isRetryableKeyStatus(upstream.status) && i + 1 < apiKeys.length) continue
          finished = true
          return send(res, upstream.status, upstreamErrorBody(upstream.status,text,{secrets:apiKeys}))
        }
        // SSE / 流式响应原样透传给前端，不缓冲。X-Key-Used 便于诊断最终用了第几把。
        res.writeHead(upstream.status, {
          'Content-Type': upstream.headers.get('content-type') || 'application/json; charset=utf-8',
          'Cache-Control': 'no-cache, no-store',
          'X-Accel-Buffering': 'no',
          'X-Key-Used': String(i + 1),
        })
        if (upstream.body) {
          for await (const chunk of upstream.body) { if (!res.write(chunk)) await new Promise(r => res.once('drain', r)) }
        }
        finished = true
        res.end()
        return
      }
      finished = true
      return send(res, 502, { error: '所有 API Key 均未能完成请求' })
    } catch (error) {
      finished = true
      if (res.headersSent) { try { res.end() } catch { /* 连接已断开 */ } return }
      if (error?.status === 413 || error?.status === 400) return send(res, error.status, { error: error.message })
      const msg = error?.name === 'TimeoutError' || error?.name === 'AbortError' ? '请求被中断或超时' : (error?.cause?.code || error?.message || '请求失败')
      return send(res, 502, { error: '无法连接该接口：' + msg })
    } finally { releaseChat() }
  }

  // Tool call execution log. Rows are written by the frontend only at real tool
  // call sites; the server re-redacts every stored argument and result anyway.
  if (url.pathname === '/api/tool-logs' && req.method === 'GET') {
    try {
      return send(res, 200, { logs: listToolLogs(db, Object.fromEntries(url.searchParams)) })
    } catch (error) { return send(res, error.status || 400, { error: error.message || '读取工具调用记录失败' }) }
  }
  if (url.pathname === '/api/tool-logs' && req.method === 'POST') {
    try {
      const body = await readBody(req)
      return send(res, 201, createToolLog(db, body))
    } catch (error) { return send(res, error.status || 400, { error: error.message || '记录工具调用失败' }) }
  }
  const toolLogMatch = url.pathname.match(/^\/api\/tool-logs\/([0-9a-f-]{36})$/)
  if (toolLogMatch && req.method === 'PUT') {
    try {
      const body = await readBody(req)
      return send(res, 200, finishToolLog(db, toolLogMatch[1], body))
    } catch (error) { return send(res, error.status || 400, { error: error.message || '更新工具调用记录失败' }) }
  }

  if (url.pathname === '/api/mcp/test' && req.method === 'POST') {
    try {
      const body = await readBody(req)
      const remote = validateRemoteUrl(String(body.url || '').trim())
      const token = String(body.token || '').trim()
      if (token.length > 8192) return send(res, 400, { ok: false, error: 'Token 长度超出限制' })
      const row = { url: remote.toString(), token_enc: encryptSecret(JSON.stringify({ token, headers: {} })), enabled: 1 }
      const tools = await withMcpClient(row, client => listMcpToolCatalog(params=>client.listTools(params)))
      return send(res, 200, { ok: true, count: tools.length })
    } catch (error) { return send(res, error.status || 502, { ok: false, error: error.message || '连接失败' }) }
  }
  if (url.pathname === '/api/mcp' && req.method === 'GET') {
    return send(res, 200, { connections: listMcpServices(db).map(publicMcp) })
  }
  if (url.pathname === '/api/mcp/bindings' && req.method === 'GET') {
    const person = url.searchParams.get('person')
    if (!isValidAssistantId(person)) return send(res, 400, { error: '人物身份无效' })
    return send(res, 200, { connectionIds: boundMcpIds(db, person) })
  }
  if (url.pathname === '/api/mcp/bindings' && req.method === 'PUT') {
    try {
      const body = await readBody(req)
      if (!isValidAssistantId(body.person)) return send(res, 400, { error: '人物身份无效' })
      const connectionIds = replaceMcpBindings(db, body.person, body.connectionIds)
      return send(res, 200, { connectionIds })
    } catch (error) { return send(res, error.status || 400, { error: error.message || '保存 MCP 绑定失败' }) }
  }
  if (url.pathname === '/api/mcp' && req.method === 'POST') {
    try {
      const body = await readBody(req)
      const name = String(body.name || '').trim().slice(0, 120)
      const remote = validateRemoteUrl(String(body.url || '').trim())
      const transportType = body.transport || 'httpStream'
      if (transportType !== 'httpStream') return send(res, 400, { error: '当前版本仅支持 Streamable HTTP 连接' })
      const token = String(body.token || '').trim()
      if (token.length > 8192) return send(res, 400, { error: 'Token 长度超出限制' })
      const customHeaders = normalizeMcpHeaders(body.headers)
      if (!name) return send(res, 400, { error: '请填写服务名称' })
      const id = randomUUID(), updatedAt = new Date().toISOString()
      db.prepare('INSERT INTO mcp_connections (id,name,url,transport,enabled,token_enc,updated_at) VALUES (?,?,?,?,1,?,?)').run(id, name, remote.toString(), transportType, encryptSecret(JSON.stringify({ token, headers: customHeaders })), updatedAt)
      const row = db.prepare('SELECT * FROM mcp_connections WHERE id=?').get(id)
      return send(res, 201, { connection: publicMcp(row) })
    } catch (error) { return send(res, error.status || 400, { error: error.message || '保存 MCP 配置失败' }) }
  }
  const mcpMatch = url.pathname.match(/^\/api\/mcp\/([a-f0-9-]+)(?:\/(tools|call))?$/)
  if (mcpMatch && req.method === 'DELETE' && !mcpMatch[2]) {
    const result = deleteMcpService(db, mcpMatch[1])
    if (result.changes) void mcpConnectionPool.drop(mcpMatch[1])
    return result.changes ? send(res, 200, { ok: true }) : send(res, 404, { error: '未找到 MCP 服务' })
  }
  if (mcpMatch && req.method === 'PUT' && !mcpMatch[2]) {
    try {
      const body = await readBody(req)
      const row = db.prepare('SELECT * FROM mcp_connections WHERE id=?').get(mcpMatch[1])
      if (!row) return send(res, 404, { error: '未找到 MCP 服务' })
      const name = String(body.name ?? row.name).trim().slice(0, 120)
      if (!name) return send(res, 400, { error: '请填写服务名称' })
      const remote = validateRemoteUrl(String(body.url ?? row.url).trim())
      const enabled = body.enabled === undefined ? row.enabled : Number(Boolean(body.enabled))
      const token = body.token === undefined ? null : String(body.token || '').trim()
      if (token !== null && token.length > 8192) return send(res, 400, { error: 'Token 长度超出限制' })
      const updatedAt = new Date().toISOString()
      if (token === null && body.headers === undefined) {
        db.prepare('UPDATE mcp_connections SET name=?, url=?, enabled=?, updated_at=? WHERE id=?').run(name, remote.toString(), enabled, updatedAt, mcpMatch[1])
      } else {
        const current = readMcpCredentials(row)
        const headers = body.headers === undefined ? normalizeMcpHeaders(current.headers) : normalizeMcpHeaders(body.headers)
        db.prepare('UPDATE mcp_connections SET name=?, url=?, enabled=?, token_enc=?, updated_at=? WHERE id=?').run(name, remote.toString(), enabled, encryptSecret(JSON.stringify({token:token === null ? current.token : token,headers})), updatedAt, mcpMatch[1])
      }
      void mcpConnectionPool.drop(mcpMatch[1])
      const next = db.prepare('SELECT * FROM mcp_connections WHERE id=?').get(mcpMatch[1])
      return send(res, 200, { connection: publicMcp(next) })
    } catch (error) { return send(res, error.status || 400, { error: error.message || '更新 MCP 配置失败' }) }
  }
  if (mcpMatch && req.method === 'POST' && ['tools','call'].includes(mcpMatch[2])) {
    try {
      const body = await readBody(req)
      const person = body.person
      if (!isValidAssistantId(person)) return send(res, 400, { error: '必须指定人物身份' })
      const row = boundMcpService(db, person, mcpMatch[1])
      if (!row) return send(res, 404, { error: '此 MCP 未启用或没有绑定到当前助手' })
      if (mcpMatch[2] === 'tools') {
        const tools = await withMcpClient(row, client => listMcpToolCatalog(params=>client.listTools(params)))
        return send(res, 200, { tools: tools.map(t => ({ name: t.name, description: t.description || '', inputSchema: t.inputSchema })) })
      }
      const toolName = String(body.name || '')
      if (!toolName || toolName.length > 200) return send(res, 400, { error: '工具名称无效' })
      const args = body.arguments && typeof body.arguments === 'object' && !Array.isArray(body.arguments) ? body.arguments : {}
      const result = await withMcpClient(row, async client => {
        const available = await listMcpToolCatalog(params=>client.listTools(params))
        if (!available.some(t => t.name === toolName)) throw Object.assign(new Error('该工具不属于当前人物绑定的 MCP 服务'), { status: 403 })
        return await client.callTool({ name: toolName, arguments: args })
      })
      return send(res, 200, { result })
    } catch (error) { return send(res, error.status || 502, { error: error.message || 'MCP 调用失败' }) }
  }

  if (url.pathname === '/api/tasks' || url.pathname.startsWith('/api/tasks/') || url.pathname === '/api/workflows/manage')
    return send(res, 410, { error: '旧定时任务已停用，请使用设置中的工作流' })

  if (url.pathname === '/api/inbox' && req.method === 'GET') {
    const since=url.searchParams.get('since')||''
    if(since.length>50)return send(res,400,{error:'参数无效'})
    return send(res,200,{messages:listInbox(db,since)})
  }
  if (url.pathname === '/api/inbox/test' && req.method === 'POST') {
    try {
      const body=await readBody(req)
      if(!isValidAssistantId(body.person))return send(res,400,{error:'无效人物'})
      // Explicitly labelled diagnostic content, never impersonate a model.
      return send(res,200,{message:addInboxMessage(db,{person:body.person,content:'【通知测试】这是一条系统测试消息，不是 AI 自主生成的内容。',kind:'test'})})
    } catch(error){return send(res,400,{error:error.message})}
  }
  if (url.pathname === '/api/inbox/read' && req.method === 'POST') {
    try {
      const body=await readBody(req)
      if(typeof body.id!=='string'||body.id.length>100)return send(res,400,{error:'参数无效'})
      return send(res,200,{ok:markInboxRead(db,body.id)})
    } catch(error){return send(res,400,{error:error.message})}
  }

  if (url.pathname === '/api/proactive' && req.method === 'GET') {
    const person=url.searchParams.get('person')
    if(!isValidAssistantId(person))return send(res,400,{error:'无效人物'})
    return send(res,200,{settings:proactiveSettings(db,person),events:proactiveEvents(db,person),heat:readHeat(db,person),tokenUsage:proactiveTokenUsage(db,person)})
  }
  if (url.pathname === '/api/proactive' && req.method === 'POST') {
    try {
      const body=await readBody(req)
      if(!isValidAssistantId(body.person))return send(res,400,{error:'无效人物'})
      if(body.action==='configure'){
        const updated=configureProactive(db,body.person,body)
        if(!updated.enabled){
          const running=db.prepare("SELECT id FROM agent_runs WHERE assistant_id=? AND source='proactive' AND status='running'").all(body.person)
          for(const row of running)agentRunner.cancel(row.id)
        }
        return send(res,200,{settings:updated})
      }
      if(body.action==='wake'){
        if(body.automatic===true)return send(res,200,{queued:false,reason:'旧自动唤醒已停用'})
        const woken=wakeProactive(db,body.person,{manual:true})
        // Manual wake also runs for real through the shared Runner, so the
        // request is explicit and does not re-enable automatic wake.
        if(woken.queued)dispatchProactiveRun({db,runner:agentRunner,bus:agentEvents,deliver:deliverProactive,person:body.person,eventId:woken.id,reason:woken.reason})
        return send(res,200,woken)
      }
      if(body.action==='cool')return send(res,200,{heat:coolHeat(db,body.person)})
      if(body.action==='dismiss')return send(res,200,{ok:dismissProactive(db,body.person,String(body.id||''))})
      return send(res,400,{error:'未知操作'})
    } catch(error){return send(res,400,{error:error.message||'操作失败'})}
  }

  // 记忆向量：配置读取 + 补算 + 检索（逻辑在 server/agent/memoryVectors.mjs）
  // 自动整理策略：轮数 / 字数 / 天数，任一满足就整理新增对话（写候选，不直接转正式）
  if (url.pathname === '/api/memory/auto-config' && req.method === 'GET') {
    const person = url.searchParams.get('person')
    if (!isValidAssistantId(person)) return send(res, 400, { error: '无效人物' })
    // 附带状态：攒了多少新对话、距离触发还差什么、是否正在整理——面板据此显示进度。
    return send(res, 200, autoConfigStatus(db, person))
  }
  if (url.pathname === '/api/memory/auto-config' && req.method === 'PUT') {
    try {
      const body = await readBody(req)
      if (!isValidAssistantId(body.person)) return send(res, 400, { error: '无效人物' })
      const saved = saveAutoConfig(db, body.person, body)
      return send(res, 200, { enabled: saved.enabled, minMessages: saved.minMessages, minChars: saved.minChars, minDays: saved.minDays, autoConfirm: saved.autoConfirm, rules: saved.rules, autoMerge: saved.autoMerge, archiveAfterDays: saved.archiveAfterDays, lastRunAt: saved.lastRunAt })
    } catch (error) { return send(res, error.status || 400, { error: error.message || '保存失败' }) }
  }
  if (url.pathname === '/api/memory/maintenance' && req.method === 'POST') {
    try {
      const body = await readBody(req)
      if (!isValidAssistantId(body.person)) return send(res, 400, { error: '无效人物' })
      return send(res, 200, {ok:true,maintenance:maintainMemoryWithoutModel(db,body.person,{force:true})})
    } catch (error) { return send(res, error.status || 400, { error: error.message || '维护失败' }) }
  }
  if (url.pathname === '/api/memory/auto-config/run' && req.method === 'POST') {
    try {
      const body = await readBody(req)
      if (!isValidAssistantId(body.person)) return send(res, 400, { error: '无效人物' })
      const result = triggerAutoOrganize({
        db, runner: agentRunner, bus: agentEvents, person: body.person,
        provider: providerFor(body.person), displayName: displayNameFor(body.person), force: true,
      })
      if (result.ok) return send(res, 202, { ok: true, runId: result.runId, messages: result.totalMessages, chars: result.totalChars, reason: result.reason, maintenance:result.maintenance })
      const errors = {
        running: '正在整理中，请稍后再试',
        no_provider: '请先给该助手配置模型（工作区 → 模型设置）',
        policy_denied: 'memory_add 工具被策略设为禁止，无法整理',
        policy_ask: 'memory_add 工具需要人工审批，无法在后台自动整理',
        no_new_messages: '没有需要整理的新对话',
        dispatch_failed: '启动整理失败，请查看运行记录',
      }
      return send(res, 400, { error: errors[result.reason] || '暂时无法整理', reason: result.reason })
    } catch (error) { return send(res, error.status || 400, { error: error.message || '整理失败' }) }
  }

  // 联网搜索：Bing 主源多源兜底，不需要 API Key；只返回标题/真实链接/摘要/来源。
  if (url.pathname === '/api/web/search' && req.method === 'GET') {
    const query = String(url.searchParams.get('q') || '').trim().slice(0, 200)
    if (!query) return send(res, 400, { error: '搜索词不能为空' })
    try {
      const data = await runWebSearch(query, fetch)
      return send(res, 200, data)
    } catch (error) {
      return send(res, 502, { error: error?.message || '搜索失败', attempts: error?.attempts || [] })
    }
  }

  // AI 自主网页阅读：只读公开网、不带登录态；DNS 解析到内网在这里拦。
  if (url.pathname === '/api/web/read' && req.method === 'POST') {
    try {
      const body = await readBody(req)
      const target = String(body?.url || '').trim()
      if (!target) return send(res, 400, { error: '缺少网页 URL' })
      const data = await readWebPage(target, { offset: Number(body.offset) || 0, limit: Number(body.limit) || 6000,
        path: String(body.path || ''), ref: String(body.ref || ''), fetchImpl: fetch,
        resolveHost: async host => (await dnsLookup(host, { all: true })).map(r => r.address) })
      return send(res, 200, data)
    } catch (error) { return send(res, 502, { error: error.message || '网页读取失败' }) }
  }

  // 房间小组件：助手创建后长期存在，只有用户手动删除。
  if (url.pathname === '/api/widgets' && req.method === 'GET') {
    const person = url.searchParams.get('person')
    if (!isValidAssistantId(person)) return send(res, 400, { error: '无效人物' })
    return send(res, 200, { widgets: listWidgets(db, person) })
  }
  if (url.pathname === '/api/widgets' && req.method === 'POST') {
    try {
      const body = await readBody(req)
      if (!isValidAssistantId(body.person)) return send(res, 400, { error: '无效人物' })
      return send(res, 201, { widget: createWidget(db, body.person, body) })
    } catch (error) { return send(res, error.status || 400, { error: error.message || '创建小组件失败' }) }
  }
  const widgetMatch = url.pathname.match(/^\/api\/widgets\/([0-9a-f-]{36})$/)
  if (widgetMatch && req.method === 'PATCH') {
    try {
      const body = await readBody(req)
      if (!isValidAssistantId(body.person)) return send(res, 400, { error: '无效人物' })
      return send(res, 200, { widget: updateWidget(db, widgetMatch[1], body.person, body) })
    } catch (error) { return send(res, error.status || 400, { error: error.message || '更新小组件失败' }) }
  }
  if (widgetMatch && req.method === 'DELETE') {
    try {
      const body = await readBody(req)
      if (!isValidAssistantId(body.person)) return send(res, 400, { error: '无效人物' })
      return send(res, 200, { ok: deleteWidget(db, widgetMatch[1], body.person) })
    } catch (error) { return send(res, error.status || 400, { error: error.message || '删除小组件失败' }) }
  }

  // 本机工作区：读写文件 / Git / 命令。所有路径由服务端限制在配置的根目录内。
  if (url.pathname === '/api/workspace' && req.method === 'GET') {
    const person = url.searchParams.get('person')
    if (!isValidAssistantId(person)) return send(res, 400, { error: '无效人物' })
    return send(res, 200, readWorkspaceConfig(db, person))
  }
  if (url.pathname === '/api/workspace' && req.method === 'PUT') {
    try {
      const body = await readBody(req)
      if (!isValidAssistantId(body.person)) return send(res, 400, { error: '无效人物' })
      return send(res, 200, await saveWorkspaceConfig(db, body.person, body))
    } catch (error) { return send(res, error.status || 400, { error: error.message || '保存失败' }) }
  }
  if (url.pathname === '/api/workspace/run' && req.method === 'POST') {
    try {
      const body = await readBody(req)
      if (!isValidAssistantId(body.person)) return send(res, 400, { error: '无效人物' })
      const result = await runWorkspaceAction({ db, person: body.person, action: String(body.action || ''), args: body.args && typeof body.args === 'object' ? body.args : {} })
      return send(res, 200, { ok: true, result })
    } catch (error) { return send(res, error.status || 400, { error: error.message || '工作区操作失败' }) }
  }

  if (url.pathname === '/api/memory/embed-config' && req.method === 'GET') {
    const person = url.searchParams.get('person')
    if (!isValidAssistantId(person)) return send(res, 400, { error: '无效人物' })
    const row = db.prepare('SELECT person,endpoint,model,key_enc,enabled FROM memory_embed_config WHERE person=?').get(person)
    return send(res, 200, { configured: !!row, endpoint: row?.endpoint || '', model: row?.model || '', hasKey: !!row?.key_enc, enabled: !!row?.enabled })
  }
  if (url.pathname === '/api/memory/embed-config' && req.method === 'PUT') {
    try {
      const body = await readBody(req)
      if (!isValidAssistantId(body.person)) return send(res, 400, { error: '无效人物' })
      const endpoint = String(body.endpoint || '').trim()
      const model = String(body.model || '').trim().slice(0, 120)
      if (!endpoint || !model) return send(res, 400, { error: '请填写向量接口地址和模型名' })
      let parsed
      try { parsed = new URL(endpoint) } catch { return send(res, 400, { error: '地址格式无效' }) }
      if (!['http:', 'https:'].includes(parsed.protocol)) return send(res, 400, { error: '地址必须是 http(s)' })
      const existing = db.prepare('SELECT key_enc FROM memory_embed_config WHERE person=?').get(body.person)
      const apiKey = typeof body.apiKey === 'string' ? body.apiKey.trim() : undefined
      const keyEnc = apiKey ? encryptSecret(apiKey) : (existing?.key_enc || '')
      const enabled = body.enabled === false ? 0 : 1
      db.prepare('INSERT INTO memory_embed_config (person,endpoint,model,key_enc,enabled,updated_at) VALUES (?,?,?,?,?,?) ON CONFLICT(person) DO UPDATE SET endpoint=excluded.endpoint,model=excluded.model,key_enc=excluded.key_enc,enabled=excluded.enabled,updated_at=excluded.updated_at')
        .run(body.person, endpoint, model, keyEnc, enabled, new Date().toISOString())
      return send(res, 200, { configured: true, endpoint, model, hasKey: !!keyEnc, enabled: !!enabled })
    } catch (error) { return send(res, error.status || 400, { error: error.message || '保存失败' }) }
  }
  if (url.pathname === '/api/memory/embed-backfill' && req.method === 'POST') {
    try {
      const body = await readBody(req)
      if (!isValidAssistantId(body.person)) return send(res, 400, { error: '无效人物' })
      const config = memoryVectorConfig(body.person)
      if (!config) return send(res, 400, { error: '请先配置向量模型' })
      const rows = db.prepare("SELECT id,title,content,keywords,category,privacy_level FROM memory_records WHERE person=? AND lifecycle!='archived' AND privacy_level!='L3_intimate' AND (embedding IS NULL OR embed_model!=?) LIMIT 32").all(body.person, config.model).filter(row=>!isPrivateMemory(row))
      if (!rows.length) return send(res, 200, { updated: 0 })
      const vectors = await embedTexts(config, rows.map(row => row.title + '\n' + row.content + '\n' + row.keywords))
      const update = db.prepare('UPDATE memory_records SET embedding=?, embed_model=? WHERE id=?')
      db.exec('BEGIN IMMEDIATE')
      try { rows.forEach((row, index) => update.run(encodeVector(vectors[index]), config.model, row.id)); db.exec('COMMIT') } catch (error) { db.exec('ROLLBACK'); throw error }
      return send(res, 200, { updated: rows.length })
    } catch (error) { return send(res, error.status || 502, { error: error.message || '向量化失败' }) }
  }
  if (url.pathname === '/api/memory/vector-search' && req.method === 'GET') {
    const person = url.searchParams.get('person')
    const query = (url.searchParams.get('q') || '').trim().slice(0, 200)
    if (!isValidAssistantId(person)) return send(res, 400, { error: '无效人物' })
    if (query.length < 2) return send(res, 400, { error: '查询太短' })
    const windowDays = parseTimeWindow(query)
    const config = memoryVectorConfig(person)
    if (!config) return send(res, 400, { error: '请先配置向量模型' })
    try {
      const [queryVector] = await embedTexts(config, [query])
      const rows = db.prepare("SELECT id,title,content,keywords,category,privacy_level,lifecycle,occurred_at,embedding FROM memory_records WHERE person=? AND embedding IS NOT NULL AND lifecycle='active' AND privacy_level!='L3_intimate' LIMIT 500").all(person)
        .filter(row=>!isPrivateMemory(row)).map(row => ({ ...row, embedding: decodeVector(row.embedding) }))
      const since = windowDays ? new Date(Date.now() - windowDays * 86400000).toISOString().slice(0, 10) : ''
      const filtered = since ? rows.filter(row => String(row.occurred_at || '') >= since) : rows
      const ranked = rankByVector(filtered, queryVector, { limit: Number(url.searchParams.get('limit')) || 5 })
        .map(row => ({ id: row.id, title: row.title, content: row.content, lifecycle: row.lifecycle, occurredAt: row.occurred_at || '', similarity: row.similarity }))
      return send(res, 200, { results: ranked, count: ranked.length })
    } catch (error) { return send(res, 502, { error: error.message || '向量检索失败' }) }
  }

  if (url.pathname === '/api/memory/search' && req.method === 'GET') {
    const person = url.searchParams.get('person')
    const query = (url.searchParams.get('q') || '').trim()
    const exclude = url.searchParams.get('exclude') || ''
    if (!isValidAssistantId(person)) return send(res, 400, { error: '无效人物' })
    if (query.length < 2 || query.length > 160) return send(res, 400, { error: '搜索内容长度应为 2 至 160 字' })
    const results = searchMemoryIndex(db, { person, query, exclude, limit: 5 })
    // 向量结果作为附加通道返回，不改变原有 results 结构（旧客户端不受影响）。
    let vectorResults = []
    const vectorConfig = memoryVectorConfig(person)
    if (vectorConfig) {
      try {
        const [queryVector] = await embedTexts(vectorConfig, [query])
        const rows = db.prepare("SELECT id,title,content,category,privacy_level,lifecycle,occurred_at,embedding FROM memory_records WHERE person=? AND embedding IS NOT NULL AND lifecycle='active' AND privacy_level!='L3_intimate' LIMIT 500").all(person)
          .filter(row=>!isPrivateMemory(row)).map(row => ({ ...row, embedding: decodeVector(row.embedding) }))
        vectorResults = rankByVector(rows, queryVector, { limit: 5 }).map(row => ({ id: row.id, title: row.title, content: row.content, lifecycle: row.lifecycle, occurredAt: row.occurred_at || '', similarity: row.similarity }))
      } catch (error) { console.warn('[memory] 向量通道跳过：' + error.message) }
    }
    return send(res, 200, { results, vectorResults, vectorEnabled: !!vectorConfig })
  }

  // ---- Memory governance: lifecycle records + Recall Ledger visibility ----
  if (url.pathname === '/api/memory/records' && req.method === 'GET') {
    const person = url.searchParams.get('person')
    if (!isValidAssistantId(person)) return send(res, 400, { error: '无效人物' })
    const lifecycle = url.searchParams.get('lifecycle') || ''
    if (lifecycle && !MEMORY_LIFECYCLES.includes(lifecycle)) return send(res, 400, { error: '记忆状态无效' })
    const days = Math.min(3650, Math.max(0, Number(url.searchParams.get('days')) || 0))
    const since = days ? new Date(Date.now() - days * 86400000).toISOString().slice(0, 10) : ''
    const limit = Math.min(1000, Math.max(1, Number(url.searchParams.get('limit')) || 100))
    const offset = Math.min(1000000, Math.max(0, Math.trunc(Number(url.searchParams.get('offset')) || 0)))
    let records = memoryProvider.list({ person, lifecycle, limit, offset })
    if (url.searchParams.get('includeEmbedding') === '1') {
      try {
        const vector = db.prepare('SELECT embedding FROM memory_records WHERE id=? AND person=?')
        records = records.map(record => ({...record, embedding: decodeVector(vector.get(record.id, person)?.embedding)}))
      } catch { return send(res, 500, {error:'记忆向量读取失败'}) }
    }
    return send(res, 200, { records: since ? records.filter(record => String(record.occurredAt || '') >= since) : records, days })
  }
  if (url.pathname === '/api/memory/records' && req.method === 'POST') {
    try {
      const body = await readBody(req)
      if (!isValidAssistantId(body.person)) return send(res, 400, { error: '无效人物' })
      // User-created records skip the candidate queue: the user is the confirmation.
      const { record, duplicate } = memoryProvider.propose({ ...body, createdBy: 'user' })
      if (record?.id) embedRecordById(body.person, record.id).catch(error => console.warn('[memory] 自动向量化失败：' + error.message))
      return send(res, duplicate ? 200 : 201, { record, duplicate })
    } catch (error) { return send(res, error.status || 400, { error: error.message || '保存失败' }) }
  }
  // 备份恢复：把记忆按原 id / 生命周期 / 时间戳写回（备份文件由客户端校验）。
  if (url.pathname === '/api/memory/import' && req.method === 'POST') {
    try {
      const body = await readBody(req)
      if (!isValidAssistantId(body.person)) return send(res, 400, { error: '无效人物' })
      return send(res, 200, { ok: true, ...importMemoryRecords(db, body.person, body.records) })
    } catch (error) { return send(res, error.status || 400, { error: error.message || '记忆恢复失败' }) }
  }

  const memoryRecordMatch = url.pathname.match(/^\/api\/memory\/records\/([0-9a-f-]{36})$/)
  if (memoryRecordMatch && req.method === 'GET') {
    const record = memoryProvider.get(memoryRecordMatch[1])
    if (!record) return send(res, 404, { error: '记忆不存在' })
    return send(res, 200, { record })
  }
  if (memoryRecordMatch && req.method === 'PATCH') {
    try {
      const body = await readBody(req)
      if (!isValidAssistantId(body?.person)) return send(res, 400, { error: '无效人物' })
      const record=memoryProvider.edit(memoryRecordMatch[1],body.person,body)
      if(record.lifecycle==='active'&&!record.hasEmbedding)embedRecordById(body.person,record.id).catch(()=>{})
      return send(res,200,{record})
    } catch (error) { return send(res,error.status||400,{error:error.message||'保存记忆失败'}) }
  }
  const memoryTransitionMatch = url.pathname.match(/^\/api\/memory\/records\/([0-9a-f-]{36})\/transition$/)
  if (memoryTransitionMatch && req.method === 'POST') {
    try {
      const body = await readBody(req)
      const id = memoryTransitionMatch[1], lifecycle = String(body.lifecycle || '')
      if (lifecycle === 'archived' && body.automatic === true) {
        if (!isValidAssistantId(body.person)) return send(res, 400, { error: '无效人物' })
        const current=memoryProvider.get(id)
        if (current?.person !== body.person) return send(res,404,{error:'记忆不存在'})
        if (hasUnresolvedMemoryWork(current)) return send(res,200,{record:current,skipped:'unresolved'})
      }
      return send(res, 200, { record: memoryProvider.transition(id, lifecycle) })
    } catch (error) { return send(res, error.status || 400, { error: error.message || '状态变更失败' }) }
  }

  // ---- 图片附件：字节存 sqlite，聊天记录只存 assetId + 稳定 URL，Base64 永不进 app_state 快照 ----
  if (url.pathname === '/api/attachments' && req.method === 'POST') {
    try {
      const body = await readBody(req, ATTACH_MAX_BODY)
      return send(res, 201, saveAttachment(db, { name: body.name, mime: body.mime, data: body.data }))
    } catch (error) { return send(res, error.status || 400, { error: error.message || '附件保存失败' }) }
  }
  const attachmentMatch = url.pathname.match(/^\/api\/attachments\/([0-9a-f-]{36})$/)
  if (attachmentMatch && req.method === 'GET') {
    const row = getAttachment(db, attachmentMatch[1])
    if (!row) return send(res, 404, { error: '附件不存在或已被清理' })
    return sendBinary(res, 200, row.data, row.mime || 'application/octet-stream', { 'Content-Disposition': `inline; filename*=UTF-8''${encodeURIComponent(row.name)}` })
  }
  if (attachmentMatch && req.method === 'DELETE') {
    // 引用安全由前端保证：删除消息后先扫描全部会话+缓发队列，只对无人再引用的 id 调本接口。
    return send(res, 200, { ok: true, deleted: deleteAttachment(db, attachmentMatch[1]) })
  }

  if (url.pathname === '/api/state' && req.method === 'GET') {
    const row = db.prepare('SELECT payload, updated_at FROM app_state WHERE id=1').get()
    if (!row) return send(res, 200, { state: null, updatedAt: null })
    let state
    // 快照损坏绝不能伪装成「无快照」(state:null)：客户端会走首次
    // 迁移把本机初始空状态上传覆盖云端损坏原文。明示 500，客户端
    // 按云端暂不可用保留本地、关闭云写入，等人工修复。
    try { state = JSON.parse(row.payload) } catch { return send(res, 500, { error: '云端快照损坏，已停止同步以免覆盖；可用本机数据修复或修复服务器数据后重试', code: 'cloud-corrupt' }) }
    if (!state || typeof state !== 'object' || Array.isArray(state)) return send(res, 500, { error: '云端快照损坏，已停止同步以免覆盖；可用本机数据修复或修复服务器数据后重试', code: 'cloud-corrupt' })
    // v2 -> v3 (assistantId keys) is persisted once; repeat GETs are no-ops.
    // 迁移写回在 BEGIN IMMEDIATE 内重读重判（云 P2 竞态）：两进程/
    // 两设备同时 GET 时后到者看到已迁移的新行直接返回，不拿旧
    // payload 覆盖期间的 PUT。
    if (migrateSnapshot(state)) {
      db.exec('BEGIN IMMEDIATE')
      try {
        const fresh = db.prepare('SELECT payload, updated_at FROM app_state WHERE id=1').get()
        let freshState = null
        try { freshState = fresh ? JSON.parse(fresh.payload) : null } catch { /* 损坏按下方明示 */ }
        if (!fresh || !isPlainObj(freshState)) {
          db.exec('ROLLBACK')
          return send(res, 500, { error: '云端快照损坏，已停止同步以免覆盖；可用本机数据修复或修复服务器数据后重试', code: 'cloud-corrupt' })
        }
        const migrated = migrateSnapshot(freshState)
        if (!migrated) {
          db.exec('COMMIT')
          return send(res, 200, { state: freshState, updatedAt: fresh.updated_at })
        }
        const updatedAt = new Date(Math.max(Date.now(), (Date.parse(fresh.updated_at) || 0) + 1)).toISOString()
        db.prepare('UPDATE app_state SET payload=?, updated_at=? WHERE id=1').run(JSON.stringify(migrated), updatedAt)
        db.exec('COMMIT')
        return send(res, 200, { state: migrated, updatedAt })
      } catch (error) {
        try { db.exec('ROLLBACK') } catch { /* 已提交 */ }
        return send(res, error.status || 500, { error: error.message || '读取云端数据失败' })
      }
    }
    return send(res, 200, { state, updatedAt: row.updated_at })
  }
  if (url.pathname === '/api/state' && req.method === 'PUT') {
    try {
      const body = await readBody(req)
      if (!body.state || typeof body.state !== 'object' || Array.isArray(body.state)) return send(res, 400, { error: 'state 格式无效' })
      // 深形状校验在迁移前：conversations:{a:"x"}、assistants:[null]
      // 等顶层类型对、内层坏的快照此前放行并整包覆盖（P1-8）。
      const shapeProblem = cloudStateShapeProblem(body.state)
      if (shapeProblem) return send(res, 400, { error: 'state 核心字段形状无效：' + shapeProblem, code: 'shape' })
      const nextState = migrateSnapshot(body.state) || body.state
      const payload = JSON.stringify(nextState)
      if (Buffer.byteLength(payload) > MAX_BODY) return send(res, 413, { error: '云端数据超过 2 MB 限制' })
      // 全部判定（stale/缩水/force/损坏）与写入在同一 BEGIN
      // IMMEDIATE 事务内、基于事务内重读的行（云 P2 竞态：此前
      // stale 检查在事务外，两台设备同 base 并发 PUT 都能过检查、
      // 后写盖先写；多进程时 busy_timeout 让后到者等锁后看到
      // 新戳被 stale 拒）。
      db.exec('BEGIN IMMEDIATE')
      let outcome
      try {
        const existing = db.prepare('SELECT payload, updated_at FROM app_state WHERE id=1').get()
        let confirmedShrinkKeys = []
        let rejection = null
        // 双损坏 force repair 的峰值基线（P2-9）：undefined=走默认
        // 读取；对象=峰值表/滚动备份恢复的峰值；null=用户明示确认
        // 重立。写入段据此推进，不再静默按当前计数清历史。
        let forcePeaksBase
        let peaksRecoveredFrom = null
        if (existing) {
          let prev = null
          try { prev = JSON.parse(existing.payload) } catch { /* 损坏原文不许普通覆盖 */ }
          // prev 解析成功但非对象（"x"/[]/null）同样算损坏（P1-8）。
          const prevCorrupt = !isPlainObj(prev)
          if (body.force === true) {
            // force 只绕 base 戳/缩水/云损坏，仍须意图+新鲜度+内容非空，
            // 裸 force 或残留 flag 触发的空读覆盖一律拒绝（P1-10）。
            const forceProblem = cloudForceProblem(body, nextState)
            if (forceProblem) rejection = { status: 409, body: { error: forceProblem, code: 'force-invalid', updatedAt: existing.updated_at } }
            // force 内容非空仍可能只有 1 条消息整包盖掉大库（P1-10
            // 残留）：相对云端大幅缩水时须二次确认逐项回显全部
            // shrinkAck，恢复小备份/修复云端都先给用户看全数字。
            else if (!prevCorrupt) {
              const shrink = cloudStateShrinkProblem(prev, nextState, readShrinkPeaks(prev))
              if (shrink && !cloudShrinkAckMatches(body.shrinkAck, shrink))
                rejection = { status: 409, body: {
                  error: '本次 force 覆盖会让' + cloudShrinkSummary(shrink) + '，请确认后再覆盖',
                  code: 'force-shrink', updatedAt: existing.updated_at, shrink,
                } }
              else if (shrink) confirmedShrinkKeys = shrink.shrinks.map(item => item.key)
            } else {
              // 云快照损坏的 force repair（rescan P2-9）：峰值表完好
              // 就拿峰值当缩水基线验（修复成小数据也要二次确认，
              // 不因快照读不出就免检）；峰值表也缺失/损坏（双损坏）
              // 先从滚动备份恢复峰值；恢复不了时重立峰值等于清零
              // 累计缩水历史，必须用户明示 confirmPeaksReset 才放行，
              // 不静默按当前计数重立。
              const info = readShrinkPeaksInfo(null)
              let peaks = info.peaks
              if (!peaks) {
                const recovered = recoverPeaksFromRollingBackups()
                if (recovered) { peaks = recovered.peaks; peaksRecoveredFrom = recovered.file }
              }
              if (peaks) {
                forcePeaksBase = peaks
                const shrink = cloudStateShrinkProblem({}, nextState, peaks)
                if (shrink && !cloudShrinkAckMatches(body.shrinkAck, shrink))
                  rejection = { status: 409, body: {
                    error: '云端快照已损坏，按历史高水位核对，本次修复覆盖会让' + cloudShrinkSummary(shrink) + '，请确认后再覆盖',
                    code: 'force-shrink', updatedAt: existing.updated_at, shrink,
                    ...(peaksRecoveredFrom ? { peaksRecoveredFrom } : {}),
                  } }
                else if (shrink) confirmedShrinkKeys = shrink.shrinks.map(item => item.key)
              } else if (body.confirmPeaksReset === true) {
                forcePeaksBase = null // 明示确认后才重立，写入段按当前计数立峰值
              } else {
                rejection = { status: 409, body: {
                  error: '云端快照损坏，且缩水高水位记录' + (info.corrupt ? '也已损坏' : '缺失')
                    + '，滚动备份里也恢复不到历史峰值。用本机数据修复并按当前数据重立高水位，会清零累计缩水历史（此后阶梯删除的拦截从当前量级重新计）。确认重立后再覆盖，或先修复服务器数据/备份。',
                  code: 'force-peaks-reset', updatedAt: existing.updated_at,
                  peaksStatus: info.corrupt ? 'corrupt' : 'missing',
                } }
              }
            }
          } else if (prevCorrupt) {
            rejection = { status: 409, body: { error: '云端快照损坏，已拒绝覆盖原文；可用本机数据修复（forceIntent=repair-cloud）或修复服务器数据', code: 'cloud-corrupt', updatedAt: existing.updated_at } }
          } else if (existing.updated_at && (typeof body.baseUpdatedAt !== 'string' || !body.baseUpdatedAt || body.baseUpdatedAt !== existing.updated_at)) {
            // 409 自愈出口（P1-9）：code=stale，客户端拉取云端合并后
            // 以新戳重存，不再砖死到手动刷新。
            rejection = { status: 409, body: { error: (typeof body.baseUpdatedAt !== 'string' || !body.baseUpdatedAt) ? '缺少版本戳，已拒绝覆盖云端数据；请拉取合并后重试' : '云端数据已被其他设备更新，已拒绝覆盖；请拉取合并后重试', code: 'stale', updatedAt: existing.updated_at } }
          } else {
            // 缩水校验（P1-8）：带 1 条新消息的空读快照、或关键集合
            // 大幅缩水，base 戳正确也拒绝；真删光/真清空由客户端经
            // 用户确认后带 intentionalShrink + 当前 base 戳 + 全部
            // 命中字段 shrinkAck 重发（P1-9 出口 + 残留 P1-3）。
            const shrink = cloudStateShrinkProblem(prev, nextState, readShrinkPeaks(prev))
            if (shrink && !(body.intentionalShrink === true && cloudShrinkAckMatches(body.shrinkAck, shrink)))
              rejection = { status: 409, body: {
                error: (shrink.key === 'messages' && shrink.next === 0 ? '云端已有聊天，零消息快照已拒绝覆盖；' : '') + '本机快照的' + cloudShrinkSummary(shrink) + '，已拒绝覆盖以防空读丢数据；确认是主动删除后可强制保存',
                code: 'shrink', updatedAt: existing.updated_at, shrink,
              } }
            else if (shrink) confirmedShrinkKeys = shrink.shrinks.map(item => item.key)
          }
        } else if (body.force === true) {
          const forceProblem = cloudForceProblem(body, nextState)
          if (forceProblem) rejection = { status: 409, body: { error: forceProblem, code: 'force-invalid' } }
        }
        if (rejection) {
          db.exec('ROLLBACK')
          outcome = rejection
        } else {
          // updatedAt 单调递增：同毫秒两次保存戳相同会让旧 base 误过
          // stale 检查（另一设备同毫秒保存后本机旧戳仍相等）。
          const prevStamp = Date.parse(existing?.updated_at || '') || 0
          const updatedAt = new Date(Math.max(Date.now(), prevStamp + 1)).toISOString()
          db.prepare('INSERT INTO app_state (id,payload,updated_at) VALUES (1,?,?) ON CONFLICT(id) DO UPDATE SET payload=excluded.payload, updated_at=excluded.updated_at').run(payload, updatedAt)
          // 高水位只重置已确认缩水的字段（scan77 P1-1）：force/
          // intentionalShrink 确认了哪几项就只重置哪几项峰值，未确认
          // 字段（哪怕本次也降了但没到命中线）峰值保留，累计缩水
          // 仍会被拦。首次写入以当前计数立峰值；普通保存以现有峰值
          // （缺行时以 prev 计数为初始峰值）推进。
          let prevForPeaks = null
          if (existing) { try { prevForPeaks = JSON.parse(existing.payload) } catch { prevForPeaks = null } }
          const peaks = cloudShrinkPeaksNext(
            !existing ? null
              : forcePeaksBase !== undefined ? forcePeaksBase
              : readShrinkPeaks(isPlainObj(prevForPeaks) ? prevForPeaks : null),
            cloudStateCounts(nextState), existing ? confirmedShrinkKeys : true)
          db.prepare('INSERT INTO cloud_shrink_peaks (id,peaks) VALUES (1,?) ON CONFLICT(id) DO UPDATE SET peaks=excluded.peaks').run(JSON.stringify(peaks))
          rebuildMemoryIndex(db, nextState)
          db.exec('COMMIT')
          outcome = { status: 200, body: { ok: true, updatedAt,
            ...(peaksRecoveredFrom ? { peaksRecoveredFrom } : {}),
            ...(forcePeaksBase === null ? { peaksReset: true } : {}) } }
        }
      } catch (error) {
        try { db.exec('ROLLBACK') } catch { /* 已提交/已回滚 */ }
        throw error
      }
      return send(res, outcome.status, outcome.body)
    } catch (error) { return send(res, error.status || 400, { error: error.message || '保存失败' }) }
  }
  // ---- Agent Runner: start / query / cancel runs, live SSE, tool policy ----
  if (url.pathname === '/api/agent/runs' && req.method === 'POST') {
    try {
      const body = await readBody(req)
      const person = body.person
      if (!isValidAssistantId(person)) return send(res, 400, { error: '人物身份无效' })
      const prompt = String(body.prompt || '').trim()
      if (!prompt || prompt.length > 20000) return send(res, 400, { error: '任务内容需为 1 至 20000 字' })
      const source = ['manual', 'scheduled', 'proactive', 'chat'].includes(body.source) ? body.source : 'manual'
      const conversationId = typeof body.conversationId === 'string' && body.conversationId.length <= 120 ? body.conversationId : null
      // Same idempotency key -> the ORIGINAL run is returned, never a second loop.
      const idempotencyKey = typeof body.idempotencyKey === 'string' && body.idempotencyKey.trim() ? body.idempotencyKey.trim().slice(0, 120) : null
      const run = createAgentRun(db, { assistantId: person, source, conversationId, prompt, idempotencyKey })
      if (run.reused) return send(res, 200, { run, reused: true })
      agentEvents.publish({ type: 'run_created', runId: run.id, assistantId: person, source })
      const handle = agentRunner.start(run)
      handle.promise.catch(() => { /* terminal state already persisted */ })
      return send(res, 201, { run })
    } catch (error) { return send(res, error.status || 400, { error: error.message || '创建运行失败' }) }
  }
  if (url.pathname === '/api/agent/runs' && req.method === 'GET') {
    try {
      const query = Object.fromEntries(url.searchParams)
      if (query.person && !isValidAssistantId(query.person)) return send(res, 400, { error: '人物身份无效' })
      return send(res, 200, { runs: listAgentRuns(db, query) })
    } catch (error) { return send(res, error.status || 400, { error: error.message || '读取运行记录失败' }) }
  }
  const agentRunMatch = url.pathname.match(/^\/api\/agent\/runs\/([0-9a-f-]{36})$/)
  if (agentRunMatch && req.method === 'GET') {
    const run = getAgentRun(db, agentRunMatch[1])
    if (!run) return send(res, 404, { error: '运行记录不存在' })
    const logs = listToolLogs(db, { runId: run.id, limit: 100 })
    return send(res, 200, { run, logs })
  }
  const agentCancelMatch = url.pathname.match(/^\/api\/agent\/runs\/([0-9a-f-]{36})\/cancel$/)
  if (agentCancelMatch && req.method === 'POST') {
    const cancelled = agentRunner.cancel(agentCancelMatch[1])
    const run = getAgentRun(db, agentCancelMatch[1])
    if (!run) return send(res, 404, { error: '运行记录不存在' })
    return send(res, 200, { ok: true, accepted: cancelled || run.status !== 'running', status: run.status })
  }

  // Live run events for the dashboard. Reconnect-safe: clients recover state
  // from /api/agent/runs after a gap, this stream only carries the deltas.
  if (url.pathname === '/api/agent/events' && req.method === 'GET') {
    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-store',
      'Connection': 'keep-alive',
      'X-Accel-Buffering': 'no',
      // 跨源 EventSource（Android WebView）：实际响应也要带 CORS 头，浏览器才收流。
      ...(res.corsHeaders || {}),
    })
    const write = (event) => { try { res.write(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`) } catch { /* client gone */ } }
    for (const event of agentEvents.recent()) write(event)
    const unsubscribe = agentEvents.subscribe(write)
    const heartbeat = setInterval(() => { try { res.write(': ping\n\n') } catch { /* client gone */ } }, 25000)
    req.on('close', () => { clearInterval(heartbeat); unsubscribe() })
    return
  }

  // Tool permission policy (auto / ask / deny), evaluated server-side only.
  if (url.pathname === '/api/agent/policies' && req.method === 'GET') {
    const person = url.searchParams.get('person')
    if (!isValidAssistantId(person)) return send(res, 400, { error: '人物身份无效' })
    return send(res, 200, { policies: listPolicies(db, person) })
  }
  if (url.pathname === '/api/agent/policies' && req.method === 'PUT') {
    try {
      const body = await readBody(req)
      if (!isValidAssistantId(body.person)) return send(res, 400, { error: '人物身份无效' })
      const tool = String(body.tool || '').trim()
      if (!tool || tool.length > 200) return send(res, 400, { error: '工具名无效' })
      const saved = setPolicy(db, body.person, tool, body.mode)
      return send(res, 200, { policy: saved })
    } catch (error) { return send(res, error.status || 400, { error: error.message || '保存策略失败' }) }
  }

  // Approval queue for policy=ask tool calls. The run stays `running` while
  // parked; approving resumes it, rejecting feeds a refusal back to the model.
  if (url.pathname === '/api/agent/approvals' && req.method === 'GET') {
    const person = url.searchParams.get('person')
    if (!isValidAssistantId(person)) return send(res, 400, { error: '人物身份无效' })
    const rows = listToolLogs(db, { person, status: 'awaiting_confirmation', limit: 50 })
    return send(res, 200, {
      approvals: rows.map(row => ({
        logId: row.id, runId: row.runId, tool: row.toolName, serverName: row.serverName,
        arguments: row.arguments, startedAt: row.startedAt, conversationId: row.conversationId,
        pending: isPending(row.id),
      })),
    })
  }
  const approvalMatch = url.pathname.match(/^\/api\/agent\/approvals\/([0-9a-f-]{36})$/)
  if (approvalMatch && req.method === 'POST') {
    try {
      const body = await readBody(req)
      const decision = body.decision === 'approve' ? 'approve' : body.decision === 'reject' ? 'reject' : null
      if (!decision) return send(res, 400, { error: 'decision 需为 approve 或 reject' })
      const outcome = decideApproval(approvalMatch[1], decision)
      if (outcome !== 'stale') {
        agentEvents.publish({ type: 'approval_decided', logId: approvalMatch[1], decision: outcome })
        return send(res, 200, { ok: true, decision: outcome })
      }
      // No live waiter (server restarted or timeout already fired): the parked
      // row can only be cleaned up, never executed — approvals don't replay.
      const row = db.prepare('SELECT id, status FROM tool_call_logs WHERE id=?').get(approvalMatch[1])
      if (!row) return send(res, 404, { error: '审批记录不存在' })
      if (row.status !== 'awaiting_confirmation') return send(res, 200, { ok: true, decision: row.status, already: true })
      finishToolLog(db, row.id, {
        status: 'cancelled', errorCode: 'APPROVAL_STALE',
        errorMessage: decision === 'approve' ? '审批已失效（服务重启后不允许补执行）' : '审批已失效，已按拒绝处理',
      })
      agentEvents.publish({ type: 'approval_decided', logId: row.id, decision: 'stale' })
      return send(res, 200, { ok: true, decision: 'stale' })
    } catch (error) { return send(res, error.status || 400, { error: error.message || '审批操作失败' }) }
  }

  return send(res, 404, { error: 'not found' })
})
// 监听地址可用环境变量覆盖：AI_HOME_BIND=0.0.0.0 让同一 Wi-Fi 的手机能访问（配合启动脚本），
// 默认仍是 127.0.0.1:4180，历史行为不变。
const API_PORT = Number(process.env.AI_HOME_PORT) || 4180
const API_BIND = process.env.AI_HOME_BIND || '127.0.0.1'
apiServer.listen(API_PORT, API_BIND, () => console.log(`AI Home private data API listening on ${API_BIND}:${API_PORT}`))

// 后台只执行数据库维护，不启动模型任务。
function runMemoryAutoTick() {
  try {
    tickMemoryMaintenance(db)
  } catch (error) { console.error('[memory-auto]', error.message) }
}
setInterval(runMemoryAutoTick, 5 * 60_000).unref()
// 启动 20 秒后补扫一次：服务重启不该让已经攒够的对话再等五分钟。
setTimeout(runMemoryAutoTick, 20_000).unref()
