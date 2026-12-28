// 瘦身备份白名单与媒体引用（2026-12-27 备份存储块，顾惟按推荐拍板）：
// 新备份只备聊天文字+记忆（每日文字、每周完整），图片/语音进
// Download/栖间/图片/ 去重池，包里只留引用。模型/世界书/MCP/主题/
// 设置不进新包（换手机重填），密钥因此没有出包的路。旧备份照常恢复，
// 这里的白名单只管新写出，绝不拿来过滤旧包恢复。
//
// 拍板 C 小件：名册最小身份、相册索引、糖罐/糖果柜、记事本随包；
// 游戏存档、书房、小手机桌面/组件、工作流也随包（小、丢了找不回，
// 内嵌图片抽到池里只留引用）。账随包（模型与账块补29，顾惟按推荐
// 拍板）：Token 累计账、media 用量、唯一价格源、中转账本配置
//（面板令牌抹掉）、旧中转记录、后台软上限都是小件，换机账不断；
// 恢复时账本与本机合并只增不减。草稿随聊天文字走。
export const SLIM_BACKUP_VERSION = 1
export const POOL_DIR_LABEL = '下载/栖间/图片/'
export const POOL_REF_PREFIX = 'qijian-pool://'

const CHAT_KEYS = new Set([
  'ai-home.conversations', 'ai-home.messages', 'ai-home.activeConversationIds',
  'ai-home.chatNotebook.v1', 'ai-home.drawer.conversationPins', 'ai-home.chatDrafts',
  'ai-home.candy.v1', 'ai-home.imageStickers',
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
const SECRET_FIELD = /(api[-_]?key|access[-_]?key|token|secret|password|passwd|authorization|credential|private[-_]?key)/i
export function collectSecretValues(storage) {
  const values = new Set()
  const add = value => {
    if (typeof value !== 'string' || value.length < 8) return
    values.add(value)
    // Authorization 头里是「Bearer <令牌>」：聊天里只引用令牌本体
    // 时也要剥，整串和裸令牌都收。
    const bearer = /^Bearer\s+(.+)$/i.exec(value)
    if (bearer && bearer[1].length >= 8) values.add(bearer[1])
  }
  // 真实形状（复扫实测）：供应商 Key 在 vendors[].keys[].value、
  // local.keys 是 {person: Key}、MCP 分助手令牌在
  // assistantTokens{person: 令牌}、请求头在 headers{名: 值}——
  // 字段名都不带 key/token，只认字段名会整批漏采。walk 带父字段：
  // 父级是 keys/assistantTokens/headers 时值全收；value 字段在
  // 这些密钥源键里就是令牌值（vendors/subscriptions/账本）。
  const walk = (value, fieldName, parentName) => {
    if (typeof value === 'string') {
      if ((fieldName && SECRET_FIELD.test(fieldName)) || fieldName === 'value'
        || ['keys', 'assistantTokens', 'headers'].includes(parentName)) add(value)
      return
    }
    if (Array.isArray(value)) { for (const row of value) walk(row, fieldName, parentName); return }
    if (value && typeof value === 'object')
      for (const [name, row] of Object.entries(value)) walk(row, name, fieldName)
  }
  for (const key of SECRET_VALUE_KEYS) {
    let raw = null
    try { raw = storage?.getItem(key) } catch { raw = null }
    if (typeof raw !== 'string' || !raw) continue
    try {
      const parsed = JSON.parse(raw)
      // local.keys 是 {person: Key} 平铺映射，值全是密钥。
      if (['ai-home.local.keys', 'ai-home.apiKey'].includes(key) && parsed && typeof parsed === 'object' && !Array.isArray(parsed))
        for (const row of Object.values(parsed)) add(row)
      else if (typeof parsed === 'string' && ['ai-home.apiKey', 'ai-home.sessionToken'].includes(key)) add(parsed)
      else walk(parsed, '', '')
    } catch { add(raw) }
  }
  // speech/image 分助手本地 Key 前缀；向量单独 Key 在
  // ai-home.vectorRecall.<助手> 的 apiKey 字段（修31，此前漏采）。
  try {
    for (let i = 0; i < (storage?.length || 0); i++) {
      const key = storage.key(i)
      if (!key) continue
      if (key.includes('.local-key.') || key.startsWith('ai-home.speech.local-key.') || key.startsWith('ai-home.image.local-key.')) {
        // 分助手独立 Key 存的是 JSON 形状 {binding|endpoint, value}：
        // 整串当密钥值采，聊天里只引用裸 Key 时剥不掉、明文进包
        // （账侧复扫 P1-1）。解析采裸 value，整串也留一份防整段引用。
        const raw = storage.getItem(key)
        if (typeof raw !== 'string' || !raw) continue
        if (raw.length >= 8) values.add(raw)
        try { walk(JSON.parse(raw), '', '') } catch { add(raw) }
      } else if (key.startsWith('ai-home.vectorRecall.')) {
        const raw = storage.getItem(key)
        if (typeof raw !== 'string' || !raw) continue
        try { walk(JSON.parse(raw), '', '') } catch { add(raw) }
      }
    }
  } catch { /* 枚举失败白名单仍挡住整键 */ }
  return [...values].sort((a, b) => b.length - a.length)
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
