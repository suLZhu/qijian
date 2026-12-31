import {loadThemePacks} from './themePack.mjs'
// 瘦身备份白名单与媒体引用（2026-12-27 备份存储块，顾惟按推荐拍板）：
// 新备份只备聊天文字+记忆（每日文字、每周完整），图片/语音进
// Download/栖间/图片/ 去重池，包里只留引用。模型/世界书/MCP/主题
// 不进新包（换手机重填），密钥因此没有出包的路。旧备份照常恢复，
// 这里的白名单只管新写出，绝不拿来过滤旧包恢复。
// 设置小件（2026-12-30 设置主题块 P1）：非密钥设置随瘦包走——
// 工具总开关/聊天展示、定位/城市/时区（按助手注入）、通知开关。
// 此前不带，换机恢复后他特意关掉的悄悄变回开（变松不是变空）。
// 主题包本体仍不进包，只在 settingsMeta 记导入包个数，恢复后
// 明示没跟过来几个；应用锁 PIN 不进包，只记「设过没有」，恢复
// 后本机没 PIN 时明示需重设。
//
// 拍板 C 小件：名册最小身份、相册索引、糖罐/糖果柜、记事本随包；
// 游戏存档、书房、小手机桌面/组件、工作流也随包（小、丢了找不回，
// 内嵌图片抽到池里只留引用）。账随包（模型与账块补29，顾惟按推荐
// 拍板）：Token 累计账、media 用量、唯一价格源、中转账本配置
//（面板令牌抹掉）、旧中转记录、后台软上限都是小件，换机账不断；
// 恢复时账本与本机合并只增不减。草稿随聊天文字走。
import { mergeHomeLifeValues } from './homeLife.mjs'
export const SLIM_BACKUP_VERSION = 1
export const POOL_DIR_LABEL = '下载/栖间/图片/'
export const POOL_REF_PREFIX = 'qijian-pool://'

const CHAT_KEYS = new Set([
  'ai-home.conversations', 'ai-home.messages', 'ai-home.activeConversationIds',
  'ai-home.chatNotebook.v1', 'ai-home.drawer.conversationPins', 'ai-home.chatDrafts',
  'ai-home.candy.v1', 'ai-home.homeLife.v1', 'ai-home.imageStickers',
  'ai-home.fishpond.v1', 'ai-home.fishpond.pending.v1',
  'ai-home.gameTravel.v1', 'ai-home.gameQuestions.v1', 'ai-home.gameSnacks.v1',
  'ai-home.study.v1', 'ai-home.miniPhone.v1', 'ai-home.workflows.v1',
  'ai-home.companionCircle.todos.v1', 'ai-home.local.policies',
  // 账小件随聊天类走（每日/每周都带，账不断档）。
  'ai-home.tokenLedger.v1', 'ai-home.usagePricing', 'ai-home.modelPricing',
  'ai-home.relayLedger.v1', 'ai-home.relayMonitor.v1',
  'ai-home.backgroundBudget.v1',
  // 自主生活状态与小手机桌面顺序：陪伴对象自己的生活小件，随包。
  'qijian.pulse.surfaces.v1', 'qijian.phone-desktop.order.v1', 'qijian.pig-claw.caught.v1',
  // 设置小件（非密钥）：工具总开关与聊天展示、定位/城市/时区、
  // 通知开关（含震动）。合并恢复本机显式设过优先，见下方合并函数。
  'ai-home.chatDisplay', 'ai-home.chatInjectionByAssistant',
  'qijian.notification.preferences.v1',
])
const CHAT_PREFIXES = [
  'ai-home.companionCircle.chat.v1.', 'ai-home.companionCircle.reply.v1.',
  'ai-home.sugarJar.v1.', 'ai-home.phoneLayout.', 'ai-home.mediaUsage.',
  'ai-home.skills.', 'ai-home.phoneCalls.v1.', 'ai-home.chat.voiceReplies.',
  'qijian.autonomyLife.v1.', 'qijian.autonomyPulse.v1.',
]
const MEMORY_KEYS = new Set([
  'ai-home.identityCard', 'ai-home.identityMigrated',
  'ai-home.local.memoryRecords', 'ai-home.memoryEntries', 'ai-home.memory',
])
const MEMORY_PREFIXES = [
  'ai-home.memoryCore.', 'ai-home.memoryCoreMigrated.v2.', 'ai-home.nightDream.',
  'ai-home.midTermMemory.', 'ai-home.profileTraits.', 'ai-home.destroyedIntercept.',
]
// 互动组件定义/存档随聊天走（授权键不进，见 backups.isChatComponentKey
// 的形状校验；这里只认前缀，收集侧再过形状校验）。
const canonicalOwnerSuffix = (text, prefix) => {
  const raw = text.slice(prefix.length)
  if (!raw || raw.length > 540) return false
  try { const id = decodeURIComponent(raw); return !!id.trim() && id.length <= 180 && encodeURIComponent(id) === raw } catch { return false }
}
export function slimCategoryOfKey(key) {
  const text = String(key || '')
  // 自主生活键后缀必须是规范 owner id，畸形键不进包也不恢复。
  if (text.startsWith('qijian.autonomyLife.v1.') || text.startsWith('qijian.autonomyPulse.v1.'))
    return canonicalOwnerSuffix(text, text.startsWith('qijian.autonomyLife.v1.') ? 'qijian.autonomyLife.v1.' : 'qijian.autonomyPulse.v1.') ? 'chat' : ''
  if (CHAT_KEYS.has(text) || CHAT_PREFIXES.some(p => text.startsWith(p))) return 'chat'
  if (text.startsWith('ai-home.widgetContext.') && !text.endsWith('.grant')) return 'chat'
  if (MEMORY_KEYS.has(text) || MEMORY_PREFIXES.some(p => text.startsWith(p))) return 'memory'
  return ''
}
export const isSlimBackupKey = key => !!slimCategoryOfKey(key)
// 快照字段里随瘦包走的（其余字段——主题/模型/世界书/人物卡正文——不进包；
// 名册最小身份单独组装，见 buildRoster）。
export const SLIM_SNAPSHOT_FIELDS = {
  conversations: 'chat', messages: 'chat', activeConversationIds: 'chat',
  memory: 'memory', memoryEntries: 'memory', memoryCore: 'memory', identityCard: 'memory',
}

