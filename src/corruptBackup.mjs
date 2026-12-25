// 损坏数据保留：读坏绝不当空覆盖。原文先抄到 <key>.corrupt-backup
// （二次损坏轮换 .prev），调用方据此禁止空写回、页面明示，等人工/
// 恢复处理。守卫口径（rescan P1-3）：
//   - 原文保留成功 → 照常落盘；
//   - 保留失败 + incoming 是空ish/默认空壳（空读派生，含默认两人/
//     补名空卡/默认主题/modelConfig 7.2）→ 拒绝，保住唯一原文；
//   - 保留失败 + incoming 带真实非空内容（用户重新配置）→ 照常落盘
//     不锁死，但诊断明示「原文未能保留已被新内容覆盖」，绝不谎报
//     已保留。诊断写 qijian.errorLog.v1（应用报错同通道，best-effort：
//     配额满时诊断本身也可能写不进，返回值 unpreservedOverwrite 供
//     调用方再明示）。
export const corruptBackupKey = key => key + '.corrupt-backup'
export const isCorruptBackupKey = key =>
  typeof key === 'string' && (key.endsWith('.corrupt-backup') || key.endsWith('.corrupt-backup.prev'))

const ERROR_LOG_KEY = 'qijian.errorLog.v1'
function noteCorruptDiagnostic(storage, message) {
  try {
    let log = []
    try { const parsed = JSON.parse(storage?.getItem(ERROR_LOG_KEY) || '[]'); if (Array.isArray(parsed)) log = parsed } catch { /* 诊断日志本身损坏就重建 */ }
    log.unshift({ at: Date.now(), source: '存储落盘', message: String(message).slice(0, 500) })
    storage?.setItem(ERROR_LOG_KEY, JSON.stringify(log.slice(0, 30)))
    return true
  } catch { return false }
}

// 详细版保留：{backupKey, preserved, prevPreserved}。
// preserved = 主槽现在就是这份原文；prevPreserved = 轮换时旧原文
// 成功挪进 .prev（无旧原文时为 true）。任一步写失败都如实返回
// false，不吞错谎报（rescan P2：.prev 轮换失败曾被吞仍覆盖主槽
// 且谎报保留成功）。
export function preserveCorruptRawDetailed(storage, key, raw) {
  const backupKey = corruptBackupKey(key)
  if (typeof raw !== 'string' || !raw) return { backupKey, preserved: true, prevPreserved: true }
  let existing
  try { existing = storage?.getItem(backupKey) } catch { return { backupKey, preserved: false, prevPreserved: false } }
  if (existing === raw) return { backupKey, preserved: true, prevPreserved: true }
  if (existing == null) {
    try { storage?.setItem(backupKey, raw) } catch { return { backupKey, preserved: false, prevPreserved: true } }
    let ok = false
    try { ok = storage?.getItem(backupKey) === raw } catch { ok = false }
    return { backupKey, preserved: ok, prevPreserved: true }
  }
  // 二次损坏轮换：旧原文先挪 .prev 并回读确认，成功才覆盖主槽；
  // .prev 写不进就停手——主槽旧原文和当前键新原文都原样保留，
  // 不为了留新原文毁掉旧原文。
  let prevPreserved = false
  try {
    storage?.setItem(backupKey + '.prev', existing)
    prevPreserved = storage?.getItem(backupKey + '.prev') === existing
  } catch { prevPreserved = false }
  if (!prevPreserved) return { backupKey, preserved: false, prevPreserved: false }
  try { storage?.setItem(backupKey, raw) } catch { return { backupKey, preserved: false, prevPreserved: true } }
  let ok = false
  try { ok = storage?.getItem(backupKey) === raw } catch { ok = false }
  return { backupKey, preserved: ok, prevPreserved: true }
}

export function preserveCorruptRaw(storage, key, raw) {
  return preserveCorruptRawDetailed(storage, key, raw).backupKey
}

// raw 为 null/空 = 无数据（非损坏）；解析出 null 同样按无数据
// （rescan P2：形状误判 null 为损坏弹诊断）；有内容但解析不出/
// 形状不对 = 损坏。
export function parseStoredJson(raw, validate) {
  if (raw == null || raw === '') return { status: 'empty', value: null }
  let value
  try { value = JSON.parse(raw) } catch { return { status: 'corrupt', value: null } }
  if (value === null) return { status: 'empty', value: null }
  if (validate && !validate(value)) return { status: 'corrupt', value: null }
  return { status: 'ok', value }
}

