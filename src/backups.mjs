import {TRAVEL_KEY,validTravelState} from './travelGame.mjs'
import {QUESTIONS_KEY,validQuestionsState} from './questionsGame.mjs'
import {SNACKS_KEY,validSnacksState} from './snacksGame.mjs'
import {FISH_KEY,FISH_PENDING_KEY,validFishState,validFishPending} from './fishpond.mjs'
// 分类备份：模型 / 记忆 / 聊天 / 整体。纯逻辑放这里，文件落盘由原生桥或浏览器下载完成。
import { pulseOwnerFromStorageKey } from './autonomyPulse.mjs'
import { PULSE_SURFACE_STORAGE_KEY } from './pulseSurfaces.mjs'
import { sanitizeLatentCatalogForBackup } from './latentMcp.mjs'
import { RELAY_LEDGER_KEY, sanitizeRelayLedgerBackupValue } from './relayLedger.mjs'

export const BACKUP_APP = 'qijian'
export const BACKUP_VERSION = 1
export const BACKUP_DIR_LABEL = '下载/栖间/'
const EXCLUDED_LOCAL_KEYS = new Set(['ai-home.chatStorage.v1','ai-home.local.stateStorage.v1','ai-home.local.stateStorageError','ai-home.local.stateStorageNewer.v1','ai-home.local.heavyVersions.v1','ai-home.local.restoreMirrorCommit.v1','ai-home.local.assistantRosterMeta.v1','ai-home.local.restoreJournal.v1','ai-home.sessionToken', 'ai-home.restorePending', 'ai-home.speech.elevenlabs-key', 'ai-home.image.local-key','ai-home.douyin.auth'])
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
  { id: 'models', label: '模型配置', prefix: '模型', desc: '供应商 / 模型 / 绑定 / API Key', keys: ['ai-home.vendors', 'ai-home.modelProfiles', 'ai-home.bindings', 'ai-home.modelConfig', 'ai-home.subscriptions', 'ai-home.apiKey', 'ai-home.routeState', 'ai-home.defaultModel'], serverKeys: true },
  { id: 'memory', label: '记忆', prefix: '记忆', desc: '所选助手的记忆，含候选与归档', keys: ['ai-home.local.memoryRecords', 'ai-home.memoryAuto', 'ai-home.memoryModels'], keyPrefixes: ['ai-home.memoryAuto.', 'ai-home.memoryModels.', 'ai-home.midTermMemory.', 'ai-home.destroyedIntercept.'], serverMemory: true },
  { id: 'chat', label: '聊天记录', prefix: '聊天', desc: '所选助手的会话、消息与附件，含三人群聊与游戏存档', keys: ['ai-home.conversations', 'ai-home.messages', 'ai-home.activeConversationIds', 'ai-home.candy.v1', FISH_KEY, FISH_PENDING_KEY, TRAVEL_KEY, QUESTIONS_KEY, SNACKS_KEY], keyPrefixes: ['ai-home.companionCircle.chat.v1.', 'ai-home.companionCircle.reply.v1.'] },
  { id: 'world', label: '世界书', prefix: '世界书', desc: '世界书条目 / 助手世界书内容', keys: ['ai-home.worldEntries', 'ai-home.worldbook'] },
  { id: 'mcp', label: 'MCP', prefix: 'MCP', desc: 'MCP 连接 / 本地服务配置', keys: ['ai-home.mcpConnections', 'ai-home.local.mcp', 'ai-home.local.mcpBindings'], serverMcp: true },
  { id: 'full', label: '整体数据', prefix: '整体', desc: '以上全部 + 世界书 / 主题 / 偏好', all: true, serverKeys: true, serverMemory: true, serverMcp: true },
]

// 聊天里的互动组件引用独立保存的定义与运行存档。分项导出先收候选，
// 按助手投影时再按消息引用精确裁剪，授权键始终不进入文件。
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

export function backupKind(id) {
  return BACKUP_KINDS.find(kind => kind.id === id) || null
}

// Latent 双 token 不进任何备份（同模式整体/MCP 备份也剥）：只留卡片与绑定，
// 恢复后重新连接填 token；恢复侧同样剥，防手改备份把 token 带回来。
// 中转账本面板令牌同 Latent token 口径：任何备份都不带，恢复也不带回。
const backupValue=(key,value)=>key==='ai-home.local.mcp'?sanitizeLatentCatalogForBackup(value)
  :key===RELAY_LEDGER_KEY?sanitizeRelayLedgerBackupValue(value):value

export function collectBackupLocal(storage, kindId) {
  const kind = backupKind(kindId)
  if (!kind || !storage) throw new Error('未知的备份类型')
  const out = {}
  if (kind.all) {
    for (let i = 0; i < storage.length; i++) {
      const key = storage.key(i)
      if (!key || !isWholeBackupKey(key)) continue
      out[key] = backupValue(key, storage.getItem(key) || '')
    }
    return out
  }
  for (const key of kind.keys) {
    const value = storage.getItem(key)
    if (typeof value === 'string' && !isDiagnosticLocalKey(key)) out[key] = backupValue(key, value)
  }
  for (let i = 0; i < storage.length; i++) {
    const key = storage.key(i)
    if (key && !isDiagnosticLocalKey(key) && matchesKindKey(kind,key)) out[key] = backupValue(key, storage.getItem(key) || '')
  }
  return out
}