// Tool deny rows are boundary data, not credentials. Export only known
// fields and never silently treat a malformed policy table as empty.
export function backupPolicyRows(raw) {
  const rows = JSON.parse(raw ?? '[]')
  if (!Array.isArray(rows) || rows.some(row => !row || typeof row.person !== 'string' || !row.person
    || typeof row.tool !== 'string' || !row.tool || !['auto','ask','deny'].includes(row.mode)))
    throw new Error('工具权限备份格式无效，权限数据未修改')
  return rows.map(({person,tool,mode}) => ({person,tool,mode}))
}
export function mergeBackupPolicyValues(currentRaw, incomingRaw) {
  // Old files do not grant permission: retain denials on either side.
  const byKey = new Map()
  for (const row of [...backupPolicyRows(currentRaw), ...backupPolicyRows(incomingRaw)]) {
    const key = JSON.stringify([row.person,row.tool])
    if (byKey.get(key)?.mode !== 'deny') byKey.set(key,row)
  }
  return JSON.stringify([...byKey.values()])
}

// 边界小件合并恢复（2026-12-30 复扫 P1-9）：SKILL/通话记录/语音
// 回复开关与聊天、账、deny 同口径——合并恢复逐条并集，备份后新建
// 的不被旧包整份盖掉；同 id 冲突本地较新值胜（时间戳严格更新的
// 包内值才赢，相等/缺时间戳留本地）；只有明确 replace 回到那一
// 天才整份覆盖（调用方在 replace 时不走这里）。形状坏抛错，恢复
// 在写盘前中止、本地原样（失败保旧），不静默当空表覆盖。
const backupRows = (raw, label) => {
  if (raw === null || raw === undefined || raw === '') return []
  let rows
  try { rows = JSON.parse(raw) } catch { throw new Error(label + '备份格式无效，未修改本机数据') }
  if (!Array.isArray(rows)) throw new Error(label + '备份格式无效，未修改本机数据')
  return rows
}
const rowIdentity = (row, contentFields) => {
  if (row && typeof row === 'object' && typeof row.id === 'string' && row.id) return 'id:' + row.id
  // 旧条目可能没有 id：按内容认同一条，重复恢复同一包不增殖；
  // 内容不同（本地改过）两条都留，不拿旧的盖新的。
  return 'content:' + JSON.stringify(contentFields.map(field => row?.[field] ?? null))
}
const mergeBackupRows = (currentRaw, incomingRaw, label, contentFields, stampOf) => {
  const byIdentity = new Map()
  const order = []
  for (const row of backupRows(currentRaw, label)) {
    const identity = rowIdentity(row, contentFields)
    if (!byIdentity.has(identity)) order.push(identity)
    byIdentity.set(identity, row)
  }
  for (const row of backupRows(incomingRaw, label)) {
    const identity = rowIdentity(row, contentFields)
    const current = byIdentity.get(identity)
    if (!current) { order.push(identity); byIdentity.set(identity, row); continue }
    if (stampOf(row) > stampOf(current)) byIdentity.set(identity, row)
  }
  return order.map(identity => byIdentity.get(identity))
}
export function mergeBackupSkillValues(currentRaw, incomingRaw) {
  const stamp = row => {
    const at = Date.parse(row?.updatedAt || '')
    return Number.isFinite(at) ? at : 0
  }
  return JSON.stringify(mergeBackupRows(currentRaw, incomingRaw, '技能',
    ['name', 'description', 'instructions', 'triggers', 'enabled'], stamp))
}
export function mergeBackupPhoneCallValues(currentRaw, incomingRaw) {
  const stamp = row => Number.isFinite(row?.updatedAt) ? row.updatedAt : 0
  const merged = mergeBackupRows(currentRaw, incomingRaw, '通话记录',
    ['assistantId', 'conversationId', 'direction', 'state', 'createdAt'], stamp)
  // 与通话记录本机上限同口径：按创建时间倒序留最近 100 条。
  merged.sort((a, b) => (Number(b?.createdAt) || 0) - (Number(a?.createdAt) || 0))
  return JSON.stringify(merged.slice(0, 100))
}
export function mergeBackupVoiceReplyValues(currentRaw, incomingRaw) {
  // 本机已明确设过（'true'/'false'）就以本机为准，旧包冲不回；
  // 本机没设过（换机/首次）才用包里的值。
  if (currentRaw === 'true' || currentRaw === 'false') return currentRaw
  if (incomingRaw === 'true' || incomingRaw === 'false') return incomingRaw
  return currentRaw ?? incomingRaw
}
export const isBackupBoundaryMergeKey = key => typeof key === 'string'
  && (key.startsWith('ai-home.skills.') || key.startsWith('ai-home.phoneCalls.v1.')
    || key.startsWith('ai-home.chat.voiceReplies.') || key === 'ai-home.homeLife.v1')
