import {TRAVEL_KEY,validTravelState} from './travelGame.mjs'
import {QUESTIONS_KEY,validQuestionsState} from './questionsGame.mjs'
import {SNACKS_KEY,validSnacksState} from './snacksGame.mjs'
import {FISH_KEY,FISH_PENDING_KEY,validFishState,validFishPending} from './fishpond.mjs'
// 分类备份：模型 / 记忆 / 聊天 / 整体。纯逻辑放这里，文件落盘由原生桥或浏览器下载完成。
import { pulseOwnerFromStorageKey } from './autonomyPulse.mjs'
import { PULSE_SURFACE_STORAGE_KEY } from './pulseSurfaces.mjs'
import { RELAY_LEDGER_KEY, sanitizeRelayLedgerBackupValue } from './relayLedger.mjs'
import { slimCategoryOfKey, backupPolicyRows, isSettingsSmallKey } from './backupSlim.mjs'

export const BACKUP_APP = 'qijian'
export const BACKUP_VERSION = 1
// 阶段0保险（formal-adjust）：导出契约冻结。写出仍为 v1、形状不变；
// 读入走版本迁移链，旧备份永久可恢复，未来版本明示拒绝、绝不误恢复。
// 瘦身已落地（2026-12-27）：新备份只备聊天文字+记忆（每日文字、
// 每周完整），图片/语音进下载/栖间/图片/去重池只留引用；
// MCP/世界书/模型/主题/设置不进新包，密钥无出包之路。旧备份照常恢复。
export const BACKUP_EXPORT_CONTRACT = Object.freeze({
  writeVersion: BACKUP_VERSION,
  readableVersions: Object.freeze([0, 1]),
  oldBackupsRestorable: true,
  weeklyFullKinds: Object.freeze(['chat', 'memory']),
  weeklyFullCategories: Object.freeze(['chat', 'memory']),
  // 周全量文字口径：聊天只带文字与图片引用，附件字节不进周全量（走图片池）；
  // 记忆不带 memoryModels（整理模型配置属模型类，不备）；助手名册最小身份
  // （id/名字/头像）必须随周全量走，否则按助手恢复无从落点——其余设置不备。
  weeklyFullTextOnly: true,
  weeklyFullExcludes: Object.freeze(['attachments', 'ai-home.memoryModels', 'ai-home.memoryModels.']),
  weeklyFullIncludesRosterIdentity: true,
  bundleWriteVersion: 1,
  excludedFromNewBackup: Object.freeze(['models', 'world', 'mcp']),
  imagePool: Object.freeze({ dirLabel: '下载/栖间/图片/', nomedia: true, dedup: 'sha256', incremental: true }),
})
const BACKUP_MIGRATORS = {
  // v0：无 version 字段的早期备份。只补齐信封默认值，不动 data 内容，
  // 清单哈希只算 data 段，迁移不破校验。
  // 只补信封版本，绝不碰 data：补段会破清单段落比对与束分类哈希。
  0: payload => ({ ...payload, version: 1, migratedFromVersion: 0 }),
}
export function migrateBackupPayload(payload) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) throw new Error('不是栖间的备份文件')
  let version = payload.version
  if (version === undefined || version === null) version = 0
  if (!Number.isInteger(version) || version < 0) throw new Error('备份文件版本号无效，未恢复')
  if (version > BACKUP_VERSION) throw new Error('不支持此版本的备份文件：来自更新版本的栖间（备份版本 ' + version + '），当前版本无法恢复，请先升级栖间，未修改本机数据')
  let current = payload
  while (version < BACKUP_VERSION) {
    const migrate = BACKUP_MIGRATORS[version]
    if (!migrate) throw new Error('不支持此版本的备份文件，未恢复')
    current = migrate(current)
    version = current.version
  }
  return current
}
export const BACKUP_DIR_LABEL = '下载/栖间/'
const EXCLUDED_LOCAL_KEYS = new Set(['ai-home.chatStorage.v1','ai-home.local.stateStorage.v1','ai-home.local.stateStorageError','ai-home.local.stateStorageNewer.v1','ai-home.local.heavyVersions.v1','ai-home.local.restoreMirrorCommit.v1','ai-home.local.assistantRosterMeta.v1','ai-home.local.restoreJournal.v1','ai-home.sessionToken', 'ai-home.restorePending', 'ai-home.speech.elevenlabs-key', 'ai-home.image.local-key','ai-home.douyin.auth','ai-home.mcpConnections','ai-home.local.hearingEvents'])
// 诊断/调试数据不进常规备份：记忆调试面板存的是原始查询与召回片段
// （ai-home.memoryDebug.v1.<person>），请求诊断/工具调试/生成打点存的是
// 原始请求与工具返回片段。它们只是本机排查材料，恢复时也不带回
// （localKeysForRestore 同走 isWholeBackupKey，老备份里的诊断键同样被滤掉），
// 正常聊天与记忆键不受影响。
const DIAGNOSTIC_LOCAL_KEY_PREFIXES = ['ai-home.memoryDebug.', 'ai-home.requestDiag', 'ai-home.toolDebug', 'ai-home.genDebug', 'ai-home.bootDiag']
export const isDiagnosticLocalKey = key => DIAGNOSTIC_LOCAL_KEY_PREFIXES.some(prefix => String(key || '').startsWith(prefix))
const excludedLocalKey=key=>String(key||'').includes('.corrupt-backup') || EXCLUDED_LOCAL_KEYS.has(key) || isDiagnosticLocalKey(key) || key.startsWith('ai-home.speech.local-key.') || key.startsWith('ai-home.image.local-key.') || key.startsWith('ai-home.widgetContext.') && key.endsWith('.grant')
// qijian.* 只白名单收无凭证的用户数据键：自主生活（定时/闹钟/哨兵/驱力）、
// 通知偏好、桌面顺序、抓娃娃收藏、快捷栏位置。Gmail/Notion/OAuth 凭证键
// 与桌面 audience 授权键永不进备份；未知 qijian.* 也不收（防伪造键注入）。
const QIJIAN_BACKUP_KEYS=new Set(['qijian.notification.preferences.v1','qijian.phone-desktop.order.v1',
  'qijian.pig-claw.caught.v1','qijian.quick-actions.position','qijian.quick-actions.edge','qijian.quick-actions.y'])
