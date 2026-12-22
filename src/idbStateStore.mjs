// 本地模式大体积状态存储：/api/state 快照的冷热分离。
//
// 背景：localStorage 总配额约 5MB，旧实现把整份快照塞进
// ai-home.local.state 并硬编码 4.5MB 上限，聊天/记忆/世界书一涨就
// QuotaExceededError。现在：
//   - 热（轻量首屏配置：主题、助手、模型配置、开关偏好、时区等）仍同步
//     留在 localStorage 的 ai-home.local.state，启动可同步读、不闪屏；
//   - 冷（大体积字段：聊天、长期记忆条目、世界书、工作流相关快照字段、
//     项目/角色卡/提示词等）进原生 IndexedDB（qijian-idb-state/kv），
//     解除 4.5MB 限制。数据结构与旧快照 100% 同构：GET 合并返回、
//     备份导出仍是完整的 ai-home.local.state 字符串。
//   - 个别大体积镜像键（世界书/记忆条目/工作流/小手机桌面/群聊记录等）
//     平时仍写 localStorage（同步语义不变），超过阈值或配额不足时 spill
//     到 IndexedDB 并在内存缓存，启动预热后同步可读。
//
// 迁移与回滚（绝不丢数据）：
//   1. 启动检测到 localStorage 旧快照含大字段、且 IndexedDB 尚无对应
//      记录时，先把旧快照原文存入 IndexedDB 的 state.legacyBackup 保险
//      槽，再写大字段记录并读回校验，全部成功后才把 localStorage 换成
//      轻量子集并写迁移标记。
//   2. 任一步失败：localStorage 旧快照原样保留（只读兜底，GET 照常返回
//      完整数据），错误写入 ai-home.local.stateStorageError 供界面提示，
//      下次启动/读取自动重试迁移。绝不先删后写。
//   3. PUT 先写 IndexedDB 大字段、再写 localStorage 轻量子集；轻量写
//      失败时把 IndexedDB 回滚到上一份记录，两边保持同一代快照。
//   4. 浏览器无 IndexedDB 时不迁移、不删旧数据，回退旧 localStorage
//      路径（含 4.5MB 保护）；Node 测试环境无 indexedDB 时回退内存 Map
//      模拟，语义一致。

export const STATE_KEY = 'ai-home.local.state'
export const STATE_UPDATED_KEY = 'ai-home.local.stateUpdatedAt'
export const STATE_MARKER_KEY = 'ai-home.local.stateStorage.v1'
export const STATE_ERROR_KEY = 'ai-home.local.stateStorageError'
// 冷启动改动先落 localStorage 的重键清单（预热/IDB 读取失败时的兜底）：
// 预热恢复时按清单把本机新值与 IDB 真值合并，不被旧缓存遮蔽丢改动。
export const STATE_NEWER_KEY = 'ai-home.local.stateStorageNewer.v1'
// 冷写合并完成广播：界面据此重读合并后的真值（旧历史+冷启动新改动）。
export const HEAVY_LOCAL_MERGED_EVENT = 'qijian:heavy-local-merged'
export const LEGACY_STATE_MAX_CHARS = 4_500_000
// 镜像键 spill 阈值：单键超过它就进 IndexedDB，给 localStorage 留余量。
export const HEAVY_LOCAL_SPILL_CHARS = 256_000

// 快照里的大体积字段（冷数据）。其余字段（version/themePrefs/assistants/
// activeConversationIds/modelConfig/userSettings/mcpConnections/timeZone/
// modelProfiles/bindings/chatPool 及未知字段）是轻量热数据，留 localStorage。
export const HEAVY_STATE_FIELDS = [
  'conversations', 'messages', 'memory', 'memoryEntries', 'prompt',
  'characters', 'worldEntries', 'worldbook', 'projects',
]
const HEAVY_FIELD_SET = new Set(HEAVY_STATE_FIELDS)

// 大体积镜像键：平时同步写 localStorage，超阈值/配额不足 spill 到 IDB。
export const HEAVY_LOCAL_KEYS = new Set([
  'ai-home.memory', 'ai-home.memoryEntries', 'ai-home.prompt',
  'ai-home.characters', 'ai-home.worldEntries', 'ai-home.worldbook',
  'ai-home.projects', 'ai-home.workflows.v1', 'ai-home.miniPhone.v1',
])
// 强制 IndexedDB 的镜像键（不塞 localStorage）：小手机多空间状态。
// 写入/恢复都直接落 IDB，localStorage 只可能残留旧副本并被清理；
// 备份导出经 overlayIdbBackupLocal 叠回，格式不变。
export const FORCE_INDEXED_LOCAL_KEYS = new Set(['ai-home.miniPhone.v1'])
const HEAVY_LOCAL_PREFIXES = [
  'ai-home.phoneLayout.', // 小手机自定义桌面
  'ai-home.companionCircle.chat.v1.', // 群聊记录
]
export function isHeavyLocalKey(key) {
  return typeof key === 'string' &&
    (HEAVY_LOCAL_KEYS.has(key) || HEAVY_LOCAL_PREFIXES.some(prefix => key.startsWith(prefix)))
}

const DB_NAME = 'qijian-idb-state'
const STORE = 'kv'
const HEAVY_RECORD = 'state.heavy'
const LEGACY_BACKUP_RECORD = 'state.legacyBackup'
const localRecord = key => 'local:' + key

const object = x => !!x && typeof x === 'object' && !Array.isArray(x)