export function mergeBackupBoundaryValue(key, currentRaw, incomingRaw) {
  if (key.startsWith('ai-home.skills.')) return mergeBackupSkillValues(currentRaw, incomingRaw)
  if (key.startsWith('ai-home.phoneCalls.v1.')) return mergeBackupPhoneCallValues(currentRaw, incomingRaw)
  // 冰箱贴/邮局/收藏柜合并恢复逐条并集（便签/信/物品按 id，较新胜，
  // 墓碑防彻底删除的被旧包带回），备份后新贴的不被旧包整份盖掉。
  if (key === 'ai-home.homeLife.v1') return mergeHomeLifeValues(currentRaw, incomingRaw)
  return mergeBackupVoiceReplyValues(currentRaw, incomingRaw)
}

// 密钥键：收集时从这些键里采密钥值，瘦包里出现同值一律剥除（哪怕被
// 引用进聊天/工作流配置），保证导出文件无明文。只采值不采键名。
const SECRET_VALUE_KEYS = [
  'ai-home.vendors', 'ai-home.apiKey', 'ai-home.subscriptions', 'ai-home.local.keys',
  'ai-home.douyin.auth', 'ai-home.speech.elevenlabs-key', 'ai-home.image.local-key',
  'ai-home.local.mcp', 'ai-home.relayLedger.v1', 'ai-home.sessionToken',
  'ai-home.mcpConnections',
  // 修31：旧线路内联 Key（routes[].apiKey）在 routeState 里，
  // 此前漏采，聊天里引用了就明文进备份。
  'ai-home.routeState',
]
const SECRET_FIELD = /(api[-_]?key|access[-_]?key|token|secret|password|passwd|authorization|credential|private[-_]?key|cookie)/i
// 内容大键不是配置键：正文里出现 token 等词不该反过来当密钥源
// 扫（大库解析成本也扛不住）。聊天/记忆正文键跳过；小件配置键
// （工作流/SKILL/账小件等）照扫，结构化字段里嵌的 Key 同样采。
const SECRET_SCAN_SKIP_KEYS = new Set([
  'ai-home.worldEntries', 'ai-home.worldbook', 'ai-home.characters',
  'ai-home.projects', 'ai-home.prompt', 'ai-home.customAssets',
  'ai-home.conversations', 'ai-home.messages', 'ai-home.memory',
  'ai-home.memoryEntries', 'ai-home.chatDrafts', 'ai-home.imageStickers',
])
const SECRET_SCAN_SKIP_PREFIXES = [
  'ai-home.memoryCore.', 'ai-home.midTermMemory.', 'ai-home.profileTraits.',
  'ai-home.nightDream.', 'ai-home.companionCircle.chat.v1.',
  'ai-home.companionCircle.reply.v1.', 'ai-home.widgetContext.',
  'ai-home.fishpond.', 'ai-home.game',
]
const SNAPSHOT_HEAVY_FIELDS = new Set([
  'conversations', 'messages', 'memory', 'memoryEntries', 'prompt',
  'characters', 'worldEntries', 'worldbook', 'projects', 'memoryCore',
])
// 真实形状（复扫实测）：供应商 Key 在 vendors[].keys[].value、
// local.keys 是 {person: Key}、MCP 分助手令牌在
// assistantTokens{person: 令牌}、请求头在 headers{名: 值}——
// 字段名都不带 key/token，只认字段名会整批漏采。walk 带父字段：
// loose（已知密钥源键）父级是 keys/assistantTokens/headers 时
// 值全收、value 字段就是令牌值；strict（通用配置扫描）只认
// 密钥字段名与 assistantTokens 平铺，避免把普通配置的 value
// 字段误采后剥掉聊天正文。
function secretCollector() {
  const values = new Set()
  const add = value => {
    if (typeof value !== 'string' || value.length < 8) return
    values.add(value)
    // Authorization 头里是「Bearer <令牌>」：聊天里只引用令牌本体
    // 时也要剥，整串和裸令牌都收。
    const bearer = /^Bearer\s+(.+)$/i.exec(value)
    if (bearer && bearer[1].length >= 8) values.add(bearer[1])
  }
  const walk = (value, fieldName, parentName, loose) => {
    if (typeof value === 'string') {
      if ((fieldName && SECRET_FIELD.test(fieldName))
        || parentName === 'assistantTokens'
        || (loose && (fieldName === 'value'
          || ['keys', 'headers'].includes(parentName)))) add(value)
      return
    }
    if (Array.isArray(value)) { for (const row of value) walk(row, fieldName, parentName, loose); return }
    if (value && typeof value === 'object')
      for (const [name, row] of Object.entries(value)) walk(row, name, fieldName, loose)
  }
  return { values, add, walk, sorted: () => [...values].sort((a, b) => b.length - a.length) }
}
export function collectSecretValues(storage) {
  const { values, add, walk, sorted } = secretCollector()
  for (const key of SECRET_VALUE_KEYS) {
    let raw = null
    try { raw = storage?.getItem(key) } catch { raw = null }
    if (typeof raw !== 'string' || !raw) continue
    try {
      const parsed = JSON.parse(raw)
      // local.keys 是 {person: Key} 平铺映射，值全是密钥。
      if (['ai-home.local.keys', 'ai-home.apiKey'].includes(key) && parsed && typeof parsed === 'object' && !Array.isArray(parsed))
        for (const row of Object.values(parsed)) add(row)
      else if (typeof parsed === 'string') add(parsed)
      else walk(parsed, '', '', true)
    } catch { add(raw) }
  }
  // 按能力槽位整类枚举（2026-12-30 复扫 P1-8）：聊天/语音/生图/
  // 向量/听觉/后台槽位的存量内嵌 Key 形状各异（media.image 与
  // media.audio 全局+分助手内嵌 apiKey、vectorRecall、hearing、
  // auxiliaryModel、memoryModels、modelConfig……），逐个点名加
  // 名单必然再漏边槽。改成扫全部配置键：非瘦包内容键、非内容大
  // 键的 ai-home.*/qijian.* 键逐个解析，按密钥字段名 strict 采。
  // 剥除只去密钥值本身，记录其余内容照常进包。
  try {
    for (let i = 0; i < (storage?.length || 0); i++) {
      const key = storage.key(i)
      if (!key || SECRET_VALUE_KEYS.includes(key)) continue
      const raw = storage.getItem(key)
      if (typeof raw !== 'string' || !raw) continue
      if (key.includes('.local-key')) {
        // 分助手/全局独立 Key 存的是 JSON 形状 {binding|endpoint,
        // value}：解析采裸 value，整串也留一份防整段引用（账侧
        // 复扫 P1-1）。裸存的旧形状整串就是 Key。
        if (raw.length >= 8) values.add(raw)
        try { walk(JSON.parse(raw), '', '', true) } catch { add(raw) }
        continue
      }
      if (SECRET_SCAN_SKIP_KEYS.has(key)
        || SECRET_SCAN_SKIP_PREFIXES.some(prefix => key.startsWith(prefix))) continue
      if (key === 'ai-home.local.state') {
        // 快照轻字段里有 modelConfig/bindings/modelProfiles 等配置，
        // 重字段是聊天/记忆正文不扫。
        try {
          const snapshot = JSON.parse(raw)
          if (snapshot && typeof snapshot === 'object' && !Array.isArray(snapshot))
            for (const [field, row] of Object.entries(snapshot))
              if (!SNAPSHOT_HEAVY_FIELDS.has(field)) walk(row, field, '', false)
        } catch { /* 快照坏了白名单仍挡住整键 */ }
        continue
      }
      // 配置键不该有 MB 级体积；超限的是内容不是配置，跳过保导出
      // 成本（已知密钥源键在上面已全采，不受此限）。
      if (raw.length > 1000000) continue
      const bareSecretKey = /(api[-_]?key|token|secret|password|credential)/i.test(key)
      let parsed
      try { parsed = JSON.parse(raw) } catch {
        if (bareSecretKey) add(raw)
        continue
      }
      if (typeof parsed === 'string') {
        if (bareSecretKey) add(parsed)
        continue
      }
      if (!parsed || typeof parsed !== 'object') continue
      // {person: Key} 平铺映射形状（local.keys/apiKey 的同类边槽）：
      // 键名以 keys/apiKey 结尾且值全是字符串时值全采。
      if (!Array.isArray(parsed) && /(^|\.)(keys|apiKey)$/i.test(key)
        && Object.values(parsed).every(row => typeof row === 'string'))
        for (const row of Object.values(parsed)) add(row)
      walk(parsed, '', '', false)
    }
  } catch { /* 枚举失败白名单仍挡住整键 */ }
  return sorted()
}
// 进包内容自身再扫一遍（P1-8 接缝）：工作流/小手机等重键 spill
// 到 IndexedDB 后 localStorage 里没有原文，collectSecretValues
// 扫不到；导出组装好的 local 里结构化密钥字段（apiKey/token…）
// 在此采出，剥除时连它自己一起剥。聊天/记忆正文键仍跳过。
export function collectSecretValuesFromLocal(local) {
  const { walk, sorted } = secretCollector()
  for (const [key, raw] of Object.entries(local || {})) {
    if (typeof raw !== 'string' || !raw || raw.length > 8000000) continue
    if (SECRET_SCAN_SKIP_KEYS.has(key)
      || SECRET_SCAN_SKIP_PREFIXES.some(prefix => key.startsWith(prefix))) continue
    try { walk(JSON.parse(raw), '', '', false) } catch { /* 非 JSON 小件无结构化字段 */ }
  }
  return sorted()
}
export function redactSecretValues(text, secretValues) {
  let out = String(text ?? '')
  let count = 0
  for (const secret of secretValues || []) {
    if (!secret || !out.includes(secret)) continue
    count += out.split(secret).length - 1
    out = out.split(secret).join('[密钥已剥除]')
  }
  return { text: out, count }
}