const canonicalOwnerKey=(key,prefix)=>{
  if(!key.startsWith(prefix))return false
  const raw=key.slice(prefix.length)
  if(!raw||raw.length>540)return false
  try{const id=decodeURIComponent(raw);return !!id.trim()&&id.length<=180&&encodeURIComponent(id)===raw}catch{return false}
}
const audienceKey=key=>{
  if(!key.startsWith('qijian.phone-desktop.audience.v1:'))return false
  try{const pair=JSON.parse(key.slice('qijian.phone-desktop.audience.v1:'.length))
    return Array.isArray(pair)&&pair.length===2&&pair.every(x=>typeof x==='string'&&x)}catch{return false}
}
const qijianBackupKey=key=>QIJIAN_BACKUP_KEYS.has(key)||canonicalOwnerKey(key,'qijian.autonomyLife.v1.')||audienceKey(key)
export const isWholeBackupKey=key=>!excludedLocalKey(key)&&(key.startsWith('ai-home.')||
  key===PULSE_SURFACE_STORAGE_KEY||!!pulseOwnerFromStorageKey(key)||qijianBackupKey(key))

export const BACKUP_KINDS = [
  // 模型/世界书/MCP 只保留恢复入口（旧文件照常恢复），新导出已停用：
  // 按已批准设计不备、换手机重填，供应商 Key 不再有出包的路（拍板E）。
  { id: 'models', label: '模型配置', prefix: '模型', desc: '已停用新备份（不备模型与 Key，换手机重填）；旧文件可恢复', keys: ['ai-home.vendors', 'ai-home.modelProfiles', 'ai-home.bindings', 'ai-home.modelConfig', 'ai-home.subscriptions', 'ai-home.apiKey', 'ai-home.routeState', 'ai-home.defaultModel'], serverKeys: true, exportDisabled: true },
  // 记忆分类带旧键：未迁移完的旧中期/画像/条目/销毁指纹不能因只备
  // core 而丢；恢复侧 transformLegacyRestore 改道 core，旧键不落回。
  { id: 'memory', label: '记忆', prefix: '记忆', desc: '所选助手的记忆（core 唯一源，含候选与归档）、身份卡与相册索引（照片在图片池）', keys: ['ai-home.identityCard', 'ai-home.identityMigrated', 'ai-home.local.memoryRecords', 'ai-home.memoryEntries', 'ai-home.memory'], keyPrefixes: ['ai-home.memoryCore.', 'ai-home.memoryCoreMigrated.v2.', 'ai-home.nightDream.', 'ai-home.midTermMemory.', 'ai-home.profileTraits.', 'ai-home.destroyedIntercept.'], serverMemory: true },
  { id: 'chat', label: '聊天记录', prefix: '聊天', desc: '所选助手的会话与消息文字、群聊、糖罐/记事本/游戏存档、Token 与中转账本（面板令牌不进包）；图片语音在图片池', keys: ['ai-home.conversations', 'ai-home.messages', 'ai-home.activeConversationIds', 'ai-home.candy.v1', 'ai-home.homeLife.v1', 'ai-home.chatNotebook.v1', 'ai-home.drawer.conversationPins', 'ai-home.chatDrafts', 'ai-home.imageStickers', 'ai-home.study.v1', 'ai-home.miniPhone.v1', 'ai-home.workflows.v1', 'ai-home.tokenLedger.v1', 'ai-home.usagePricing', 'ai-home.modelPricing', 'ai-home.relayLedger.v1', 'ai-home.relayMonitor.v1', 'ai-home.backgroundBudget.v1', FISH_KEY, FISH_PENDING_KEY, TRAVEL_KEY, QUESTIONS_KEY, SNACKS_KEY], keyPrefixes: ['ai-home.companionCircle.chat.v1.', 'ai-home.companionCircle.reply.v1.', 'ai-home.sugarJar.v1.', 'ai-home.phoneLayout.', 'ai-home.mediaUsage.'] },
  { id: 'world', label: '世界书', prefix: '世界书', desc: '已停用新备份（不备世界书，换手机重填）；旧文件可恢复', keys: ['ai-home.worldEntries', 'ai-home.worldbook'], exportDisabled: true },
  { id: 'mcp', label: 'MCP', prefix: 'MCP', desc: '已停用新备份（不备 MCP，换手机重填）；旧文件可恢复（不含 Token）', keys: ['ai-home.local.mcp', 'ai-home.local.mcpBindings'], serverMcp: true, exportDisabled: true },
  { id: 'full', label: '聊天+记忆', prefix: '整体', desc: '聊天文字 + 记忆 + 账本 + 名册/相册索引 + 设置小件（工具/通知开关、定位城市）；图片语音在图片池，模型/世界书/主题包不备', all: true, serverMemory: true },
]