// ── 底层 kv：原生 IndexedDB；Node 无 indexedDB 时内存 Map 模拟 ──────────
const memoryKv = new Map()
let dbPromise = null
export function idbStateAvailable() {
  return typeof globalThis.indexedDB !== 'undefined' && !!globalThis.indexedDB
}
function memoryFallbackAllowed() {
  // 只在 Node/测试环境（无 document）用内存模拟；真实浏览器没有
  // IndexedDB 时绝不能把数据迁进内存再删 localStorage 旧副本。
  return !idbStateAvailable() && typeof document === 'undefined'
}
function openDb() {
  if (!dbPromise) {
    dbPromise = new Promise((resolve, reject) => {
      if (!idbStateAvailable()) { reject(new Error('IndexedDB 不可用')); return }
      const req = globalThis.indexedDB.open(DB_NAME, 1)
      req.onupgradeneeded = () => {
        if (!req.result.objectStoreNames.contains(STORE)) req.result.createObjectStore(STORE)
      }
      req.onsuccess = () => {
        const db = req.result
        db.onversionchange = () => { db.close(); dbPromise = null }
        resolve(db)
      }
      req.onerror = () => reject(req.error || new Error('状态数据库打开失败'))
      req.onblocked = () => reject(new Error('状态数据库被另一个窗口占用'))
    }).catch(error => { dbPromise = null; throw error })
  }
  return dbPromise
}
async function idbTx(mode, run) {
  if (memoryFallbackAllowed()) return run(null)
  const db = await openDb()
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, mode)
    const req = run(tx.objectStore(STORE))
    let result
    if (req) {
      req.onsuccess = () => { result = req.result }
      req.onerror = () => reject(req.error || new Error('状态数据库操作失败'))
    }
    tx.oncomplete = () => resolve(result)
    tx.onerror = () => reject(tx.error || new Error('状态数据库事务失败'))
    tx.onabort = () => reject(tx.error || new Error('状态数据库事务中止'))
  })
}
export async function idbGet(key) {
  if (memoryFallbackAllowed()) return memoryKv.has(key) ? structuredClone(memoryKv.get(key)) : undefined
  return idbTx('readonly', store => store.get(key))
}
export async function idbSet(key, value) {
  if (memoryFallbackAllowed()) { memoryKv.set(key, structuredClone(value)); return value }
  await idbTx('readwrite', store => store.put(value, key))
  return value
}
export async function idbDelete(key) {
  if (memoryFallbackAllowed()) { memoryKv.delete(key); return }
  await idbTx('readwrite', store => store.delete(key))
}
export async function idbKeys() {
  if (memoryFallbackAllowed()) return [...memoryKv.keys()]
  return (await idbTx('readonly', store => store.getAllKeys())) || []
}
// 容量估算：优先 navigator.storage.estimate()，拿不到时按本库记录体积估算。
export async function idbEstimate() {
  try {
    const estimate = await globalThis.navigator?.storage?.estimate?.()
    if (estimate && (estimate.usage !== undefined || estimate.quota !== undefined)) {
      return { usage: estimate.usage ?? null, quota: estimate.quota ?? null, source: 'navigator' }
    }
  } catch { /* 落到本库估算 */ }
  let usage = 0
  try {
    for (const key of await idbKeys()) {
      const value = await idbGet(key)
      usage += JSON.stringify(value ?? null).length
    }
  } catch { /* 估算失败不阻塞 */ }
  return { usage, quota: null, source: memoryFallbackAllowed() ? 'memory' : 'indexeddb' }
}

// ── 快照冷热拆分/合并 ────────────────────────────────────────────────────
export function splitLocalState(state) {
  const light = {}, heavy = {}
  if (!object(state)) return { light, heavy }
  for (const [key, value] of Object.entries(state)) {
    if (HEAVY_FIELD_SET.has(key)) heavy[key] = value
    else light[key] = value
  }
  return { light, heavy }
}
export function hasHeavyStateFields(state) {
  return object(state) && HEAVY_STATE_FIELDS.some(field => Object.hasOwn(state, field))
}
// 快照大字段与镜像键一一对应：镜像键在每次变更时立即写（快照保存还有
// 700ms 防抖），所以镜像存在时它不旧于快照大字段。启动 settingsOnly
// 响应据此省略已有镜像的大字段——App 初始 state 已同步读过镜像，再把
// 同一份大字段 JSON 往返一遍只会白占主线程（假大库 4x 节流实测：
// 2.1MB 大字段 stringify+parse+apply 重渲染约 0.5–1.2s）。镜像缺失的
// 字段照常返回，旧数据只在快照里时仍靠它水合，不丢。
export const HEAVY_FIELD_MIRROR_KEYS = {
  memory: 'ai-home.memory', memoryEntries: 'ai-home.memoryEntries',
  prompt: 'ai-home.prompt', characters: 'ai-home.characters',
  worldEntries: 'ai-home.worldEntries', worldbook: 'ai-home.worldbook',
  projects: 'ai-home.projects',
}