export function preserveCorruptRawOk(storage, key, raw) {
  if (typeof raw !== 'string' || !raw) return true
  return preserveCorruptRawDetailed(storage, key, raw).preserved
}
// 结构空壳判定（rescan 82c0 P1-1）：空读 normalize 派生的首写不止
// []/{}——[{}]、{"a":0}、{"a":false}、{"a":{"b":""}} 同样不带任何
// 真实内容。守卫只在「已存原文损坏且保留失败」时才用它拦写，拦下
// 的至多是一次空壳写回；用户真改出内容（非空字符串/非零数/true/
// 带字段的条目）照常放行不锁死。顶层普通文本/数字串（'0'、更新
// 地址）是真实内容不算空——只有 JSON 结构内部的 0/false 算空壳。
export function emptyishValue(value) {
  if (value == null || value === '') return true
  if (typeof value === 'number') return value === 0
  if (typeof value === 'boolean') return value === false
  if (Array.isArray(value)) return value.every(emptyishValue)
  if (typeof value === 'object') return Object.values(value).every(emptyishValue)
  if (typeof value === 'string') {
    // 调用方可能传 JSON 序列化后的字符串（safeLocalSet 的 value）：
    // '[]'/'{}'/'null'/'""'/'{"a":[]}' 都是空读派生的空写，绝不能
    // 当「真实新内容」放行覆盖唯一原文（rescan P1-A 注入确认）。
    // 解析不出的普通文本、数字/布尔字符串是真实内容，不算空。
    const text = value.trim()
    if (!/^[[{"]/.test(text) && text !== 'null') return false
    try { return emptyishValue(JSON.parse(text)) } catch { return false }
  }
  return false
}

// ── 默认空壳判定（rescan 82c0 P1-1）──────────────────────────────
// 读坏回退的默认值不是结构空：assistants 默认两人、characters 补名
// 空卡、themePrefs 默认主题、modelConfig 的 usdToCny '7.2'，
// emptyishValue 全判「真实内容」，保留失败时 effect 首写就把唯一
// 原文覆盖成默认名单/默认主题。按各键默认值逐字段比对：incoming
// 与默认壳无差别（或只是默认壳的子集）= 空读派生，守卫拦截；任一
// 字段被用户真改过（改名/填卡/换主题/填 endpoint…）即真实内容
// 放行。默认值与 App/theme/characterCard/resourceBindings 同源，
// 改默认值时同步这里（单测 residual-storage 有对照断言）。
const parseMaybeJson = value => {
  if (typeof value !== 'string') return value
  const text = value.trim()
  if (!/^[[{"]/.test(text) && text !== 'null') return value
  try { return JSON.parse(text) } catch { return value }
}
const plainObject = value => !!value && typeof value === 'object' && !Array.isArray(value)
const LEGACY_DEFAULT_ASSISTANTS = {
  'assistant-yanweixi': ['晏未晞', 'assistant-001', '默认助手', ''],
  'assistant-yanshuo': ['言朔', 'assistant-002', '默认助手2号', ''],
}
const DEFAULT_THEME_PREFS = { theme: 'lavender', font: 'sans', scale: 100, radius: 16, chatBackground: 'theme', chatBgOpacity: 100, bubble: 'soft' }
const blankModelConfigShell = value => plainObject(value) &&
  Object.entries(value).every(([field, fieldValue]) =>
    field === 'usdToCny' ? fieldValue === '7.2' || fieldValue === '' || fieldValue == null
      : emptyishValue(fieldValue))
const blankCharacterShell = value => plainObject(value) &&
  Object.entries(value).every(([field, fieldValue]) =>
    // name 由 alignCardNames 从 assistants 补（可能是用户改过的名），
    // 其余字段全空才算空卡；填过描述/头像/设定任一即真实内容。
    field === 'name' ? typeof fieldValue === 'string' : emptyishValue(fieldValue))
// vendors 默认派生壳（scan77 P1-2）：vendors 读坏回退 null →
// normalizeVendors 给出 7 家预置空壳（名称/地址/头像非空，
// emptyish 判真实），订阅同步再往上叠订阅派生行（带令牌 Key 与
// 勾选模型，全从 subscriptions 派生）。保留失败时 effect 首写就
// 把含供应商 Key 的唯一原文覆盖成预置+订阅行。判定：每行要么是
// 未改过的预置行（无 Key 值/无勾选模型/无自定义字段），要么是
// 订阅派生行（subscription 标记）；任一自定义供应商、预置行填了
// Key/勾了模型/改了名或地址 = 真实新配置放行不锁死。默认值与
// vendors.mjs BUILTIN_VENDORS/normalizeVendors 同源，改时同步。
const BUILTIN_VENDOR_SHELLS = {
  deepseek: ['DeepSeek', 'https://api.deepseek.com/v1', '🐳'],
  siliconflow: ['硅基流动', 'https://api.siliconflow.cn/v1', '◇'],
  zhipu: ['智谱 GLM', 'https://open.bigmodel.cn/api/paas/v4', '◈'],
  moonshot: ['月之暗面', 'https://api.moonshot.cn/v1', '☾'],
  dashscope: ['通义千问', 'https://dashscope.aliyuncs.com/compatible-mode/v1', '❖'],
  openai: ['OpenAI', 'https://api.openai.com/v1', '✳'],
  ollama: ['Ollama 本地', 'http://127.0.0.1:11434/v1', '🦙'],
}
const blankBalanceShell = value => value == null || (plainObject(value) &&
  value.enabled !== true && !value.estimatePerCall && !value.usedField &&
  (!value.preset || value.preset === 'newapi-token') &&
  (!value.path || value.path === '/api/usage/token/') &&
  (!value.field || value.field === 'data.total_available') &&
  (!value.divisor || value.divisor === 500000) &&
  (!value.currency || value.currency === '$'))
const vendorShellRow = row => {
  if (!plainObject(row) || typeof row.id !== 'string') return false
  // 订阅派生行：令牌/模型都从 subscriptions 同步过来，不是用户在
  // vendors 里新配的内容；它单独出现不能证明 vendors 原文可弃。
  if (row.subscription || row.subscriptionChannel || row.subscriptionAccountId) return true
  const preset = BUILTIN_VENDOR_SHELLS[row.id]
  if (!preset) return false
  const [name, endpoint, avatar] = preset
  return (!row.name || row.name === name) &&
    (!row.endpoint || row.endpoint === endpoint) &&
    (!row.avatar || row.avatar === avatar) &&
    row.enabled !== false && row.hidden !== true &&
    (!row.usage || row.usage === 'chat') && !row.group &&
    (!row.providerType || row.providerType === 'openai') &&
    (!row.apiProtocol || row.apiProtocol === 'openai') &&
    row.responseApi !== true && row.promptCacheKey !== true &&
    !row.apiPath && !row.modelsPath &&
    (Array.isArray(row.keys) ? row.keys.every(k => !k?.value) : !row.keys) &&
    (Array.isArray(row.models)
      ? row.models.every(m => !m?.selected && m?.pausedSelection !== true) : !row.models) &&
    emptyishValue(row.modelOverrides ?? {}) && blankBalanceShell(row.balance)
}
// chatDisplay 默认派生壳（scan77 P1-2）：读坏回退 DEFAULT_CHAT_DISPLAY
// 整包（fontSize 12/avatarSize 32/一串 true…），saveChatDisplay
// partial 保存把默认整包写回。逐字段比对默认值（与
// chatDisplayPrefs.mjs DEFAULT_CHAT_DISPLAY 同源）；改过任一字段
// （字号/城市/开关…）即真实内容放行。
const DEFAULT_CHAT_DISPLAY_SHELL = {
  fontSize: 12, avatarSize: 32, avatarShape: 'circle', toolsEnabled: true,
  toolMountMode: 'adaptive', historyMode: 'lean', streamOutput: true,
  timeEnabled: true, weatherCity: '', lastChatEnabled: false,
  locationEnabled: false, locationLabel: '', assistantAvatar: true,
  userAvatar: true, assistantName: true, userName: true, time: true,
  timePos: 'above', token: true, showReasoning: true,
  autoTranslateReasoning: false, showReasoningDuration: true,
  showToolCalls: true, toolRoundLimit: 10,
}
export function defaultShellValue(key, value) {
  const parsed = parseMaybeJson(value)
  if (emptyishValue(parsed)) return true
  switch (key) {
    case 'ai-home.assistants':
      return Array.isArray(parsed) && parsed.length > 0 && parsed.every(entry =>
        plainObject(entry) && Object.hasOwn(LEGACY_DEFAULT_ASSISTANTS, entry.id) &&
        LEGACY_DEFAULT_ASSISTANTS[entry.id].includes(entry.name ?? '') &&
        Object.entries(entry).every(([field, fieldValue]) =>
          field === 'id' || field === 'name' ||
          (field === 'createdAt' && (!fieldValue || fieldValue === '1970-01-01T00:00:00.000Z')) ||
          emptyishValue(fieldValue)))
    case 'ai-home.characters':
      return plainObject(parsed) && Object.values(parsed).every(blankCharacterShell)
    case 'ai-home.themePrefs':
      return plainObject(parsed) &&
        Object.entries(parsed).every(([field, fieldValue]) =>
          Object.hasOwn(DEFAULT_THEME_PREFS, field)
            ? fieldValue === DEFAULT_THEME_PREFS[field]
            : emptyishValue(fieldValue))
    case 'ai-home.modelConfig':
      return blankModelConfigShell(parsed) ||
        (plainObject(parsed) && Object.values(parsed).every(blankModelConfigShell))
    case 'ai-home.timeZone':
      // normalizeTimeZone 读坏/缺失回退 Asia/Shanghai，首写即默认壳。
      return parsed === 'Asia/Shanghai'
    case 'ai-home.roomName':
      return parsed === '用户' || parsed === '我的房间'
    case 'ai-home.vendors':
      return Array.isArray(parsed) && parsed.length > 0 && parsed.every(vendorShellRow)
    case 'ai-home.chatDisplay':
      return plainObject(parsed) &&
        Object.entries(parsed).every(([field, fieldValue]) =>
          Object.hasOwn(DEFAULT_CHAT_DISPLAY_SHELL, field)
            ? fieldValue === DEFAULT_CHAT_DISPLAY_SHELL[field]
            : emptyishValue(fieldValue))
    default:
      return false
  }
}

// ── 已知键形状表 + 表外键推断（rescan 82c0 P1-1 表外键复核）──────
// read()/safeLocalSet/localBackend 各有一份形状表，表外键旧值形状
// 不对（存成标量/异类容器）曾被当合法、normalize 回空后首写抹掉。
// 这里收口一份：knownStoredShapeOk 返回 undefined = 表外未知，
// 调用方再按 incoming/fallback 类型推断（inferShapeValidator）。
const objectOfArrays = value => plainObject(value) && Object.values(value).every(row => Array.isArray(row))
const KNOWN_KEY_SHAPES = {
  'ai-home.assistants': Array.isArray,
  'ai-home.vendors': Array.isArray,
  'ai-home.subscriptions': Array.isArray,
  'ai-home.modelProfiles': Array.isArray,
  'ai-home.projects': Array.isArray,
  'ai-home.imageStickers': Array.isArray,
  'ai-home.local.toolLogs': Array.isArray,
  'ai-home.local.mcp': Array.isArray,
  'ai-home.local.inbox': Array.isArray,
  'ai-home.local.proactiveEvents': Array.isArray,
  'ai-home.local.hearingEvents': Array.isArray,
  'ai-home.local.widgets': Array.isArray,
  'ai-home.local.agentRuns': Array.isArray,
  'ai-home.local.policies': Array.isArray,
  'ai-home.local.memoryRecords': Array.isArray,
  'ai-home.conversations': objectOfArrays,
  'ai-home.messages': objectOfArrays,
  'ai-home.memoryEntries': objectOfArrays,
  'ai-home.activeConversationIds': value => plainObject(value) &&
    Object.values(value).every(row => typeof row === 'string'),
  'ai-home.worldEntries': value => Array.isArray(value) || objectOfArrays(value),
  'ai-home.workflows.v1': value => Array.isArray(value) || plainObject(value),
}
for (const key of [
  'ai-home.mcpConnections', 'ai-home.bindings', 'ai-home.apiKey',
  'ai-home.userSettings', 'ai-home.routeState', 'ai-home.chatPool',
  'ai-home.modelConfig', 'ai-home.themePrefs', 'ai-home.customAssets',
  'ai-home.characters', 'ai-home.memory', 'ai-home.prompt',
  'ai-home.worldbook', 'ai-home.local.proactive', 'ai-home.contextLimits',
  'ai-home.local.state', 'ai-home.local.keys', 'ai-home.local.mcpBindings',
  'ai-home.miniPhone.v1', 'ai-home.study.v1',
  'ai-home.candy.v1', 'ai-home.chatDisplay', 'ai-home.chatInjectionByAssistant',
  'qijian.notification.preferences.v1', 'ai-home.douyin.auth',
]) KNOWN_KEY_SHAPES[key] = plainObject
for (const key of ['ai-home.defaultModel', 'ai-home.timeZone', 'ai-home.roomName'])
  KNOWN_KEY_SHAPES[key] = value => typeof value === 'string'
export function knownStoredShapeOk(key, value) {
  if (value === null) return true // null 是多键的合法空值，不算损坏
  if (typeof key !== 'string') return undefined
  if (KNOWN_KEY_SHAPES[key]) return KNOWN_KEY_SHAPES[key](value)
  if (key.startsWith('ai-home.hearing.lastTrigger.')) return Number.isFinite(value)
  if (key.startsWith('ai-home.hearing.enabled.')) return typeof value === 'boolean'
  if (key.startsWith('ai-home.hearing.')) return plainObject(value)
  if (key.startsWith('ai-home.skills.')) return Array.isArray(value)
  if (key.startsWith('ai-home.phoneCalls.v1.')) return Array.isArray(value)
  if (key.startsWith('ai-home.companionCircle.chat.v1.')) return Array.isArray(value)
  if (key.startsWith('ai-home.phoneLayout.')) return Array.isArray(value) || plainObject(value)
  if (key === 'ai-home.identityCard') return plainObject(value) && (value.fields === undefined || plainObject(value.fields))
  if (key.startsWith('ai-home.memoryCore.')) return plainObject(value) && ['records','unresolved','threads','notes','tombstones'].every(k => value[k] === undefined || Array.isArray(value[k]))
  if (key.startsWith('ai-home.nightDream.')) return plainObject(value)
  return undefined
}
// 表外键按样本类型推断形状：incoming 是数组则旧值也该是数组，
// 旧值存成对象/标量即形状损坏保留原文，不当合法覆盖。
export function inferShapeValidator(sample) {
  const parsed = parseMaybeJson(sample)
  if (Array.isArray(parsed)) return Array.isArray
  if (plainObject(parsed)) return plainObject
  if (typeof parsed === 'number') return value => Number.isFinite(value)
  if (typeof parsed === 'string') return value => typeof value === 'string'
  if (typeof parsed === 'boolean') return value => typeof value === 'boolean'
  return undefined
}
export function storedShapeValidator(key, sample) {
  const isKnownKey = !!KNOWN_KEY_SHAPES[key] ||
    (typeof key === 'string' && (/^(ai-home\.hearing\.|ai-home\.skills\.|ai-home\.phoneCalls\.v1\.|ai-home\.companionCircle\.chat\.v1\.|ai-home\.phoneLayout\.|ai-home\.memoryCore\.|ai-home\.nightDream\.)/.test(key) || key === 'ai-home.identityCard'))
  if (isKnownKey) return value => knownStoredShapeOk(key, value) !== false
  return inferShapeValidator(sample)
}
// 返回 {blocked, corrupt, preserved, unpreservedOverwrite?}：
// blocked=true 时调用方必须拒绝本次写（且明示，不得假成功）。
export function guardCorruptOverwrite(storage, key, incomingValue, validate) {
  let raw
  try { raw = storage?.getItem(key) } catch { return { blocked: false, corrupt: false } }
  if (typeof raw !== 'string' || !raw || isCorruptBackupKey(key))
    return { blocked: false, corrupt: false }
  // 调用方没给校验器时按已知形状表/表外推断判形状损坏，不再只认
  // 解析失败（表外键存成异类容器曾被当合法直接覆盖）。
  const parsed = parseStoredJson(raw, validate || storedShapeValidator(key, incomingValue))
  if (parsed.status !== 'corrupt') return { blocked: false, corrupt: false }
  const detail = preserveCorruptRawDetailed(storage, key, raw)
  if (detail.preserved) return { blocked: false, corrupt: true, preserved: true }
  // 结构空壳与默认空壳（默认两人/补名空卡/默认主题/7.2）都是空读
  // 派生，保留失败时一律拒绝覆盖唯一原文（rescan 82c0 P1-1）。
  if (emptyishValue(incomingValue) || defaultShellValue(key, incomingValue))
    return { blocked: true, corrupt: true, preserved: false, prevPreserved: detail.prevPreserved }
  // 真实新内容不锁死：落盘放行，诊断明示原文未能保留。
  const diagnostic = '本机数据损坏（' + key + '）且原文无法保留到 ' + detail.backupKey +
    '（存储空间不足？），本次新内容已照常保存、损坏原文已被覆盖无法找回；请清理存储空间并从备份核对该项配置'
  const diagnosticWritten = noteCorruptDiagnostic(storage, diagnostic)
  return { blocked: false, corrupt: true, preserved: false, prevPreserved: detail.prevPreserved,
    unpreservedOverwrite: true, diagnostic, diagnosticWritten }
}
export function readStoredJsonGuarded(storage, key, fallback, validate) {
  let raw
  try { raw = storage?.getItem(key) } catch { return { value: fallback, corrupt: false, preserved: false } }
  const parsed = parseStoredJson(raw, validate || storedShapeValidator(key, fallback))
  if (parsed.status === 'corrupt') {
    const detail = preserveCorruptRawDetailed(storage, key, raw)
    return { value: fallback, corrupt: true, preserved: detail.preserved }
  }
  return { value: parsed.status === 'empty' ? fallback : parsed.value, corrupt: false, preserved: false }
}