// 聊天里的互动组件引用独立保存的定义与运行存档。分项导出先收候选，
// 按助手投影时再按消息引用精确裁剪，授权键始终不进入文件。
export function backupKind(id) {
  return BACKUP_KINDS.find(kind => kind.id === id)
}

export function isChatComponentKey(key){
  if(typeof key!=='string'||excludedLocalKey(key))return false
  try{
    if(key.startsWith('ai-home.phoneLayout.')){
      const scope=JSON.parse(decodeURIComponent(key.slice('ai-home.phoneLayout.'.length)))
      return Array.isArray(scope)&&scope.length===4&&scope.every(v=>typeof v==='string'&&v)
    }
    if(key.startsWith('ai-home.widgetContext.')){
      const suffix=key.slice('ai-home.widgetContext.'.length).replace(/\.interactive-state$/,'')
      const scope=JSON.parse(decodeURIComponent(suffix))
      return Array.isArray(scope)&&scope.length===5&&scope.every(v=>typeof v==='string'&&v)
    }
  }catch{}
  return false
}
const matchesKindKey=(kind,key)=>(kind.keys||[]).includes(key)||(kind.keyPrefixes||[]).some(prefix=>key.startsWith(prefix))||(kind.id==='chat'&&isChatComponentKey(key))
const SNAPSHOT_FIELDS_BY_KIND = {
  world: { worldEntries: 'ai-home.worldEntries', worldbook: 'ai-home.worldbook' },
  chat: { conversations: 'ai-home.conversations', messages: 'ai-home.messages', activeConversationIds: 'ai-home.activeConversationIds' },
  // 记忆快照分片：core/身份/旧 memory map 只存快照时分项备份不缺项
  memory: { memoryCore: null, identityCard: 'ai-home.identityCard', memory: 'ai-home.memory', memoryEntries: 'ai-home.memoryEntries' },
}
// 分项恢复的快照分片只留本类字段，畸形文件夹带的其他字段不落盘
function cropSnapshotForKind(raw, kindId) {
  const fields = SNAPSHOT_FIELDS_BY_KIND[kindId]
  if (!fields || typeof raw !== 'string') return null
  let snapshot = null
  try { snapshot = JSON.parse(raw) } catch { return null }
  if (!snapshot || typeof snapshot !== 'object' || Array.isArray(snapshot)) return null
  const part = {}
  for (const field of Object.keys(fields)) if (Object.hasOwn(snapshot, field)) part[field] = snapshot[field]
  return Object.keys(part).length ? JSON.stringify(part) : null
}
const backupValue=(key,value)=>key==='ai-home.local.policies'?JSON.stringify(backupPolicyRows(value))
  :key==='ai-home.local.mcp'?dropLatentRows(value)
  :key===RELAY_LEDGER_KEY?sanitizeRelayLedgerBackupValue(value):stripDeadBindingFields(key,value)