// ── 内存缓存：预热后同步可读（镜像键 + 合并快照） ────────────────────────
const heavyLocalCache = new Map() // key -> string（与 localStorage 同形）
let cachedState = null // 合并后的完整快照（或 null）
let cachedLightRaw = undefined // 缓存对应的 localStorage 原文，外部直写后失效
let cachedStorage = null
let warmupPromise = null
let warmupInflight = false
let lastWarmup = null // {ok, migrated, error}
// 镜像缓存是否已从 IndexedDB 完整加载（预热完成）。未完成前同步读
// 强制 indexed 键（如小手机房间）读到空值不代表真没数据——真数据
// 还在 IDB 里没进缓存。此时基于空值派生的写回会整包覆盖真房间
// （P0-3 冷启动打开小手机），故未预热只读不写（见 writeHeavyLocal
// 冷写闸与 PhoneDesktop 的 idbStateWarmed 门）。
let heavyCacheLoaded = false
let heavyCacheLoadedFor = null
export function idbStateWarmed(storage = defaultStorage()) {
  // 无 IndexedDB 的真实浏览器数据全在 localStorage，同步读即权威。
  if (!idbStateAvailable() && !memoryFallbackAllowed()) return true
  return heavyCacheLoaded && heavyCacheLoadedFor === storage
}
let opQueue = Promise.resolve()
function enqueue(task) {
  const run = opQueue.then(task, task)
  opQueue = run.catch(() => {})
  return run
}
function defaultStorage() {
  try { return typeof localStorage !== 'undefined' ? localStorage : null } catch { return null }
}
function parseState(raw) {
  if (!raw) return null
  try {
    const parsed = JSON.parse(raw)
    return object(parsed) ? parsed : null
  } catch { return null }
}
function noteError(storage, error) {
  try {
    if (error) storage?.setItem(STATE_ERROR_KEY, String(error?.message || error).slice(0, 300))
    else storage?.removeItem(STATE_ERROR_KEY)
  } catch { /* 提示写不进也不阻塞数据路径 */ }
}
export function stateStorageError(storage = defaultStorage()) {
  try { return storage?.getItem(STATE_ERROR_KEY) || '' } catch { return '' }
}
export function stateStorageMigrated(storage = defaultStorage()) {
  try { return storage?.getItem(STATE_MARKER_KEY) === 'indexed' } catch { return false }
}
// ── 冷写合并（R1）：预热未完成时同步读到的空值不代表真没数据 ──────────
// 群聊/工作流/记忆镜像等重键真值可能只在 IDB 里（spill 后 localStorage
// 无副本）。冷启动头几秒基于空读派生的写回（发一条群聊、建一个工作流、
// 镜像防抖 flush）若整包落盘：小值进 localStorage 后被预热缓存遮蔽、
// 新改动静默消失；大值直接整包覆盖 IDB 真历史。故冷写一律先查 IDB
// 真值再结构合并：数组按 id 并集（同 id 深合并、新条目追加在后）、
// 对象按key深合并、空值（''/[]/{}/null）不盖真值、文本冲突保留两边。
// 代价：冷窗口内的删除会被并集复活——删除可重做，整包丢失不可恢复，
// 且销毁/恢复等权威删除路径已改为先等预热（见 destroyPropagation /
// backupRestore），不走冷合并。小手机房间/桌面布局界面层已拦未预热
// 编辑，冷写只可能是空读派生的迁移写回，保持跳过语义不合并（空房间
// 默认积木并进真房间反而污染）。
const emptyish = value => value == null || value === '' ||
  (Array.isArray(value) && value.length === 0) ||
  (object(value) && Object.keys(value).length === 0)
// 标量身份/时间字段冲突时以新写为准，不做文本拼接（拼接会弄坏时间戳）。
const INCOMING_SCALAR_KEYS = new Set(['id', 'name', 'title', 'type', 'kind', 'role',
  'authorId', 'authorName', 'assistantId', 'enabled', 'done', 'hidden', 'status'])
export function mergeColdValues(existing, incoming, key = '') {
  if (JSON.stringify(existing) === JSON.stringify(incoming)) return existing
  if (emptyish(incoming)) return existing
  if (emptyish(existing)) return incoming
  if (Array.isArray(existing) && Array.isArray(incoming)) {
    const identity = item => object(item) && (typeof item.id === 'string' || typeof item.id === 'number')
      ? 'id:' + item.id : 'json:' + JSON.stringify(item)
    const out = [...existing]
    const indexByIdentity = new Map(out.map((item, index) => [identity(item), index]))
    for (const item of incoming) {
      const at = indexByIdentity.get(identity(item))
      if (at === undefined) { indexByIdentity.set(identity(item), out.length); out.push(item) }
      else out[at] = mergeColdValues(out[at], item)
    }
    return out
  }
  if (object(existing) && object(incoming)) {
    const out = { ...existing }
    for (const [field, value] of Object.entries(incoming)) {
      if (Object.hasOwn(existing, field)) out[field] = mergeColdValues(existing[field], value, field)
      else if (!emptyish(value)) out[field] = value // 空读派生的空字段不往真值里添
    }
    return out
  }
  if (typeof existing === 'string' && typeof incoming === 'string' &&
      !INCOMING_SCALAR_KEYS.has(key) && !/At$/.test(key)) {
    if (existing.includes(incoming)) return existing
    if (incoming.includes(existing)) return incoming
    return existing + '\n' + incoming
  }
  return incoming
}
// 合并两份重键原文；任一不是 JSON 且都非空时返回 null（无法安全合并，
// 调用方保留真值并明示，不拿新写整包覆盖、也不静默吞）。
export function mergeColdHeavyText(existingText, incomingText) {
  let existing, incoming
  try { existing = JSON.parse(existingText) } catch { existing = undefined }
  try { incoming = JSON.parse(incomingText) } catch { incoming = undefined }
  if (existing === undefined || incoming === undefined) {
    if (!incomingText || incomingText === '[]' || incomingText === '{}' || incomingText === 'null') return existingText
    if (!existingText || existingText === '[]' || existingText === '{}' || existingText === 'null') return incomingText
    return null
  }
  return JSON.stringify(mergeColdValues(existing, incoming))
}
function isSkipColdKey(key) {
  return FORCE_INDEXED_LOCAL_KEYS.has(key) ||
    (typeof key === 'string' && (key.startsWith('ai-home.phoneLayout.') ||
      key === 'ai-home.miniPhone.v1.corrupt-backup'))
}
function isColdProtectedKey(key) {
  return isHeavyLocalKey(key) || key === 'ai-home.miniPhone.v1.corrupt-backup'
}
function readNewerKeys(storage) {
  try {
    const rows = JSON.parse(storage?.getItem(STATE_NEWER_KEY) || '[]')
    return Array.isArray(rows) ? rows.filter(row => typeof row === 'string') : []
  } catch { return [] }
}
function writeNewerKeys(storage, keys) {
  try {
    if (keys.length) storage?.setItem(STATE_NEWER_KEY, JSON.stringify([...new Set(keys)]))
    else storage?.removeItem(STATE_NEWER_KEY)
  } catch { /* 标记写不进时本机新值仍在 localStorage，靠 noteError 明示 */ }
}
function markLocalNewer(storage, key) { writeNewerKeys(storage, [...readNewerKeys(storage), key]) }
function clearLocalNewer(storage, key) {
  const keys = readNewerKeys(storage)
  if (keys.includes(key)) writeNewerKeys(storage, keys.filter(row => row !== key))
}
function announceHeavyMerged(key) {
  try {
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent(HEAVY_LOCAL_MERGED_EVENT, { detail: { key } }))
    }
  } catch { /* 广播失败不影响已落盘的合并结果 */ }
}
// 预热失败后不永久静默只读：后续重键读写顺带节流重试预热，恢复后
// loadHeavyLocalCache 会把本机兜底新值与 IDB 真值合并。
let lastWarmupRetryAt = 0
function kickWarmupRetry(storage) {
  if (!storage || storage !== defaultStorage() || cachedStorage !== storage) return
  if (!lastWarmup || lastWarmup.ok || warmupInflight) return
  const now = Date.now()
  if (now - lastWarmupRetryAt < 5000) return
  lastWarmupRetryAt = now
  void warmupIdbState(storage).catch(() => {})
}