export async function sha256HexBytes(bytes) {
  const digest = await crypto.subtle.digest('SHA-256', bytes)
  return [...new Uint8Array(digest)].map(x => x.toString(16).padStart(2, '0')).join('')
}
export function base64ToBytesLocal(b64) {
  const binary = atob(b64)
  const out = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i)
  return out
}
export function bytesToBase64Local(bytes) {
  const parts = []
  const STEP = 32766
  for (let i = 0; i < bytes.length; i += STEP) {
    const slice = bytes.subarray(i, Math.min(i + STEP, bytes.length))
    let s = ''
    for (let j = 0; j < slice.length; j += 8192) s += String.fromCharCode(...slice.subarray(j, j + 8192))
    parts.push(btoa(s))
  }
  return parts.join('')
}
const MIME_EXT = {
  'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/gif': 'gif',
  'image/svg+xml': 'svg', 'audio/mpeg': 'mp3', 'audio/mp4': 'm4a', 'audio/x-m4a': 'm4a',
  'audio/wav': 'wav', 'audio/x-wav': 'wav', 'audio/ogg': 'ogg', 'audio/webm': 'webm',
  'video/mp4': 'mp4', 'video/webm': 'webm',
}
export const poolExtForMime = mime => MIME_EXT[String(mime || '').toLowerCase()] || 'bin'
export const poolFileName = (hash, mime) => hash + '.' + poolExtForMime(mime)
export const isPoolFileName = name => /^[a-f0-9]{64}\.[a-z0-9]{2,4}$/.test(String(name || ''))
export const poolHashFromName = name => isPoolFileName(name) ? String(name).slice(0, 64) : ''