// 名册组装的暂存键：收集时带上供 buildRoster 抽最小身份，抽完即删，
// 绝不原样进瘦包（人物卡正文/设置不备）。
export const ROSTER_SOURCE_KEYS = ['ai-home.assistants', 'ai-home.characters', 'ai-home.userSettings', 'ai-home.local.state']
export function collectBackupLocal(storage, kindId) {
  const kind = backupKind(kindId)
  if (!kind || !storage) throw new Error('未知的备份类型')
  if (kind.exportDisabled)
    throw new Error('「' + kind.label + '」已停用新备份：按瘦身设计不备模型/世界书/MCP 与密钥，换手机时重填；旧备份文件仍可恢复')
  const out = {}
  // 白名单收集（删5）：只有登记过的聊天文字/记忆键进包，未知键默认
  // 不进、新功能加键要进先登记；ai-home.local.keys 这类密钥镜像
  // 再也混不进来。full = 聊天+记忆两类，chat/memory 只收本类。
  for (let i = 0; i < storage.length; i++) {
    const key = storage.key(i)
    if (!key || isDiagnosticLocalKey(key) || excludedLocalKey(key)) continue
    const category = slimCategoryOfKey(key)
    if (!category) continue
    // 自主生活只随完整瘦包，不进分项；设置小件例外（通知开关是
    // qijian.* 键，分项聊天/每日包也要带，关掉的不因换机变松）。
    if (kindId !== 'full' && (category !== kindId || (key.startsWith('qijian.') && !isSettingsSmallKey(key)))) continue
    out[key] = backupValue(key, storage.getItem(key) || '')
  }
  for (const key of ROSTER_SOURCE_KEYS) {
    const value = storage.getItem(key)
    if (typeof value === 'string') out[key] = value
  }
  return out
}
// 旧整体收集：只给「恢复旧整体包前的保险」用（修2，保险范围与恢复
// 范围对齐，能救回被旧包覆盖的设置/Key）。普通新备份永不走这里；
// 保险文件含密钥，备份中心明示、可手动清理、永不自动删。
export function collectLegacyWholeLocal(storage) {
  const out = {}
  for (let i = 0; i < storage.length; i++) {
    const key = storage.key(i)
    if (!key || !isWholeBackupKey(key)) continue
    out[key] = backupValue(key, storage.getItem(key) || '')
  }
  return stripLatentFromLocalMap(out, storage.getItem('ai-home.local.mcp'))
}

// 恢复核心键校验（P1）：备份文件/恢复入参里的核心数据键只要出现，
// 就必须是可解析且形状正确的 JSON——损坏/截断的核心键绝不能落盘
// 覆盖本机好数据（旧实现只看键名过滤，坏字符串原样 persist，重启
// 后读侧当空、首写回把损坏原文也抹掉）。非核心键不拦（旧备份兼容）。
const isPlainObject = value => !!value && typeof value === 'object' && !Array.isArray(value)
const objectOfArrays = value => isPlainObject(value) && Object.values(value).every(row => Array.isArray(row))
const validMessage = row => isPlainObject(row) && (typeof row.role === 'string' || typeof row.text === 'string' || typeof row.content === 'string')
const validMessageMap = value => objectOfArrays(value) && Object.values(value).every(rows => rows.every(validMessage))
const validConversationMap = value => objectOfArrays(value) && Object.values(value).every(rows => rows.every(row =>
  isPlainObject(row) && typeof row.id === 'string' && !!row.id &&
  (row.messages === undefined || Array.isArray(row.messages) && row.messages.every(validMessage))))
const validSnapshot = value => isPlainObject(value) &&
  (value.conversations === undefined || validConversationMap(value.conversations)) &&
  (value.messages === undefined || validMessageMap(value.messages))