// 同步读合并快照（预热/PUT/GET 后可用）；未预热时回退 localStorage 原文
// （迁移前是完整旧快照，迁移后是轻量子集——调用方只取轻字段时无碍）。
export function readLocalStateSync(storage = defaultStorage()) {
  const raw = storage?.getItem(STATE_KEY) ?? null
  if (cachedState && cachedStorage === storage) {
    if (raw === cachedLightRaw) return cachedState
    // 外部路径直写了轻量子集（如固定记忆恢复改 assistants）：以新轻量
    // 为准合并已缓存的大字段；若直写的是含大字段的整包，以整包为准
    // （下一次 warmup 会把它迁入 IndexedDB）。
    const parsed = parseState(raw)
    if (!parsed) return cachedState
    if (hasHeavyStateFields(parsed)) { cachedState = parsed; cachedLightRaw = raw; return cachedState }
    cachedState = { ...parsed, ...splitLocalState(cachedState).heavy }
    cachedLightRaw = raw
    return cachedState
  }
  return parseState(raw)
}

async function loadHeavyLocalCache(storage) {
  const keys = await idbKeys()
  const idbValues = new Map()
  for (const key of keys) {
    if (typeof key !== 'string' || !key.startsWith('local:')) continue
    const value = await idbGet(key)
    if (typeof value === 'string') idbValues.set(key.slice(6), value)
  }
  // 预热/IDB 失败期间冷改动先落了 localStorage 并打了 newer 标记：
  // 恢复预热时与 IDB 真值合并后落回 IDB，绝不让旧缓存遮蔽新改动。
  // 合并不了（非 JSON 冲突）保留标记与本机值、明示，下次预热再试。
  const stillNewer = []
  for (const key of readNewerKeys(storage)) {
    const localValue = storage?.getItem(key) ?? null
    if (typeof localValue !== 'string') continue // 本机值已不在，标记作废
    const idbValue = idbValues.get(key)
    if (idbValue === undefined || idbValue === localValue) {
      // IDB 无副本：本机值即唯一真值，同步读可见，标记可清。
      if (idbValue === localValue) { heavyLocalCache.set(key, localValue); storage?.removeItem(key) }
      continue
    }
    if (isSkipColdKey(key)) continue // 跳过类不该有兜底新值；真值在 IDB，本机副本不遮蔽
    const merged = mergeColdHeavyText(idbValue, localValue)
    if (merged === null) {
      stillNewer.push(key)
      heavyLocalCache.set(key, localValue)
      noteError(storage, new Error('冷启动期间的本机改动与已存数据无法自动合并，已保留两边原文待处理：' + key))
      continue
    }
    await idbSet(localRecord(key), merged)
    idbValues.set(key, merged)
    heavyLocalCache.set(key, merged)
    try { storage?.removeItem(key) } catch { /* 缓存/IDB 已为准 */ }
    announceHeavyMerged(key)
  }
  writeNewerKeys(storage, stillNewer)
  for (const [key, value] of idbValues) {
    // 内存缓存比 IDB 读到的旧值新（刚写入未落盘/冷写乐观缓存），
    // 预热不得覆盖回退；冷写任务随后会与 IDB 真值合并并更新缓存。
    if (!heavyLocalCache.has(key)) heavyLocalCache.set(key, value)
  }
}