// 恢复核心键校验（P1）：备份文件/恢复入参里的核心数据键只要出现，
// 就必须是可解析且形状正确的 JSON——损坏/截断的核心键绝不能落盘
// 覆盖本机好数据（旧实现只看键名过滤，坏字符串原样 persist，重启
// 后读侧当空、首写回把损坏原文也抹掉）。非核心键不拦（旧备份兼容）。
const isPlainObject = value => !!value && typeof value === 'object' && !Array.isArray(value)
const objectOfArrays = value => isPlainObject(value) && Object.values(value).every(row => Array.isArray(row))
const CORE_RESTORE_KEYS = {
  'ai-home.local.state': isPlainObject,
  'ai-home.conversations': objectOfArrays,
  'ai-home.messages': objectOfArrays,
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
  [FISH_KEY]: validFishState,
  [FISH_PENDING_KEY]: validFishPending,
  [TRAVEL_KEY]: validTravelState,
  [QUESTIONS_KEY]: validQuestionsState,
  [SNACKS_KEY]: validSnacksState,
  'ai-home.local.memoryRecords': Array.isArray,
}
export const RESTORE_CORE_KEYS = Object.keys(CORE_RESTORE_KEYS)
export function validateRestoreCoreKeys(local, { replace = false } = {}) {
  if (!isPlainObject(local)) throw new Error('恢复数据格式无效，未修改本机数据')
  for (const [key, validate] of Object.entries(CORE_RESTORE_KEYS)) {
    if (!Object.hasOwn(local, key)) continue
    const raw = local[key]
    let value
    try { value = typeof raw === 'string' && raw ? JSON.parse(raw) : undefined } catch { value = undefined }
    if (value === undefined || !validate(value))
      throw new Error('备份核心数据损坏（' + key + ' 无法解析或形状无效），已拒绝恢复，未修改本机数据')
  }
  if (replace) {
    // 回到那一天会删掉备份里没有的键：快照核心键缺失/为空壳时
    // 绝不执行，否则等于拿空备份清空本机。
    const raw = local['ai-home.local.state']
    let state = null
    try { state = typeof raw === 'string' ? JSON.parse(raw) : null } catch { state = null }
    const recognized = ['version', 'assistants', 'themePrefs', 'modelConfig', 'conversations', 'messages', 'memoryEntries', 'worldEntries']
    if (!isPlainObject(state) || !recognized.some(field => Object.hasOwn(state, field)))
      throw new Error('完整恢复备份缺少有效的核心快照（ai-home.local.state），已拒绝回到那一天，未修改本机数据')
  }
  return true
}

const restoreValue=(key,value)=>key==='ai-home.local.mcp'?sanitizeLatentCatalogForBackup(value)
  :key===RELAY_LEDGER_KEY?sanitizeRelayLedgerBackupValue(value):value
const sanitizeRestore=out=>{
  const clean=Object.fromEntries(Object.entries(out).map(([key,value])=>[key,restoreValue(key,value)]))
  validateRestoreCoreKeys(clean)
  return clean
}

export function localKeysForRestore(payload, kindId) {
  const kind = backupKind(kindId)
  if (!kind) throw new Error('未知的恢复类型')
  if (!payload || payload.app !== BACKUP_APP || !payload.data || typeof payload.data !== 'object') throw new Error('不是栖间的备份文件')
  if (payload.kind === kindId) {
    const source = payload.data.local && typeof payload.data.local === 'object' ? payload.data.local : {}
    // A category restore must never overwrite unrelated settings, even with a malformed file.
    if (kind.all) return sanitizeRestore(Object.fromEntries(Object.entries(source).filter(([key,value]) =>
      isWholeBackupKey(key) && typeof value === 'string')))
    return sanitizeRestore(Object.fromEntries(Object.entries(source).filter(([key,value]) => typeof value === 'string' && matchesKindKey(kind,key))))
  }
  if (payload.kind === 'full' && kindId !== 'full') {
    const out = {}
    const local = payload.data.local && typeof payload.data.local === 'object' ? payload.data.local : {}
    for (const [key, value] of Object.entries(local)) if (typeof value === 'string' && matchesKindKey(kind,key)) out[key] = value
    return sanitizeRestore(out)
  }
  throw new Error('备份类型不匹配：这是「' + (backupKind(payload.kind)?.label || payload.kind) + '」，不能恢复到「' + kind.label + '」')
}

// 分项备份裁剪：overlayIdbBackupLocal 为完整性叠回全部重镜像键 +
// 完整快照，世界书/聊天分项若不裁，文件里夹带全部聊天与记忆明文
// （恢复侧过滤不误恢复，但文件发给别人等于发群聊记忆）。裁到本类
// 键/前缀 + 本类快照字段；镜像键缺失而快照里有本类字段时补回镜像
// 键，保证只存快照的旧数据分项备份不缺项。
const SNAPSHOT_FIELDS_BY_KIND = {
  world: { worldEntries: 'ai-home.worldEntries', worldbook: 'ai-home.worldbook' },
  chat: { conversations: 'ai-home.conversations', messages: 'ai-home.messages', activeConversationIds: 'ai-home.activeConversationIds' },
}
export function cropBackupLocalToKind(local, kindId) {
  const kind = backupKind(kindId)
  if (!kind || kind.all || !local || typeof local !== 'object') return local
  const out = {}
  for (const [key, value] of Object.entries(local)) {
    if (typeof value !== 'string') continue
    if (matchesKindKey(kind,key))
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
        if (out[mirrorKey] === undefined) out[mirrorKey] = JSON.stringify(snapshot[field])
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
  if (payload.version !== BACKUP_VERSION) throw new Error('不支持此版本的备份文件')
  if (!payload.data || typeof payload.data !== 'object') throw new Error('备份内容为空')
  return payload
}

export function makeBackupEnvelope(kindId, local, server = {}, date = new Date()) {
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
  const keys = server.keys && typeof server.keys === 'object' ? server.keys : {}
  return {
    localKeys: Object.keys(local).length,
    memoryPeople: Object.keys(memory).length,
    memoryCount,
    apiKeys: Object.keys(keys).length,
  }
}