const CORE_RESTORE_KEYS = {
  'ai-home.local.state': validSnapshot,
  'ai-home.conversations': validConversationMap,
  'ai-home.messages': validMessageMap,
  'ai-home.activeConversationIds': value => isPlainObject(value) && Object.values(value).every(row => typeof row === 'string'),
  'ai-home.memory': isPlainObject,
  'ai-home.memoryEntries': objectOfArrays,
  'ai-home.prompt': isPlainObject,
  'ai-home.characters': isPlainObject,
  'ai-home.worldEntries': value => Array.isArray(value) || objectOfArrays(value),
  'ai-home.worldbook': isPlainObject,
  'ai-home.projects': Array.isArray,
  'ai-home.workflows.v1': value => Array.isArray(value) || isPlainObject(value),
  'ai-home.miniPhone.v1': isPlainObject,
  'ai-home.study.v1': isPlainObject,
  'ai-home.candy.v1': isPlainObject,
  'ai-home.homeLife.v1': isPlainObject,
  [FISH_KEY]: validFishState,
  [FISH_PENDING_KEY]: validFishPending,
  [TRAVEL_KEY]: validTravelState,
  [QUESTIONS_KEY]: validQuestionsState,
  [SNACKS_KEY]: validSnacksState,
  'ai-home.local.memoryRecords': Array.isArray,
  'ai-home.identityCard': value => isPlainObject(value) && isPlainObject(value.fields),
}
export const RESTORE_CORE_KEYS = Object.keys(CORE_RESTORE_KEYS)
export function validateRestoreCoreKeys(local, { replace = false, slim = false } = {}) {
  if (!isPlainObject(local)) throw new Error('恢复数据格式无效，未修改本机数据')
  for (const [key, raw] of Object.entries(local)) {
    if (key === 'ai-home.local.policies') backupPolicyRows(raw)
    if (key.startsWith('ai-home.companionCircle.chat.v1.')) {
      let value; try { value = JSON.parse(raw) } catch { value = null }
      if (!Array.isArray(value) || !value.every(row => isPlainObject(row) && typeof row.id === 'string' && typeof row.text === 'string'))
        throw new Error('备份核心数据损坏（' + key + ' 群聊形状无效），已拒绝恢复，未修改本机数据')
    }
    if (key.startsWith('ai-home.memoryCore.')) {
      let value; try { value = JSON.parse(raw) } catch { value = null }
      if (!isPlainObject(value) || !Array.isArray(value.records))
        throw new Error('备份核心数据损坏（' + key + ' 无法解析或形状无效），已拒绝恢复，未修改本机数据')
    }
    if (key.startsWith('ai-home.nightDream.')) {
      let value; try { value = JSON.parse(raw) } catch { value = null }
      if (!isPlainObject(value))
        throw new Error('备份核心数据损坏（' + key + ' 无法解析或形状无效），已拒绝恢复，未修改本机数据')
    }
    if (key === 'ai-home.identityMigrated' && typeof raw !== 'string')
      throw new Error('备份核心数据损坏（ai-home.identityMigrated 形状无效），已拒绝恢复，未修改本机数据')
  }
  for (const [key, validate] of Object.entries(CORE_RESTORE_KEYS)) {
    if (!Object.hasOwn(local, key)) continue
    const raw = local[key]
    let value
    try { value = typeof raw === 'string' && raw ? JSON.parse(raw) : undefined } catch { value = undefined }
    if (value === undefined || !validate(value))
      throw new Error('备份核心数据损坏（' + key + ' 无法解析或形状无效），已拒绝恢复，未修改本机数据')
  }
  if (replace && slim) {
    // 瘦包回到那一天只删聊天/记忆范围（修1）：不要求整包快照，
    // 但聊天与记忆核心键至少要有真内容，空瘦包绝不执行删键。
    const hasChat = typeof local['ai-home.conversations'] === 'string'
    const hasMemory = Object.keys(local).some(key => key.startsWith('ai-home.memoryCore.') || key === 'ai-home.identityCard')
    if (!hasChat && !hasMemory)
      throw new Error('瘦身备份缺少聊天/记忆核心数据，已拒绝回到那一天，未修改本机数据')
  } else if (replace) {
    // 回到那一天会删掉备份里没有的键：快照核心键缺失/为空壳时
    // 绝不执行，否则等于拿空备份清空本机。
    const raw = local['ai-home.local.state']
    let state = null
    try { state = typeof raw === 'string' ? JSON.parse(raw) : null } catch { state = null }
    const recognized = ['version', 'assistants', 'themePrefs', 'modelConfig', 'conversations', 'messages', 'memoryEntries', 'memoryCore', 'identityCard', 'worldEntries']
    if (!isPlainObject(state) || !recognized.some(field => Object.hasOwn(state, field)))
      throw new Error('完整恢复备份缺少有效的核心快照（ai-home.local.state），已拒绝回到那一天，未修改本机数据')
  }
  return true
}