const DATA_URL_RE = /^data:((?:image|audio|video)\/[a-z0-9.+-]+);base64,([A-Za-z0-9+/]+={0,2})$/i
// 把瘦包 local 值里的内嵌媒体（data:image/audio/video;base64）抽成池引用。
// 返回 {local, media:[{hash,mime,size,bytes}]}；同一张图多处出现只一份字节。
export async function extractEmbeddedMedia(local) {
  const media = new Map()
  const out = {}
  const transformString = async value => {
    const match = DATA_URL_RE.exec(value)
    if (!match || match[2].length < 64) return value
    let bytes
    try { bytes = base64ToBytesLocal(match[2]) } catch { return value }
    const hash = await sha256HexBytes(bytes)
    if (!media.has(hash)) media.set(hash, { hash, mime: match[1].toLowerCase(), size: bytes.length, bytes })
    return POOL_REF_PREFIX + hash
  }
  const walk = async value => {
    if (typeof value === 'string') return transformString(value)
    if (Array.isArray(value)) {
      const rows = []
      for (const row of value) rows.push(await walk(row))
      return rows
    }
    if (value && typeof value === 'object') {
      const next = {}
      for (const [name, row] of Object.entries(value)) next[name] = await walk(row)
      return next
    }
    return value
  }
  for (const [key, raw] of Object.entries(local || {})) {
    if (typeof raw !== 'string' || !raw.includes('data:')) { out[key] = raw; continue }
    let parsed
    try { parsed = JSON.parse(raw) } catch { out[key] = raw; continue }
    out[key] = JSON.stringify(await walk(parsed))
  }
  return { local: out, media: [...media.values()] }
}
// 恢复侧：池引用换回 data URL。bytesByHash: Map<hash,{bytes,mime}>；
// 缺图的引用换成空串并记入 missing（文字照常恢复，缺图明示，拍板 G）。
export function restoreEmbeddedMedia(local, bytesByHash) {
  const missing = new Set()
  const out = {}
  const walk = value => {
    if (typeof value === 'string') {
      if (value.startsWith(POOL_REF_PREFIX)) {
        const hash = value.slice(POOL_REF_PREFIX.length)
        const hit = bytesByHash?.get(hash)
        if (hit) return 'data:' + hit.mime + ';base64,' + bytesToBase64Local(hit.bytes)
        missing.add(hash)
        return ''
      }
      return value
    }
    if (Array.isArray(value)) return value.map(walk)
    if (value && typeof value === 'object')
      return Object.fromEntries(Object.entries(value).map(([name, row]) => [name, walk(row)]))
    return value
  }
  for (const [key, raw] of Object.entries(local || {})) {
    if (typeof raw !== 'string' || !raw.includes(POOL_REF_PREFIX)) { out[key] = raw; continue }
    let parsed
    try { parsed = JSON.parse(raw) } catch { out[key] = raw; continue }
    out[key] = JSON.stringify(walk(parsed))
  }
  return { local: out, missing: [...missing] }
}
export function poolRefsInLocal(local) {
  const refs = new Set()
  for (const raw of Object.values(local || {})) {
    if (typeof raw !== 'string') continue
    for (const match of raw.matchAll(/qijian-pool:\/\/([a-f0-9]{64})/g)) refs.add(match[1])
  }
  return refs
}

