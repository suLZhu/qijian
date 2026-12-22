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

async function loadHeavyLocalCache() {
  const keys = await idbKeys()
  for (const key of keys) {
    if (typeof key !== 'string' || !key.startsWith('local:')) continue
    const value = await idbGet(key)
    // 内存缓存比 IDB 读到的旧值新（刚写入未落盘），预热不得覆盖回退。
    if (typeof value === 'string' && !heavyLocalCache.has(key.slice(6))) heavyLocalCache.set(key.slice(6), value)
  }
}

async function migrateOrLoad(storage) {
  const raw = storage?.getItem(STATE_KEY) ?? null
  const stored = parseState(raw)
  if (idbStateAvailable() || memoryFallbackAllowed()) {
    // 镜像缓存加载失败 = spill 键（群聊/世界书/记忆镜像…）可能只在 IDB
    // 里读不到。绝不吞掉装没事：向上抛，warmup 标 backupSafe:false，
    // 备份导出据此拒绝出包，不生成看似完整实则缺项的文件。
    try { await loadHeavyLocalCache() }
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
    return new Promise((resolve, reject) => pendingStateWrite.waiters.push({ resolve, reject }))
  }
  const job = pendingStateWrite = { state, storage, options, waiters: [] }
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
    const previous = skipHeavy ? undefined : await idbGet(HEAVY_RECORD).catch(() => undefined)
    if (!skipHeavy) await idbSet(HEAVY_RECORD, { fields: heavy, updatedAt })
    const lightRaw = JSON.stringify(light)
    try {
      storage.setItem(STATE_KEY, lightRaw)
      storage.setItem(STATE_UPDATED_KEY, updatedAt)
      try { storage.setItem(STATE_MARKER_KEY, 'indexed') } catch { /* 忽略 */ }
    } catch (error) {
      // 轻量写失败：IndexedDB 回滚到上一代，两边保持同一份快照。
      if (!skipHeavy) try {
        if (previous === undefined) await idbDelete(HEAVY_RECORD)
        else await idbSet(HEAVY_RECORD, previous)
      } catch { /* 回滚失败时旧轻量+新大字段，下次 PUT 覆盖修正 */ }
      throw error
    }
    noteError(storage, null)
    cachedState = skipHeavy ? { ...light, ...cachedHeavy } : state; cachedStorage = storage; cachedLightRaw = lightRaw
    lastWarmup = { ok: true, migrated: true, backupSafe: true }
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
  if (heavyLocalCache.has(key)) return heavyLocalCache.get(key)
  try { return storage?.getItem(key) ?? null } catch { return null }
}
export function heavyLocalCached(key) { return heavyLocalCache.has(key) }
// 写镜像键：小值同步写 localStorage（旧语义）；大值或配额不足时写
// IndexedDB + 内存缓存，并清掉 localStorage 里的旧副本释放配额。
// 返回 Promise（落盘完成），同步调用方可以不 await，缓存已即时更新。
const pendingHeavyWrites = new Map()
// 冷写闸保护键：强制 indexed 的小手机房间 + 小手机自定义桌面布局。
// 两者真数据可能只在 IndexedDB 里，预热前同步读为空；基于空值派生
// 的写回（空房间迁移、默认布局改动）绝不能覆盖未读到的真数据。
function isColdProtectedKey(key) {
  return FORCE_INDEXED_LOCAL_KEYS.has(key) ||
    (typeof key === 'string' && key.startsWith('ai-home.phoneLayout.'))
}
export function writeHeavyLocal(key, value, storage = defaultStorage()) {
  const text = String(value)
  // 无 IndexedDB 的真实浏览器不假装落盘：强制键也回退 localStorage 保数据。
  const forceIndexed = FORCE_INDEXED_LOCAL_KEYS.has(key) && (idbStateAvailable() || memoryFallbackAllowed())
  // P0-3 冷写闸：预热未完成时保护键只读不写——不毒化内存缓存（否则
  // loadHeavyLocalCache 会跳过真值）、不走小值 localStorage+删 IDB 路径。
  // 写任务排队执行时先查 IDB 现值：已有真数据且与待写不同 → 跳过覆盖
  // 并把真值装进缓存供后续同步读；IDB 里真没有 → 照常落盘（首次创建）。
  const coldProtected = isColdProtectedKey(key) && !idbStateWarmed(storage)
  if (!coldProtected && !forceIndexed && text.length <= HEAVY_LOCAL_SPILL_CHARS) {
    try {
      storage?.setItem(key, text)
      // 取消同键未开始的大值写，防旧大值后跑覆盖新小值。
      const pendingJob = pendingHeavyWrites.get(key)
      if (pendingJob) { pendingJob.cancelled = true; pendingHeavyWrites.delete(key) }
      if (heavyLocalCache.delete(key) || pendingJob) void enqueue(() => idbDelete(localRecord(key))).catch(() => {})
      return Promise.resolve('local')
    } catch { /* 配额不足 → spill */ }
  }
  // 冷写不预先毒化缓存：真值可能还在 IDB 里，缓存先占位会让预热跳过它。
  if (!coldProtected) heavyLocalCache.set(key, text)
  // 225：同键连写只落最新一份，未开始的旧写直接被新值顶掉。
  const pending = pendingHeavyWrites.get(key)
  if (pending) {
    pending.text = text; pending.storage = storage
    pending.cold = pending.cold || coldProtected
    return new Promise((resolve, reject) => pending.waiters.push({ resolve, reject }))
  }
  const job = { text, storage, waiters: [], cold: coldProtected }
  pendingHeavyWrites.set(key, job)
  const run = enqueue(async () => {
    if (pendingHeavyWrites.get(key) === job) pendingHeavyWrites.delete(key)
    if (job.cancelled) return 'local'
    if (job.cold) {
      // 队列串行保证排在前面的预热已完成；预热没排过队时这里直查 IDB。
      const existing = heavyLocalCache.has(key) ? heavyLocalCache.get(key) : await idbGet(localRecord(key))
      if (typeof existing === 'string' && existing !== job.text) {
        heavyLocalCache.set(key, existing)
        return 'skipped-unwarmed'
      }
      heavyLocalCache.set(key, job.text)
    }
    await idbSet(localRecord(key), job.text)
    try { job.storage?.removeItem(key) } catch { /* 旧副本清不掉也以缓存/IDB 为准 */ }
    return 'indexed'
  })
  run.then(value => job.waiters.forEach(w => w.resolve(value)), error => job.waiters.forEach(w => w.reject(error)))
  return run
}
export function removeHeavyLocal(key, storage = defaultStorage()) {
  const pendingJob = pendingHeavyWrites.get(key)
  if (pendingJob) { pendingJob.cancelled = true; pendingHeavyWrites.delete(key) }
  heavyLocalCache.delete(key)
  try { storage?.removeItem(key) } catch { /* 忽略 */ }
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
  dbPromise = null
}