// 校验和只保证字节未变，不保证空壳能当完整恢复点。显式空聊天表
// 是合法新安装；缺失聊天/记忆内容声明则不具备可替代旧恢复点的证据。
export function validateCompleteRecoveryPayload(payload) {
  const local = payload?.data?.local
  validateRestoreCoreKeys(local)
  const snapshot = local['ai-home.local.state'] ? JSON.parse(local['ai-home.local.state']) : {}
  const hasCore = Object.hasOwn(local,'ai-home.conversations') || Object.hasOwn(local,'ai-home.messages')
    || Object.hasOwn(snapshot,'conversations') || Object.hasOwn(snapshot,'messages')
    || Object.keys(local).some(key=>key.startsWith('ai-home.memoryCore.') || key==='ai-home.local.memoryRecords' || key==='ai-home.memoryEntries')
    || Object.hasOwn(snapshot,'memoryCore') || Object.hasOwn(snapshot,'memoryEntries')
  if(!hasCore)throw new Error('完整备份缺少聊天或记忆核心段，不能作为完整恢复点')
  // 专库写入要求 role；历史仅有 text 的文件仍保留手动读取路径，
  // 但不能用于认证/轮换（真实专库恢复会拒绝这种行）。
  const cp=local['ai-home.conversations']?JSON.parse(local['ai-home.conversations']):snapshot.conversations
  if(cp&&Object.values(cp).some(list=>list.some(c=>(c.messages||[]).some(m=>typeof m.role!=='string'))))
    throw new Error('完整备份聊天角色字段缺失，不能作为已验证恢复点')
  return true
}
const restoreValue=(key,value)=>key==='ai-home.local.mcp'?dropLatentRows(value)
  :key===RELAY_LEDGER_KEY?sanitizeRelayLedgerBackupValue(value):stripDeadBindingFields(key,value)
const sanitizeRestore=out=>{
  const clean=stripLatentFromLocalMap(Object.fromEntries(Object.entries(out).map(([key,value])=>[key,restoreValue(key,value)])), out['ai-home.local.mcp'])
  validateRestoreCoreKeys(clean)
  return clean
}

export function localKeysForRestore(payload, kindId) {
  const kind = backupKind(kindId)
  if (!kind) throw new Error('未知的恢复类型')
  if (!payload || payload.app !== BACKUP_APP || !payload.data || typeof payload.data !== 'object') throw new Error('不是栖间的备份文件')
  const matches = key => payload.data.slim === 1 && !kind.exportDisabled
    ? !excludedLocalKey(key) && slimCategoryOfKey(key) === kindId
    : matchesKindKey(kind,key)
  if (payload.kind === kindId) {
    const source = payload.data.local && typeof payload.data.local === 'object' ? payload.data.local : {}
    // A category restore must never overwrite unrelated settings, even with a malformed file.
    if (kind.all) return sanitizeRestore(Object.fromEntries(Object.entries(source).filter(([key,value]) =>
      isWholeBackupKey(key) && typeof value === 'string')))
    const out = Object.fromEntries(Object.entries(source).filter(([key,value]) => typeof value === 'string' && matches(key)))
    const snapshotPart = cropSnapshotForKind(source['ai-home.local.state'], kindId)
    if (snapshotPart) out['ai-home.local.state'] = snapshotPart
    return sanitizeRestore(out)
  }
  if (payload.kind === 'full' && kindId !== 'full') {
    const out = {}
    const local = payload.data.local && typeof payload.data.local === 'object' ? payload.data.local : {}
    for (const [key, value] of Object.entries(local)) if (typeof value === 'string' && matches(key)) out[key] = value
    const snapshotPart = cropSnapshotForKind(local['ai-home.local.state'], kindId)
    if (snapshotPart) out['ai-home.local.state'] = snapshotPart
    return sanitizeRestore(out)
  }
  throw new Error('备份类型不匹配：这是「' + (backupKind(payload.kind)?.label || payload.kind) + '」，不能恢复到「' + kind.label + '」')
}