// 名册最小身份：助手 id/名字/头像（头像 data URL 由调用方抽池后
// 这里只留 avatarPool 哈希或 https 链接），加用户头像。人物卡正文、
// 模型绑定等设置不进包。
export function buildRoster(local) {
  const parse = raw => { try { return typeof raw === 'string' ? JSON.parse(raw) : null } catch { return null } }
  const snapshot = parse(local?.['ai-home.local.state']) || {}
  const assistantsRaw = parse(local?.['ai-home.assistants']) || snapshot.assistants || []
  const characters = parse(local?.['ai-home.characters']) || snapshot.characters || {}
  const userSettings = parse(local?.['ai-home.userSettings']) || snapshot.userSettings || {}
  const assistants = (Array.isArray(assistantsRaw) ? assistantsRaw : [])
    .filter(row => row && typeof row.id === 'string' && row.id)
    .map(row => ({
      id: row.id,
      name: typeof row.name === 'string' ? row.name : row.id,
      ...(typeof row.createdAt === 'string' ? { createdAt: row.createdAt } : {}),
      avatar: typeof characters?.[row.id]?.avatar === 'string' ? characters[row.id].avatar : '',
    }))
  const userAvatars = {}
  if (userSettings && typeof userSettings === 'object')
    for (const [person, row] of Object.entries(userSettings))
      if (row && typeof row === 'object' && typeof row.avatar === 'string' && row.avatar)
        userAvatars[person] = row.avatar
  return { assistants, userAvatars }
}
// 恢复名册：合并进当前 assistants/characters/userSettings（只补身份
// 与头像，不动人物卡正文与设置）。avatar 已由调用方换回 data URL 或
// 清空（缺图时保留当前头像，不拿空盖掉）。
export function applyRosterToLocal(currentLocal, roster) {
  const parse = raw => { try { return typeof raw === 'string' ? JSON.parse(raw) : null } catch { return null } }
  const out = { ...currentLocal }
  if (!roster || !Array.isArray(roster.assistants)) return out
  const assistants = parse(out['ai-home.assistants'])
  const list = Array.isArray(assistants) ? [...assistants] : []
  const characters = parse(out['ai-home.characters']) || {}
  const nextCharacters = characters && typeof characters === 'object' && !Array.isArray(characters) ? { ...characters } : {}
  for (const row of roster.assistants) {
    if (!row?.id) continue
    const index = list.findIndex(item => item?.id === row.id)
    if (index >= 0) list[index] = { ...list[index], name: row.name || list[index].name }
    else list.push({ id: row.id, name: row.name || row.id, createdAt: row.createdAt || new Date(0).toISOString() })
    if (typeof row.avatar === 'string' && row.avatar)
      nextCharacters[row.id] = { ...(nextCharacters[row.id] || {}), avatar: row.avatar }
  }
  out['ai-home.assistants'] = JSON.stringify(list)
  if (Object.keys(nextCharacters).length) out['ai-home.characters'] = JSON.stringify(nextCharacters)
  if (roster.userAvatars && typeof roster.userAvatars === 'object') {
    const userSettings = parse(out['ai-home.userSettings']) || {}
    const next = userSettings && typeof userSettings === 'object' && !Array.isArray(userSettings) ? { ...userSettings } : {}
    for (const [person, avatar] of Object.entries(roster.userAvatars))
      if (typeof avatar === 'string' && avatar) next[person] = { ...(next[person] || {}), avatar }
    if (Object.keys(next).length) out['ai-home.userSettings'] = JSON.stringify(next)
  }
  return out
}