async function migrateOrLoad(storage) {
  const raw = storage?.getItem(STATE_KEY) ?? null
  const stored = parseState(raw)
  if (idbStateAvailable() || memoryFallbackAllowed()) {
    // 镜像缓存加载失败 = spill 键（群聊/世界书/记忆镜像…）可能只在 IDB
    // 里读不到。绝不吞掉装没事：向上抛，warmup 标 backupSafe:false，
    // 备份导出据此拒绝出包，不生成看似完整实则缺项的文件。
    try { await loadHeavyLocalCache(storage) }
    catch (error) { throw new Error('大体积数据预热失败：' + String(error?.message || error), { cause: error }) }
    heavyCacheLoaded = true; heavyCacheLoadedFor = storage
  }
  if (!idbStateAvailable() && !memoryFallbackAllowed()) {
    heavyCacheLoaded = true; heavyCacheLoadedFor = storage
    // 浏览器无 IndexedDB：不迁移、旧数据原样保留，错误可见。
    if (hasHeavyStateFields(stored)) {
      const error = new Error('此设备 IndexedDB 不可用，大体积数据仍保存在原位置，未迁移')
      noteError(storage, error)
      cachedState = stored; cachedStorage = storage; cachedLightRaw = raw
      return { ok: false, migrated: false, backupSafe: true, error: error.message }
    }
    cachedState = stored; cachedStorage = storage; cachedLightRaw = raw
    return { ok: true, migrated: false, backupSafe: true }
  }
  const heavyRecord = await idbGet(HEAVY_RECORD)
  const storedHeavy = object(heavyRecord?.fields) ? heavyRecord.fields : null
  if (hasHeavyStateFields(stored)) {
    // 旧快照（或外部整包写入）含大字段：先备份保险、写 IDB、读回校验，
    // 全成功后才把 localStorage 换成轻量子集。失败时旧快照原样保留。
    const { light, heavy } = splitLocalState(stored)
    // 外部整包写入时它没带的大字段仍以 IDB 现有记录为准，不丢。
    const fields = { ...(storedHeavy || {}), ...heavy }
    try {
      await idbSet(LEGACY_BACKUP_RECORD, { raw, at: new Date().toISOString() })
      await idbSet(HEAVY_RECORD, { fields, updatedAt: storage?.getItem(STATE_UPDATED_KEY) || null })
      const readBack = await idbGet(HEAVY_RECORD)
      if (JSON.stringify(readBack?.fields ?? null) !== JSON.stringify(fields)) {
        throw new Error('IndexedDB 写入校验不一致')
      }
      const lightRaw = JSON.stringify(light)
      storage.setItem(STATE_KEY, lightRaw)
      try { storage.setItem(STATE_MARKER_KEY, 'indexed') } catch { /* 标记写不进下次幂等重迁 */ }
      noteError(storage, null)
      cachedState = { ...light, ...fields }; cachedStorage = storage; cachedLightRaw = lightRaw
      return { ok: true, migrated: true, backupSafe: true }
    } catch (error) {
      // 回滚路径：localStorage 旧快照未动（或仅标记未写），GET 继续返回
      // 完整旧数据；下次启动/读取自动重试。IDB 里可能已有副本，不冲突。
      noteError(storage, error)
      // 备份仍安全：镜像缓存已加载，LS 旧快照完整，IDB 里独有的大字段
      // 并进缓存供导出叠回，不缺项。
      cachedState = { ...(storedHeavy || {}), ...stored }; cachedStorage = storage; cachedLightRaw = raw
      return { ok: false, migrated: false, backupSafe: true, error: String(error?.message || error) }
    }
  }
  cachedState = stored || storedHeavy ? { ...(stored || {}), ...(storedHeavy || {}) } : null
  cachedStorage = storage; cachedLightRaw = raw
  if (storedHeavy) {
    try { storage?.setItem(STATE_MARKER_KEY, 'indexed') } catch { /* 忽略 */ }
    noteError(storage, null)
  }
  return { ok: true, migrated: false, backupSafe: true }
}

// 启动预热 + 老数据自动迁移。永不抛错：失败返回 {ok:false,error}，
// 调用方据此提示用户且可重试（下次调用会重新尝试迁移）。
export function warmupIdbState(storage = defaultStorage()) {
  const rawNow = storage?.getItem(STATE_KEY) ?? null
  if (warmupPromise && cachedStorage === storage && (warmupInflight || (lastWarmup?.ok && rawNow === cachedLightRaw))) return warmupPromise
  if (cachedStorage !== storage) { cachedState = null; lastWarmup = null; heavyCacheLoaded = false; heavyCacheLoadedFor = null }
  cachedStorage = storage
  warmupInflight = true
  warmupPromise = enqueue(async () => {
    try {
      lastWarmup = await migrateOrLoad(storage)
    } catch (error) {
      noteError(storage, error)
      lastWarmup = { ok: false, migrated: false, backupSafe: false, error: String(error?.message || error) }
      if (!cachedState) cachedState = parseState(storage?.getItem(STATE_KEY))
    }
    return lastWarmup
  }).finally(() => { warmupInflight = false })
  return warmupPromise
}
export function idbWarmupStatus() { return lastWarmup }

// GET /api/state：返回合并后的完整快照（与旧结构同构），无快照返回 null。
export async function readLocalState(storage = defaultStorage()) {
  const status = await warmupIdbState(storage)
  // 迁移失败时 cachedState 是 localStorage 旧完整快照（只读兜底）。
  return { state: cachedState, error: status.ok ? '' : (status.error || stateStorageError(storage)) }
}