// 分项备份裁剪：overlayIdbBackupLocal 为完整性叠回全部重镜像键 +
// 完整快照，世界书/聊天分项若不裁，文件里夹带全部聊天与记忆明文
// （恢复侧过滤不误恢复，但文件发给别人等于发群聊记忆）。裁到本类
// 键/前缀 + 本类快照字段；镜像键缺失而快照里有本类字段时补回镜像
// 键，保证只存快照的旧数据分项备份不缺项。
export function cropBackupLocalToKind(local, kindId) {
  const kind = backupKind(kindId)
  if (!kind || kind.all || !local || typeof local !== 'object') return local
  const out = {}
  for (const [key, value] of Object.entries(local)) {
    if (typeof value !== 'string') continue
    if ((!excludedLocalKey(key) && (slimCategoryOfKey(key) === kindId || (kind.exportDisabled && matchesKindKey(kind,key)))) || ROSTER_SOURCE_KEYS.includes(key))
      out[key] = backupValue(key, value)
  }
  const fields = SNAPSHOT_FIELDS_BY_KIND[kindId]
  const rawSnapshot = local['ai-home.local.state']
  if (fields && typeof rawSnapshot === 'string') {
    let snapshot = null
    try { snapshot = JSON.parse(rawSnapshot) } catch { snapshot = null }
    if (snapshot && typeof snapshot === 'object' && !Array.isArray(snapshot)) {
      const part = {}
      for (const [field, mirrorKey] of Object.entries(fields)) {
        if (!Object.hasOwn(snapshot, field)) continue
        part[field] = snapshot[field]
        if (mirrorKey && out[mirrorKey] === undefined) out[mirrorKey] = JSON.stringify(snapshot[field])
      }
      if (Object.keys(part).length) out['ai-home.local.state'] = JSON.stringify(part)
    }
  }
  return out
}

export function backupFileName(kindId, date = new Date()) {
  const kind = backupKind(kindId)
  if (!kind) throw new Error('未知的备份类型')
  const pad = n => String(n).padStart(2, '0')
  const stamp = date.getFullYear() + '-' + pad(date.getMonth() + 1) + '-' + pad(date.getDate())
    + '-' + pad(date.getHours()) + pad(date.getMinutes()) + pad(date.getSeconds())
  return '栖间-' + kind.prefix + '-' + stamp + '.json'
}

export function kindFromFileName(name) {
  const text = String(name || '')
  return BACKUP_KINDS.find(kind => text.includes('-' + kind.prefix + '-'))?.id || ''
}

export function parseBackup(text) {
  let payload
  try { payload = JSON.parse(String(text || '')) } catch { throw new Error('备份文件不是有效的 JSON') }
  if (!payload || typeof payload !== 'object' || payload.app !== BACKUP_APP) throw new Error('不是栖间的备份文件')
  if (!backupKind(payload.kind)) throw new Error('备份类型无法识别')
  if (!payload.data || typeof payload.data !== 'object' || Array.isArray(payload.data)) throw new Error('备份内容为空')
  return migrateBackupPayload(payload)
}

// 文本是不是未来版本备份（束或裸 payload）：是则返回其版本号，否则 0。
// 调用方据此明示「请升级」，轮换扫描据此标 unknown 不删，绝不当损坏。
export function backupFutureVersion(text) {
  let parsed
  try { parsed = JSON.parse(String(text || '')) } catch { return 0 }
  if (!parsed || parsed.app !== BACKUP_APP) return 0
  const version = parsed.version
  return Number.isInteger(version) && version > BACKUP_VERSION ? version : 0
}

export function makeBackupEnvelope(kindId, local, server = {}, date = new Date()) {
  if (BACKUP_VERSION !== BACKUP_EXPORT_CONTRACT.writeVersion) throw new Error('备份导出契约漂移：写出版本与冻结契约不一致')
  return {
    app: BACKUP_APP,
    kind: kindId,
    version: BACKUP_VERSION,
    exportedAt: date.toISOString(),
    data: { local: local || {}, server: server || {} },
  }
}