// ── 设置小件合并恢复（2026-12-30 P1）────────────────────────────
// 口径：合并恢复（并集）时本机明确设过的值优先，旧包冲不回他
// 关掉的开关；本机没设过（换机/首次、还是默认值）才用包里的，
// 关掉的边界不因换机变松。显式标记 _explicit 是保存时记的字段
// 时间戳；存量无标记时按「与默认值不同 = 设过」推断。replace
// （回到那一天）不走这里，包里有就整份覆盖、包里没有保住本机
// （旧瘦包没带设置小件，缺失不证明他删了设置）。
export const SETTINGS_SMALL_KEYS = new Set([
  'ai-home.chatDisplay', 'ai-home.chatInjectionByAssistant',
  'qijian.notification.preferences.v1',
])
export const isSettingsSmallKey = key => SETTINGS_SMALL_KEYS.has(key)
// 与 chatDisplayPrefs.DEFAULT_CHAT_DISPLAY / notificationPreferences
// .DEFAULT_NOTIFICATION_PREFS 同源的默认值表（只用于推断存量
// 「设过没有」，字段增删时两边一起改，测试有对账）。
export const SETTINGS_SMALL_DEFAULTS = {
  'ai-home.chatDisplay': {
    fontSize: 12, avatarSize: 32, avatarShape: 'circle', toolsEnabled: true,
    toolMountMode: 'adaptive', historyMode: 'lean', streamOutput: true,
    timeEnabled: true, weatherCity: '', lastChatEnabled: false,
    locationEnabled: false, locationLabel: '', assistantAvatar: true,
    userAvatar: true, time: true, token: true, showReasoning: true,
    autoTranslateReasoning: false, showReasoningDuration: true,
    showToolCalls: true, mergeSentImages: true, toolRoundLimit: 10,
  },
  'qijian.notification.preferences.v1': {
    enabled: true, sound: true, vibration: true, proactive: true, autoClear: true,
  },
  // 注入设置按助手存，默认值与 chatInjectionPrefs.normalize 同口径
  // （timeZone 无默认：空/缺失才算没设过）。
  'ai-home.chatInjectionByAssistant': {
    timeEnabled: true, weatherCity: '', lastChatEnabled: false,
    locationEnabled: false, locationLabel: '', locationAddress: '',
    locationIncludeAddress: false, locationPlaces: [], timeZone: '',
  },
}
const parseSettingsObject = (raw, label) => {
  if (raw === null || raw === undefined || raw === '') return null
  let value
  try { value = JSON.parse(raw) } catch { throw new Error(label + '备份格式无效，未修改本机数据') }
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new Error(label + '备份格式无效，未修改本机数据')
  return value
}
const sameSettingValue = (a, b) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null)
// 单层字段合并：本机显式（有标记）或非默认值 → 本机胜；否则包里
// 的值补进来。_explicit 两边并集（时间戳取新），恢复后标记不丢。
function mergeSettingsFields(current, incoming, defaults) {
  const out = { ...incoming }
  const explicit = { ...(incoming?._explicit || {}), ...(current?._explicit || {}) }
  for (const [field, stamp] of Object.entries(incoming?._explicit || {}))
    if (Number(stamp) > Number(explicit[field] || 0)) explicit[field] = stamp
  for (const field of Object.keys(defaults)) {
    const localSet = current && (Number(current._explicit?.[field]) > 0
      || (field in current && !sameSettingValue(current[field], defaults[field])))
    if (localSet) out[field] = current[field]
    else if (!(field in incoming) && current && field in current) out[field] = current[field]
  }
  // 默认表外的字段（新版本加的）：本机有就保本机，包里独有的带进来。
  for (const field of Object.keys(current || {}))
    if (field !== '_explicit' && !(field in defaults)) out[field] = current[field]
  if (Object.keys(explicit).length) out._explicit = explicit
  else delete out._explicit
  return out
}
export function mergeSettingsSmallValue(key, currentRaw, incomingRaw) {
  const defaults = SETTINGS_SMALL_DEFAULTS[key]
  if (!defaults) return incomingRaw
  const incoming = parseSettingsObject(incomingRaw, '设置小件')
  if (!incoming) return currentRaw ?? incomingRaw
  let current = null
  try { current = parseSettingsObject(currentRaw, '设置小件') }
  catch { return currentRaw } // 本机原文坏了不拿包里盖，保旧待修
  if (!current) return JSON.stringify(incoming)
  if (key === 'ai-home.chatInjectionByAssistant') {
    // 按助手逐个合并：包里独有的助手整份带进来，本机独有的保留。
    const out = { ...incoming }
    for (const [person, row] of Object.entries(current)) {
      if (!row || typeof row !== 'object' || Array.isArray(row)) { out[person] = row; continue }
      const incomingRow = incoming[person]
      out[person] = incomingRow && typeof incomingRow === 'object' && !Array.isArray(incomingRow)
        ? mergeSettingsFields(row, incomingRow, defaults)
        : row
    }
    return JSON.stringify(out)
  }
  return JSON.stringify(mergeSettingsFields(current, incoming, defaults))
}