// PUT /api/state：大字段进 IndexedDB、轻字段进 localStorage。
// 浏览器无 IndexedDB 时回退旧路径（含 4.5MB 保护），不假装已解除限制。
// options.heavyUnchanged：调用方确认大字段与上次保存完全一致（App 按
// 字段引用判定）时，只写轻字段，跳过大字段的整包读回（回滚副本）+
// 整包重写——假大库 4x 节流实测 2.1MB 大字段 get≈200ms、put≈300ms，
// 而多数保存只改了轻设置。缓存里没有大字段时自动退回完整写。
let pendingStateWrite = null
export async function writeLocalState(state, storage = defaultStorage(), options = {}) {
  // 225：连点保存背靠背排队全量链——队列里未开始的只留最新一份，
  // 旧等待者随最新一份落盘一起完成（最新状态即权威）。
  if (pendingStateWrite) {
    pendingStateWrite.state = state; pendingStateWrite.storage = storage; pendingStateWrite.options = options
    pendingStateWrite.coldAtCall = pendingStateWrite.coldAtCall || !idbStateWarmed(storage)
    return new Promise((resolve, reject) => pendingStateWrite.waiters.push({ resolve, reject }))
  }
  const job = pendingStateWrite = { state, storage, options, waiters: [], coldAtCall: !idbStateWarmed(storage) }
  const run = enqueue(async () => {
    pendingStateWrite = null
    const { state, storage, options } = job
    if (!storage) throw new Error('本地存储不可用（隐私模式？）')
    const updatedAt = new Date().toISOString()
    if (!idbStateAvailable() && !memoryFallbackAllowed()) {
      const payload = JSON.stringify(state)
      if (payload.length > LEGACY_STATE_MAX_CHARS) {
        const error = new Error('本地数据超过 4.5 MB 存储限制（此设备 IndexedDB 不可用）')
        error.code = 'STATE_TOO_LARGE'
        throw error
      }
      storage.setItem(STATE_KEY, payload)
      storage.setItem(STATE_UPDATED_KEY, updatedAt)
      cachedState = state; cachedStorage = storage; cachedLightRaw = payload
      return { updatedAt, storage: 'local' }
    }
    const { light, heavy } = splitLocalState(state)
    const cachedHeavy = cachedState && cachedStorage === storage ? splitLocalState(cachedState).heavy : null
    const skipHeavy = !!options.heavyUnchanged && !hasHeavyStateFields(state) && cachedHeavy && Object.keys(cachedHeavy).length > 0
    // R1：预热未完成时的整包保存可能基于空读派生（大字段为空/缺失），
    // 与 IDB 现有大字段结构合并再落盘，不整包盖掉真聊天/记忆/世界书；
    // 现有记录读失败时宁可保存失败明示，也不拿未知状态覆盖。
    // 调用时未预热即算冷保存：任务排队期间预热完成，不代表这份
    // state 是基于真值派生的。
    const coldState = job.coldAtCall || !idbStateWarmed(storage)
    let previous, previousReadFailed = false
    if (!skipHeavy) {
      try { previous = await idbGet(HEAVY_RECORD) }
      catch (error) {
        if (coldState) {
          noteError(storage, error)
          throw new Error('大体积数据尚未加载完成且读取失败，本次保存已暂停以免覆盖已有数据：' +
            String(error?.message || error), { cause: error })
        }
        previous = undefined; previousReadFailed = true
      }
    }
    let heavyFields = heavy
    if (coldState && !skipHeavy && object(previous?.fields)) {
      heavyFields = { ...previous.fields }
      for (const field of HEAVY_STATE_FIELDS) {
        if (Object.hasOwn(state, field)) {
          heavyFields[field] = mergeColdValues(previous.fields[field], state[field])
        }
      }
    }
    if (!skipHeavy) await idbSet(HEAVY_RECORD, { fields: heavyFields, updatedAt })
    const lightRaw = JSON.stringify(light)
    try {
      storage.setItem(STATE_KEY, lightRaw)
      storage.setItem(STATE_UPDATED_KEY, updatedAt)
      try { storage.setItem(STATE_MARKER_KEY, 'indexed') } catch { /* 忽略 */ }
    } catch (error) {
      // 轻量写失败：IndexedDB 回滚到上一代，两边保持同一份快照。
      if (!skipHeavy && !previousReadFailed) try {
        if (previous === undefined) await idbDelete(HEAVY_RECORD)
        else await idbSet(HEAVY_RECORD, previous)
      } catch { /* 回滚失败时旧轻量+新大字段，下次 PUT 覆盖修正 */ }
      throw error
    }
    noteError(storage, null)
    cachedState = skipHeavy ? { ...light, ...cachedHeavy }
      : coldState ? { ...light, ...heavyFields } : state
    cachedStorage = storage; cachedLightRaw = lightRaw
    // 冷保存不冒充预热完成：镜像键还没进缓存，标 ok 会让后续
    // warmupIdbState 直接复用旧结果、镜像永远加载不进来。
    if (!coldState) lastWarmup = { ok: true, migrated: true, backupSafe: true }
    return { updatedAt, storage: 'indexed' }
  })
  run.then(value => job.waiters.forEach(w => w.resolve(value)), error => job.waiters.forEach(w => w.reject(error)))
  return run
}

// 外部路径（固定记忆恢复/大聊天提升）删除快照里的聊天字段时，同步清掉
// IndexedDB 大字段里的旧副本，防止 GET 合并时旧聊天复活。
export function purgeStateHeavyFields(fields) {
  return enqueue(async () => {
    if (!idbStateAvailable() && !memoryFallbackAllowed()) return
    const record = await idbGet(HEAVY_RECORD).catch(() => undefined)
    if (!object(record?.fields)) return
    const next = { ...record.fields }
    let changed = false
    for (const field of fields) if (Object.hasOwn(next, field)) { delete next[field]; changed = true }
    if (!changed) return
    await idbSet(HEAVY_RECORD, { ...record, fields: next })
    if (cachedState) {
      cachedState = { ...cachedState }
      for (const field of fields) delete cachedState[field]
    }
  }).catch(() => {})
}