export function summarizeBackup(payload) {
  const local = payload?.data?.local && typeof payload.data.local === 'object' ? payload.data.local : {}
  const server = payload?.data?.server && typeof payload.data.server === 'object' ? payload.data.server : {}
  const memory = server.memory && typeof server.memory === 'object' ? server.memory : {}
  let memoryCount = Object.values(memory).reduce((sum, list) => sum + (Array.isArray(list) ? list.length : 0), 0)
  try {
    const localMemory = JSON.parse(local['ai-home.local.memoryRecords'] || '[]')
    if (Array.isArray(localMemory)) memoryCount += localMemory.length
  } catch { /* Invalid backups are rejected during restore. */ }
  for (const [key, raw] of Object.entries(local)) {
    if (!key.startsWith('ai-home.memoryCore.')) continue
    try { const core = JSON.parse(raw); if (Array.isArray(core?.records)) memoryCount += core.records.length } catch { /* 恢复校验明示 */ }
  }
  const keys = server.keys && typeof server.keys === 'object' ? server.keys : {}
  // 旧包本地密钥计数（修15）：供应商/Key/订阅/local.keys 在包里就明说。
  let localApiKeys = 0
  try {
    const vendors = JSON.parse(local['ai-home.vendors'] || '[]')
    if (Array.isArray(vendors)) localApiKeys += vendors.filter(row => row?.apiKey || row?.key).length
  } catch { /* 损坏旧包恢复校验明示 */ }
  if (typeof local['ai-home.apiKey'] === 'string' && local['ai-home.apiKey'].length > 2) localApiKeys += 1
  if (typeof local['ai-home.local.keys'] === 'string' && local['ai-home.local.keys'].length > 2) localApiKeys += 1
  return {
    localKeys: Object.keys(local).length,
    memoryPeople: Object.keys(memory).length,
    memoryCount,
    apiKeys: Object.keys(keys).length + localApiKeys,
    slim: payload?.data?.slim === 1,
  }
}
export function dropLatentRows(value) {
  try {
    const rows = JSON.parse(value || '[]')
    if (!Array.isArray(rows)) return value
    // Latent 行整行不进备份；其余 MCP 行的 token/自定义请求头/分助手
    // token 是密钥，不进备份明文（恢复后在 MCP 页重填，绑定保留）。
    return JSON.stringify(rows.filter(row => row?.provider !== 'latent')
      .map(row => { const { token, headers, assistantTokens, ...rest } = row || {}; return rest }))
  } catch { return value }
}
// 死绑定轨不进备份：chatPool 只留世界书池，bindings 去 mcpIds。
export function stripDeadBindingFields(key, value) {
  try {
    if (key === 'ai-home.chatPool') {
      const pool = JSON.parse(value || 'null')
      if (pool && typeof pool === 'object') { const { mcpIds, ...rest } = pool; return JSON.stringify(rest) }
    }
    if (key === 'ai-home.bindings') {
      const bindings = JSON.parse(value || 'null')
      if (bindings && typeof bindings === 'object' && !Array.isArray(bindings))
        return JSON.stringify(Object.fromEntries(Object.entries(bindings).map(([id, row]) => {
          if (!row || typeof row !== 'object') return [id, row]
          const { mcpIds, ...rest } = row; return [id, rest]
        })))
    }
  } catch { /* 损坏原样保留给恢复校验明示 */ }
  return value
}
export function stripLatentFromLocalMap(map, originalCatalog) {
  const out = { ...map }
  let latentIds = new Set()
  try {
    const rows = JSON.parse(originalCatalog ?? out['ai-home.local.mcp'] ?? '[]')
    if (Array.isArray(rows)) latentIds = new Set(rows.filter(r => r?.provider === 'latent').map(r => r.id))
  } catch { /* 目录损坏原样保留给恢复校验明示 */ }
  if (typeof out['ai-home.local.mcp'] === 'string') out['ai-home.local.mcp'] = dropLatentRows(out['ai-home.local.mcp'])
  if (latentIds.size && typeof out['ai-home.local.mcpBindings'] === 'string') {
    try {
      const bindings = JSON.parse(out['ai-home.local.mcpBindings'])
      if (bindings && typeof bindings === 'object' && !Array.isArray(bindings)) {
        for (const person of Object.keys(bindings))
          if (Array.isArray(bindings[person])) bindings[person] = bindings[person].filter(id => !latentIds.has(id))
        out['ai-home.local.mcpBindings'] = JSON.stringify(bindings)
      }
    } catch { /* 绑定损坏原样保留 */ }
  }
  return out
}