// settingsMeta：只记计数与有无，绝不带主题包本体/PIN 本体。
// themePackCount 导出时只读数本机导入包个数（不读包内容、不走
// 主题包写路径）；appLockPinSet 只记设过没有。
export function countImportedThemePacks(storage) {
  try {
    if(storage===globalThis.localStorage)return loadThemePacks(storage).length
    const raw = storage?.getItem('ai-home.themePacks')
    if (typeof raw !== 'string' || !raw) return 0
    const list = JSON.parse(raw)
    return Array.isArray(list) ? list.length : 0
  } catch { return 0 }
}
export function normalizeSettingsMeta(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const count = Number(raw.themePackCount)
  return {
    themePackCount: Number.isFinite(count) && count > 0 ? Math.trunc(count) : 0,
    appLockPinSet: raw.appLockPinSet === true,
  }
}
// 恢复后明示（纯函数）：导入主题包没跟过来几个、应用锁 PIN 需
// 重设。meta 缺失（旧瘦包）不猜个数；PIN 只在包里记了设过且
// 本机现在没有时明示，本机已有 PIN 不打扰。
export function settingsRestoreNotices(meta, { localThemePackCount = 0, localHasPin = false } = {}) {
  const normalized = normalizeSettingsMeta(meta)
  if (!normalized) return []
  const notices = []
  const missing = normalized.themePackCount - Math.max(0, Math.trunc(Number(localThemePackCount) || 0))
  if (missing > 0)
    notices.push('导入的主题包没跟过来 ' + missing + ' 个（主题包不进备份），需要时重新导入')
  if (normalized.appLockPinSet && !localHasPin)
    notices.push('应用锁 PIN 不进备份，这台设备还没设 PIN，需要时在设置里重新设置')
  return notices
}

// 恢复后自检计数（补11）：聊天条数/记忆条数，纯函数供诊断与明示。
export function restoreSelfCheck(local) {
  const parse = raw => { try { return typeof raw === 'string' ? JSON.parse(raw) : null } catch { return null } }
  let conversations = 0, messages = 0, memoryRecords = 0
  const convs = parse(local?.['ai-home.conversations'])
  if (convs && typeof convs === 'object')
    for (const list of Object.values(convs)) if (Array.isArray(list)) {
      conversations += list.length
      for (const conv of list) if (Array.isArray(conv?.messages)) messages += conv.messages.length
    }
  for (const [key, raw] of Object.entries(local || {})) {
    if (!key.startsWith('ai-home.memoryCore.')) continue
    const core = parse(raw)
    if (Array.isArray(core?.records)) memoryRecords += core.records.length
  }
  return { conversations, messages, memoryRecords }
}