// ── 大体积镜像键：同步读缓存、溢出写 IDB ─────────────────────────────────
export function readHeavyLocal(key, storage = defaultStorage()) {
  kickWarmupRetry(storage)
  if (heavyLocalCache.has(key)) return heavyLocalCache.get(key)
  try { return storage?.getItem(key) ?? null } catch { return null }
}
export function heavyLocalCached(key) { return heavyLocalCache.has(key) }
// 写镜像键：小值同步写 localStorage（旧语义）；大值或配额不足时写
// IndexedDB + 内存缓存，并清掉 localStorage 里的旧副本释放配额。
// 返回 Promise（落盘完成），同步调用方可以不 await，缓存已即时更新。
const pendingHeavyWrites = new Map()
export function writeHeavyLocal(key, value, storage = defaultStorage()) {
  const text = String(value)
  kickWarmupRetry(storage)
  // 无 IndexedDB 的真实浏览器不假装落盘：强制键也回退 localStorage 保数据。
  const forceIndexed = FORCE_INDEXED_LOCAL_KEYS.has(key) && (idbStateAvailable() || memoryFallbackAllowed())
  // R1 冷写闸（扩到全部重键）：预热未完成时同步读到的空值可能只是
  // 真值还没进缓存。冷写不走小值 localStorage 路径（会被预热缓存
  // 遮蔽丢改动）、不整包覆盖 IDB（丢真历史）：排队执行时直查 IDB
  // 真值——小手机/桌面跳过覆盖，其余重键结构合并（旧历史+新改动
  // 都保），IDB 里真没有则照常落盘（首次创建不误拦）。
  const coldProtected = isColdProtectedKey(key) && !idbStateWarmed(storage)
  const skipCold = coldProtected && isSkipColdKey(key)
  // 冷写任务还没执行、预热刚完成时紧接着的热写：待写文本可能仍是
  // 基于空读/乐观缓存派生的（没带旧历史），取消合并任务+删 IDB 会
  // 把真历史删掉。折进原冷任务、保留冷标记，合并照常发生；冷窗口
  // 内的删除因此可能被并集复活（可重删），好过整包丢失。
  const pendingCold = pendingHeavyWrites.get(key)
  if (!coldProtected && pendingCold?.cold && !pendingCold.skipCold && !pendingCold.cancelled) {
    pendingCold.text = text; pendingCold.storage = storage
    heavyLocalCache.set(key, text)
    return new Promise((resolve, reject) => pendingCold.waiters.push({ resolve, reject }))
  }
  if (!coldProtected && !forceIndexed && text.length <= HEAVY_LOCAL_SPILL_CHARS) {
    try {
      storage?.setItem(key, text)
      // 取消同键未开始的大值写，防旧大值后跑覆盖新小值。
      const pendingJob = pendingHeavyWrites.get(key)
      if (pendingJob) { pendingJob.cancelled = true; pendingHeavyWrites.delete(key) }
      if (heavyLocalCache.delete(key) || pendingJob) void enqueue(() => idbDelete(localRecord(key))).catch(() => {})
      clearLocalNewer(storage, key)
      return Promise.resolve('local')
    } catch { /* 配额不足 → spill */ }
  }
  // 跳过类冷写不预先毒化缓存（真值还在 IDB 里，缓存先占位会让预热
  // 跳过它）；合并类冷写乐观缓存新值，同步读立刻看得到本次改动，
  // 任务执行时与 IDB 真值合并后更新缓存并广播重读。
  if (!skipCold) heavyLocalCache.set(key, text)
  // 225：同键连写只落最新一份，未开始的旧写直接被新值顶掉。冷标记
  // 只增不减：任务未执行前任何一份基于空读派生，合并就必须发生，
  // 预热刚完成时的热写也不能把合并取消掉（见上）。
  const pending = pendingHeavyWrites.get(key)
  if (pending) {
    pending.text = text; pending.storage = storage
    pending.cold = pending.cold || coldProtected
    pending.skipCold = pending.cold && isSkipColdKey(key)
    return new Promise((resolve, reject) => pending.waiters.push({ resolve, reject }))
  }
  const job = { text, storage, waiters: [], cold: coldProtected, skipCold }
  pendingHeavyWrites.set(key, job)
  const run = enqueue(async () => {
    if (pendingHeavyWrites.get(key) === job) pendingHeavyWrites.delete(key)
    if (job.cancelled) return 'local'
    let finalText = job.text
    if (job.cold) {
      let existing
      try {
        // 队列串行保证排在前面的预热已完成；预热没排过队/失败时直查 IDB。
        existing = await idbGet(localRecord(key))
      } catch (error) {
        // 预热/IDB 读取失败不永久静默只读：合并类改动先落 localStorage
        // 并打 newer 标记，预热恢复时自动与真值合并；跳过类不把空读
        // 派生值写到任何地方。两种都写 stateStorageError 明示。
        noteError(job.storage, new Error('大体积数据暂时无法读取（' +
          String(error?.message || error) + '），' + (job.skipCold
            ? '小手机暂时只读以免覆盖已有内容，恢复后自动重试'
            : '本次改动先保存在本机，恢复后会自动与已有数据合并')))
        if (job.skipCold) return 'skipped-unwarmed'
        try {
          job.storage?.setItem(key, job.text)
          markLocalNewer(job.storage, key)
          heavyLocalCache.set(key, job.text)
          return 'local-fallback'
        } catch { throw error }
      }
      if (typeof existing === 'string' && existing !== job.text) {
        if (job.skipCold) {
          heavyLocalCache.set(key, existing)
          return 'skipped-unwarmed'
        }
        const merged = mergeColdHeavyText(existing, job.text)
        if (merged === null) {
          heavyLocalCache.set(key, existing)
          noteError(job.storage, new Error('冷启动期间的改动与已存数据无法自动合并，已保留已有数据、本次改动未落盘：' + key))
          return 'skipped-unwarmed'
        }
        finalText = merged
      } else if (typeof existing !== 'string' && !forceIndexed && !job.skipCold &&
          job.text.length <= HEAVY_LOCAL_SPILL_CHARS && job.storage) {
        // IDB 无副本：同步读看到的 localStorage 值（或真空）就是权威
        // 前任，本次写是正常后继/首次创建，保持小值 local 语义，
        // 不因冷窗口被迫 spill。local 写失败（配额）再落 IDB。
        try {
          job.storage.setItem(key, job.text)
          heavyLocalCache.delete(key)
          clearLocalNewer(job.storage, key)
          return 'local'
        } catch { /* 配额不足 → IDB */ }
      }
    }
    await idbSet(localRecord(key), finalText)
    heavyLocalCache.set(key, finalText)
    try { job.storage?.removeItem(key) } catch { /* 旧副本清不掉也以缓存/IDB 为准 */ }
    clearLocalNewer(job.storage, key)
    if (finalText !== job.text) announceHeavyMerged(key)
    return 'indexed'
  })
  run.then(value => job.waiters.forEach(w => w.resolve(value)), error => job.waiters.forEach(w => w.reject(error)))
  return run
}
export async function removeHeavyLocal(key, storage = defaultStorage()) {
  const pendingJob = pendingHeavyWrites.get(key)
  if (pendingJob) { pendingJob.cancelled = true; pendingHeavyWrites.delete(key) }
  heavyLocalCache.delete(key)
  try { storage?.removeItem(key) } catch { /* 忽略 */ }
  clearLocalNewer(storage, key)
  // 删除是权威动作（恢复 replace/回滚）：先等预热把真值装进缓存，
  // 免得删完 IDB 又被在途预热/冷写合并把旧值带回来。预热失败也照删
  // （调用方意图明确），失败已由 stateStorageError 明示。
  if (storage && storage === defaultStorage() && !idbStateWarmed(storage)) {
    await warmupIdbState(storage).catch(() => {})
    heavyLocalCache.delete(key)
    try { storage?.removeItem(key) } catch { /* 忽略 */ }
  }
  return enqueue(() => idbDelete(localRecord(key))).catch(() => {})
}
// 启动 settingsOnly 用：省略已有镜像键的大字段（见 HEAVY_FIELD_MIRROR_KEYS）。
export function stripMirroredHeavyFields(state, storage = defaultStorage()) {
  if (!object(state)) return state
  const out = { ...state }
  for (const [field, key] of Object.entries(HEAVY_FIELD_MIRROR_KEYS)) {
    if (!Object.hasOwn(out, field)) continue
    let mirrored = heavyLocalCache.has(key)
    if (!mirrored) { try { mirrored = storage?.getItem(key) != null } catch { mirrored = false } }
    if (mirrored) delete out[field]
  }
  return out
}
// 备份导出：把 IDB 里的镜像键与完整快照叠回 local 收集结果，
// 保证导出文件与旧格式 100% 同构（完整 ai-home.local.state 字符串）。
export function heavyLocalEntries() { return [...heavyLocalCache.entries()] }
export async function overlayIdbBackupLocal(local, storage = defaultStorage()) {
  if (!object(local) || storage !== defaultStorage()) return local
  const status = await warmupIdbState(storage)
  if (status && status.backupSafe === false) {
    throw new Error('大体积数据预热失败（' + (status.error || '原因不明')
      + '），已拒绝生成可能缺项的备份；请重启应用后重试，旧备份未动')
  }
  for (const [key, value] of heavyLocalCache) local[key] = value
  if (cachedState && (stateStorageMigrated(storage) || hasHeavyStateFields(cachedState))) {
    local[STATE_KEY] = JSON.stringify(cachedState)
  }
  return local
}
// 备份恢复：把恢复值里的大体积部分（完整快照 + 大镜像键）先落 IndexedDB，
// 返回给同步 persist 的轻量剩余 + 回滚函数。失败时原数据未动。
export async function applyIdbRestore(storage, values) {
  if (storage !== defaultStorage()) return { values, rollback: null }
  const rest = { ...values }
  const heavyKeys = Object.keys(rest).filter(isHeavyLocalKey)
  const hasState = typeof rest[STATE_KEY] === 'string'
  if (!hasState && !heavyKeys.length) return { values, rollback: null }
  if (!idbStateAvailable() && !memoryFallbackAllowed()) return { values, rollback: null }
  return enqueue(async () => {
    const previousHeavy = await idbGet(HEAVY_RECORD).catch(() => undefined)
    const previousLocal = new Map()
    for (const key of heavyKeys) previousLocal.set(key, await idbGet(localRecord(key)).catch(() => undefined))
    const previousCache = new Map(heavyLocalCache)
    const previousState = cachedState
    try {
      if (hasState) {
        const parsed = parseState(rest[STATE_KEY])
        if (parsed && hasHeavyStateFields(parsed)) {
          const { light, heavy } = splitLocalState(parsed)
          await idbSet(HEAVY_RECORD, { fields: heavy, updatedAt: rest[STATE_UPDATED_KEY] || null })
          rest[STATE_KEY] = JSON.stringify(light)
          cachedState = parsed; cachedStorage = storage
        } else if (parsed) {
          // 恢复的快照没有大字段：清掉 IDB 旧大字段，避免旧数据复活。
          await idbDelete(HEAVY_RECORD)
          cachedState = parsed; cachedStorage = storage
        }
      }
      for (const key of heavyKeys) {
        const value = rest[key]
        if (typeof value !== 'string') continue
        if (FORCE_INDEXED_LOCAL_KEYS.has(key) || value.length > HEAVY_LOCAL_SPILL_CHARS) {
          await idbSet(localRecord(key), value)
          heavyLocalCache.set(key, value)
          delete rest[key] // 同步 persist 不再写它；旧 local 副本由调用方清理
        } else {
          await idbDelete(localRecord(key)).catch(() => {})
          heavyLocalCache.delete(key)
        }
      }
    } catch (error) {
      // 回滚 IDB 到恢复前状态，localStorage 尚未被 persist 触碰。
      try {
        if (previousHeavy === undefined) await idbDelete(HEAVY_RECORD)
        else await idbSet(HEAVY_RECORD, previousHeavy)
        for (const [key, value] of previousLocal) {
          if (value === undefined) await idbDelete(localRecord(key))
          else await idbSet(localRecord(key), value)
        }
      } catch { /* 尽力回滚 */ }
      heavyLocalCache.clear()
      for (const [key, value] of previousCache) heavyLocalCache.set(key, value)
      cachedState = previousState
      throw error
    }
    const rollback = async () => {
      await enqueue(async () => {
        if (previousHeavy === undefined) await idbDelete(HEAVY_RECORD)
        else await idbSet(HEAVY_RECORD, previousHeavy)
        for (const [key, value] of previousLocal) {
          if (value === undefined) await idbDelete(localRecord(key))
          else await idbSet(localRecord(key), value)
        }
        heavyLocalCache.clear()
        for (const [key, value] of previousCache) heavyLocalCache.set(key, value)
        cachedState = previousState
      })
    }
    return { values: rest, rollback, spilledKeys: heavyKeys.filter(key => !(key in rest)) }
  })
}
// 测试辅助：清内存模拟与缓存（真实 IndexedDB 数据不动）。
export function __resetIdbStateForTests() {
  memoryKv.clear()
  heavyLocalCache.clear()
  pendingHeavyWrites.clear()
  cachedState = null
  cachedLightRaw = undefined
  cachedStorage = null
  warmupPromise = null
  warmupInflight = false
  lastWarmup = null
  heavyCacheLoaded = false
  heavyCacheLoadedFor = null
  lastWarmupRetryAt = 0
  dbPromise = null
}
