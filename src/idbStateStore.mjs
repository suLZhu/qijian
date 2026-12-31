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
//      轻量子集并写迁移标记，保险槽随即删除不留残余整份副本。
//   2. 任一步失败：localStorage 旧快照原样保留（只读兜底，GET 照常返回
//      完整数据），错误写入 ai-home.local.stateStorageError 供界面提示，
//      下次启动/读取自动重试迁移。绝不先删后写。
//   3. PUT 先写 IndexedDB 大字段、再写 localStorage 轻量子集；轻量写
//      失败时把 IndexedDB 回滚到上一份记录，两边保持同一代快照。
//   4. 浏览器无 IndexedDB 时不迁移、不删旧数据，回退旧 localStorage
//      路径（含 4.5MB 保护）；Node 测试环境无 indexedDB 时回退内存 Map
//      模拟，语义一致。

import { clearRestoreCommittedForTests, isRestoreCommittedAwaitingReload, isRestoreWriteGateActive, leftoverRestoreJournal, restoreCommittedError, restoreJournalError, restoreWriteGateError } from './restoreWriteGate.mjs'
import { defaultShellValue, emptyishValue, isCorruptBackupKey, knownStoredShapeOk, preserveCorruptRaw, preserveCorruptRawDetailed } from './corruptBackup.mjs'
import { recordError } from './safeMode.mjs'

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
  // 书房+共读小屋：书正文可达数 MB，必须走重键（spill/备份/恢复两阶段）。
  'ai-home.study.v1',
  // 糖果柜：快照原文+感想可累积，走重键（spill/备份/恢复两阶段）。
  'ai-home.candy.v1',
  // 冰箱贴/邮局/收藏柜：便签图/手绘/信件物品可累积，走重键。
  'ai-home.homeLife.v1',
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
// 快照双槽 generation 仲裁（P1-15）：新大字段写进另一槽，轻字段单次
// setItem 原子带 generation；写一半被杀时读侧按轻字段 generation 选
// 同代大字段，旧代槽完整保留，不拼代。legacy 单槽 generation=0。
const HEAVY_SLOTS = ['state.heavy.a', 'state.heavy.b']
export const STATE_GENERATION_FIELD = '__qijianGeneration'
// 镜像版本戳（P1-14/16）：单键 JSON map {mirrorKey: version}，不进备份。
// 小值写 local 前先落戳、大值 IDB 记录带 envelope version，重启按
// 版本取新：大变小/删除的合法新值不被 IDB 旧副本复活。
export const HEAVY_VERSION_KEY = 'ai-home.local.heavyVersions.v1'
// 恢复镜像两阶段提交（P1）：恢复镜像先写 IDB 暂存记录，不碰活镜像
// 与版本戳；同步 persist 的最后一步落提交标记（快照轻字段在标记前
// 一步），标记在 = persist 完成，提交/重启预热才把暂存晋升为活镜像。
// persist 前被杀标记不在，重启丢弃暂存回旧完整代，不拼代。标记是
// 本机内部键，不进备份（backups EXCLUDED_LOCAL_KEYS 同步登记）。
export const RESTORE_MIRROR_COMMIT_KEY = 'ai-home.local.restoreMirrorCommit.v1'
// 助手名单元数据（rescan53 P2-2）：legacy 双 0 下「第三助手重字段
// 先 flush、轻名单滞后」与「已删助手只剩镜像残留」形态相同、
// 无排序信息不可区分。每次快照保存先于重字段/轻字段落一份
// 小元数据：known=本次名单、deleted=曾经在名单里而本次不在
// （删除墓碑）、seen={id:代次}=重字段里出现过的 id。读侧
// prune 据此区分：墓碑 id 任一侧残留都裁；known/seen 代次比
// 轻名单新 = 名单滞后，数据保留。无元数据的旧数据保持旧
// 口径（快照侧未知裁、镜像独有保留，偏向保新）。本机内部键，
// 不进备份（backups EXCLUDED_LOCAL_KEYS 同步登记）；恢复带来
// 的新名单 generation 更新，旧墓碑不盖恢复名单（见 prune）。
export const ASSISTANT_ROSTER_META_KEY = 'ai-home.local.assistantRosterMeta.v1'
const RESTORE_STAGING_PREFIX = 'state.restoreStaging:'
const restoreStagingRecord = key => RESTORE_STAGING_PREFIX + key
// 本进程正在进行的恢复暂存（generation）：预热不得把它的暂存当
// 上一进程残留丢弃；提交/回滚后清。重启后为 null，暂存按标记裁决。
let pendingRestoreStaging = null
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
// 镜像字段来源标记（scan77 P2 strip jank）：overlayNewerMirrors 把
// 镜像原文 parse 成字段对象时记下「此对象即该镜像文本」，启动
// strip 时 O(1) 判定可省略，不再对每个大字段整包 JSON.stringify
// 与镜像比对。合并/裁剪过的新对象不在表里，走流式等值判定。
// 前提：缓存快照字段不原地 mutate（写入路径一律换新对象），
// 标记只活在本次进程的启动窗口内。
const mirroredFieldText = new WeakMap()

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
// 冷启动 GET /api/state 是否已把合并快照交付界面（P1）：预热完成
// 只代表镜像进缓存，界面初始 state 仍可能是镜像就绪前的空读。
// GET 交付前镜像键/快照保存与已存真值结构合并，不整包覆盖；
// GET 交付后恢复正常权威写（删除照常生效）。
let stateReadDelivered = false
// GET 交付前被同步读过的镜像键：读到的是空值/旧副本，界面状态
// 由此派生；这些键的写回与真值合并。没冷读过的键（基于预热
// 缓存真值的权威写，如工具/测试直写）不合并。key -> protectUntil
// 时间戳：GET 交付后保护延 5 秒（防抖 flush 窗口，rescan P2 冷读
// 窗）；GET 永不来（云模式不走本地 GET）时标记 60 秒后自动过期，
// 镜像删除不被永久挡住（rescan P1-6 云模式标记清理）；云端快照
// 交付时 App 应调 markStateReadDelivered() 立即进入 5 秒收尾窗。
const coldReadMirrorKeys = new Map()
const COLD_READ_MAX_PROTECT_MS = 60_000
const COLD_READ_FLUSH_WINDOW_MS = 5_000
function coldReadProtected(key) {
  const until = coldReadMirrorKeys.get(key)
  if (until === undefined) return false
  if (Date.now() > until) { coldReadMirrorKeys.delete(key); return false }
  return true
}
// 快照已交付界面（本地 GET 或云端 GET 后 App 调用）：冷读标记
// 进入 5 秒 flush 收尾窗后清，之后恢复权威写。多次交付只影响
// 交付前已标记的键，首个 timer 不提前清后来标记的键（P2）。
export function markStateReadDelivered() {
  stateReadDelivered = true
  const until = Date.now() + COLD_READ_FLUSH_WINDOW_MS
  const marked = [...coldReadMirrorKeys.keys()]
  for (const key of marked) coldReadMirrorKeys.set(key, until)
  const timer = setTimeout(() => {
    for (const key of marked)
      if ((coldReadMirrorKeys.get(key) || 0) <= Date.now()) coldReadMirrorKeys.delete(key)
  }, COLD_READ_FLUSH_WINDOW_MS + 50)
  timer?.unref?.()
}
// 云模式/模式切换时清冷读标记出口：云端状态为准，本地镜像删除
// 立即生效，不等过期。
export function clearColdReadMarkers() { coldReadMirrorKeys.clear(); coldSnapshotRead = false }
// GET 交付前同步读过快照（界面初始 state 由此派生）：之后的整包
// 保存按冷合并。没冷读过的权威直写（工具/测试）不误合并。
let coldSnapshotRead = false
const coldSnapshotPending = storage => storage === defaultStorage() && !stateReadDelivered &&
  (coldSnapshotRead || coldReadMirrorKeys.size > 0)
export function coldReadMarkerKeys() { return [...coldReadMirrorKeys.keys()].filter(coldReadProtected) }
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
// 快照原文损坏判定：有内容但解析不出对象。损坏绝不当空——原文
// 保留到 .corrupt-backup、预热标 backupSafe:false、普通保存拒绝
// 覆盖（恢复是修复手段，走 persist 直写不经 writeLocalState）。
function corruptSnapshotRaw(raw) {
  return typeof raw === 'string' && raw.trim() !== '' && !parseState(raw)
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
// ── 版本仲裁与写失败明示（P1-14/15/16/18）──────────────────────────────
const heavyLocalVersions = new Map() // key -> version（缓存值/已落盘值版本）
const heavyWriteErrors = new Map() // key -> 最近一次落盘失败（备份导出据此拒绝）
function readVersionStamps(storage) {
  try {
    const rows = JSON.parse(storage?.getItem(HEAVY_VERSION_KEY) || '{}')
    return rows && typeof rows === 'object' && !Array.isArray(rows) ? rows : {}
  } catch { return {} }
}
function writeVersionStamp(storage, key, version) {
  try {
    const stamps = readVersionStamps(storage)
    if (version > 0) stamps[key] = version; else delete stamps[key]
    if (Object.keys(stamps).length) storage?.setItem(HEAVY_VERSION_KEY, JSON.stringify(stamps))
    else storage?.removeItem(HEAVY_VERSION_KEY)
  } catch { /* 戳写不进时靠 envelope/缓存版本，失败由 noteError 明示 */ }
}
function knownHeavyVersion(key, storage) {
  return Math.max(heavyLocalVersions.get(key) || 0, Number(readVersionStamps(storage)[key]) || 0)
}
function nextHeavyVersion(key, storage) {
  return Math.max(Date.now(), knownHeavyVersion(key, storage) + 1)
}
// IDB 镜像记录 envelope {v,text,at}；legacy 原文字符串 version=0。
function parseHeavyRecord(value) {
  if (typeof value === 'string') return { version: 0, text: value }
  if (value && typeof value === 'object' && typeof value.text === 'string')
    return { version: Number(value.v) || 0, text: value.text }
  return null
}
const heavyEnvelope = (version, text) => ({ v: version, text, at: Date.now() })
// 暂存镜像晋升为活镜像（提交/重启预热共用，幂等）：大镜像落 IDB
// 活记录并清 local 旧副本；小镜像落 local 并清 IDB 旧副本；版本戳
// 最后才以恢复新戳落——晋升前活镜像与戳都是旧代，重启仲裁不拼代。
async function promoteRestoreMirrorEntry(storage, entry) {
  if (entry.mode === 'indexed') {
    await idbSet(localRecord(entry.key), heavyEnvelope(entry.version, entry.text))
    try { storage?.removeItem(entry.key) } catch { /* 缓存/IDB 已为准 */ }
    heavyLocalCache.set(entry.key, entry.text)
  } else {
    storage?.setItem(entry.key, entry.text)
    await idbDelete(localRecord(entry.key))
    heavyLocalCache.delete(entry.key)
  }
  writeVersionStamp(storage, entry.key, entry.version)
  heavyLocalVersions.set(entry.key, entry.version)
  heavyWriteErrors.delete(entry.key)
  await idbDelete(restoreStagingRecord(entry.key))
}
// 写失败明示：stateStorageError + 应用报错（诊断可见）+ 记账供备份拒绝。
function noteHeavyWriteFailure(storage, key, error) {
  const wrapped = new Error('大体积数据落盘失败（' + key + '）：' +
    String(error?.message || error) + '。界面已回退到上次落盘值，重启不会假装已保存；请清理空间后重试')
  heavyWriteErrors.set(key, wrapped)
  noteError(storage, wrapped)
  try { if (storage) recordError(storage, wrapped, { source: '存储落盘' }) } catch { /* 诊断写不进不掩盖原失败 */ }
  return wrapped
}
export function heavyWriteFailure(key) { return heavyWriteErrors.get(key) || null }
function gateReject(action, options, storage) {
  if (options?.restoreBypass) return null
  if (isRestoreWriteGateActive()) return restoreWriteGateError(action)
  // 上次恢复未完成（journal 残留）：数据可能拼代，普通写入拒绝
  // 直到重新完成一次恢复（恢复自身 bypass 通道除外）。
  if (storage && leftoverRestoreJournal(storage)) return restoreJournalError(action)
  // 恢复已提交等刷新窗口：本页内存仍是恢复前状态，排队 flush 落盘
  // 会拼代，一并拒绝（恢复自身 bypass 通道不受影响）。
  if (isRestoreCommittedAwaitingReload()) return restoreCommittedError(action)
  return null
}
// 快照 generation 读取/剥离：轻字段原子带代号，对外（GET/备份/apply）剥掉。
function stateGeneration(state) {
  const gen = Number(state?.[STATE_GENERATION_FIELD])
  return Number.isFinite(gen) && gen > 0 ? gen : 0
}
function stripStateGeneration(state) {
  if (!object(state) || !(STATE_GENERATION_FIELD in state)) return state
  const { [STATE_GENERATION_FIELD]: _gen, ...rest } = state
  return rest
}
async function readHeavyRecords() {
  const records = new Map()
  for (const slot of [HEAVY_RECORD, ...HEAVY_SLOTS]) {
    const record = await idbGet(slot)
    if (record && typeof record === 'object' && object(record.fields))
      records.set(slot, { fields: record.fields, updatedAt: record.updatedAt || null,
        generation: Number(record.generation) || 0 })
  }
  return records
}
// 按轻字段 generation 选同代大字段；同代缺失取更旧的完整一代，
// 绝不拿更新的半写大字段拼旧轻字段。
function selectHeavyRecord(records, generation) {
  let best = null
  for (const [slot, record] of records) {
    if (record.generation === generation) return { slot, ...record }
    if (record.generation < generation && (!best || record.generation > best.generation))
      best = { slot, ...record }
  }
  return generation === 0 ? best : best
}
// 镜像比快照新时以镜像为准（P1-16）：镜像即时写、快照防抖，
// 非大聊天模式旧快照不得盖回更新的镜像字段。legacy 双 0 时镜像胜。
const PER_ASSISTANT_HEAVY_FIELDS = ['memory', 'memoryEntries', 'prompt', 'characters', 'worldbook']
const LEGACY_ASSISTANT_NAME_TO_ID = { '晏未晞': 'assistant-yanweixi', '言朔': 'assistant-yanshuo' }
const rosterIdsOf = assistants => Array.isArray(assistants)
  ? assistants.map(a => a?.id).filter(id => typeof id === 'string' && id) : []
function readAssistantRosterMeta(storage) {
  try {
    const meta = JSON.parse(storage?.getItem(ASSISTANT_ROSTER_META_KEY) || 'null')
    if (!object(meta)) return null
    const ids = list => Array.isArray(list) ? list.filter(id => typeof id === 'string' && id) : []
    const seen = {}
    if (object(meta.seen)) for (const [id, at] of Object.entries(meta.seen))
      if (Number.isFinite(Number(at)) && Number(at) > 0) seen[id] = Number(at)
    return { generation: Number(meta.generation) || 0, known: ids(meta.known),
      deleted: ids(meta.deleted), seen }
  } catch { return null }
}
// 保存时先落名单元数据、再落重字段/轻名单（P2-2）：任一步被杀，
// 元数据都不旧于已落盘的重字段——第三助手重字段先落、名单滞后
// 时 known/seen 代次比轻名单新，prune 不裁；删除保存的墓碑先落，
// 镜像残留重启后被裁。名单为空/缺失不记（空壳保存不许把全员
// 打成墓碑）。写失败只退回旧口径，不阻断保存本身。
function recordAssistantRosterMeta(storage, { rosterIds, heavyFields, generation, previousRosterIds = [] }) {
  if (!storage || !rosterIds?.length || !(generation > 0)) return
  try {
    const prev = readAssistantRosterMeta(storage)
    const roster = new Set(rosterIds)
    const deleted = new Set(prev?.deleted || [])
    for (const id of [...(prev?.known || []), ...previousRosterIds])
      if (!roster.has(id)) deleted.add(id)
    for (const id of roster) deleted.delete(id)
    const seen = { ...(prev?.seen || {}) }
    for (const field of PER_ASSISTANT_HEAVY_FIELDS)
      if (object(heavyFields?.[field]))
        for (const key of Object.keys(heavyFields[field])) {
          const id = LEGACY_ASSISTANT_NAME_TO_ID[key] || key
          if (!deleted.has(id)) seen[id] = Math.max(seen[id] || 0, generation)
        }
    for (const id of roster) seen[id] = Math.max(seen[id] || 0, generation)
    storage.setItem(ASSISTANT_ROSTER_META_KEY, JSON.stringify(
      { v: 1, generation, known: [...roster], deleted: [...deleted], seen }))
  } catch { /* 元数据写不进退回旧 prune 口径，保存照常 */ }
}
function overlayNewerMirrors(state, storage, generation, rosterGeneration = generation) {
  if (!object(state)) return state
  const out = { ...state }
  // 已删助手不复活（scan77 P2）：legacy 双 0 合并把快照与镜像的
  // 按助手键并集，助手已从名单删除、任一侧还留着其 memory/
  // characters 等键时，合并就把已删数据带回 GET/备份。名单非空
  // 时按助手字段只保留名单内 id（旧中文名键先映射到 id）；
  // 名单缺失/为空不猜、不删（损坏快照只读查看路径）。
  // 名单滞后不裁新助手（rescan P2-7）：镜像即时写、快照防抖，
  // 第三位助手已建记忆进镜像而名单还没进快照时，其键只出现在
  // 镜像侧——按名单裁会把新数据裁出合并结果、下次保存落盘丢失。
  // 故只裁「快照侧本身就带着、却不在自家名单里」的 id：那是
  // 快照内部不一致（名单比其大字段新 = 已删残留）；只在镜像侧
  // 出现的未知 id 是镜像比名单新，保留。逐字段判来源，不跨字段
  // 借证据（已删者某字段镜像残留不能保住另一字段的快照残留）。
  // 名单元数据区分两种残留形态（rescan53 P2-2）：删除墓碑在案
  // 且名单里也没有的 id，任一侧残留（含只剩镜像）都裁，不复活；
  // known/seen 代次比轻名单新的 id 是重字段先 flush、名单滞后
  // 的新助手，快照侧带着也不裁。名单里还有的 id 永远保留
  // （删除保存轻名单没落盘时整人复活可重删，不做名单活着、
  // 数据被裁的半复活；恢复名单同理盖旧墓碑）。无元数据旧数据
  // 两条都不触发，保持上面的旧口径。
  const knownAssistantIds = new Set(rosterIdsOf(out.assistants))
  const rosterMeta = readAssistantRosterMeta(storage)
  const tombstoned = id => !!rosterMeta && rosterMeta.deleted.includes(id) &&
    !knownAssistantIds.has(id)
  const rosterLaggingNew = id => !!rosterMeta &&
    ((rosterMeta.generation > rosterGeneration && rosterMeta.known.includes(id)) ||
      (rosterMeta.seen[id] || 0) > rosterGeneration)
  const snapshotSideIds = {}
  for (const field of PER_ASSISTANT_HEAVY_FIELDS)
    snapshotSideIds[field] = object(out[field])
      ? new Set(Object.keys(out[field]).map(key => LEGACY_ASSISTANT_NAME_TO_ID[key] || key)) : new Set()
  const pruneDeletedAssistants = field => {
    if ((!knownAssistantIds.size && !rosterMeta?.deleted.length) || !object(out[field])) return
    const next = {}
    let changed = false
    for (const [key, value] of Object.entries(out[field])) {
      const id = LEGACY_ASSISTANT_NAME_TO_ID[key] || key
      if (tombstoned(id)) { changed = true; continue }
      if (!knownAssistantIds.has(id) && snapshotSideIds[field].has(id) &&
          !rosterLaggingNew(id)) { changed = true; continue }
      if (id !== key) changed = true
      // 同一助手 id 键与旧名键并存时 id 键为准，不被旧名盖回。
      if (!(id in next) || key === id) next[id] = value
    }
    if (changed) out[field] = next
  }
  for (const [field, key] of Object.entries(HEAVY_FIELD_MIRROR_KEYS)) {
    const text = heavyLocalCache.has(key) ? heavyLocalCache.get(key)
      : (() => { try { return storage?.getItem(key) ?? null } catch { return null } })()
    if (typeof text !== 'string') continue
    const version = knownHeavyVersion(key, storage)
    if (!(version >= generation || !Object.hasOwn(out, field))) continue // 同毫秒镜像即时写不旧于快照
    try {
      const mirror=JSON.parse(text)
      // Legacy rows have no ordering metadata. Preserve different assistants'
      // keys on both sides; for a shared key the immediate mirror still wins.
      // Versioned writes and explicit empty mirrors remain authoritative.
      const perAssistant=PER_ASSISTANT_HEAVY_FIELDS.includes(field)
      // 旧中文名键先映射到 assistantId 再合并，同一助手的即时
      // 镜像值盖快照值，不留双键让已删/旧名数据复活。
      const canon=value=>perAssistant&&object(value)
        ? Object.fromEntries(Object.entries(value).map(([k,v])=>[LEGACY_ASSISTANT_NAME_TO_ID[k]||k,v])):value
      const mirrorCanon=canon(mirror)
      out[field]=generation===0&&version===0&&perAssistant&&object(out[field])&&object(mirror)&&Object.keys(mirror).length
        ? {...canon(out[field]),...mirrorCanon}:mirrorCanon
      if(out[field]===mirrorCanon&&mirrorCanon&&typeof mirrorCanon==='object')mirroredFieldText.set(mirrorCanon,text)
    } catch { /* 镜像损坏不盖快照，原文保留在镜像键 */ }
  }
  for (const field of PER_ASSISTANT_HEAVY_FIELDS) pruneDeletedAssistants(field)
  return out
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
  'authorId', 'authorName', 'assistantId', 'enabled', 'done', 'hidden', 'status',
  'theme', 'timeZone', 'locale', 'language', 'version', 'model', 'provider'])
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
  // 顶层 id 数组全覆盖（worldEntries/projects/群聊记录）：incoming 含
  // existing 全部 id，说明它派生自全量读（用户在冷读窗内编辑已加载
  // 条目），不是空读/部分读派生——权威采用 incoming。否则同 id 条目
  // 深合并会把旧正文与新正文拼接复活（worldbook-search-flow 实测：
  // 冷窗内改世界书正文落盘成「旧\n新」且 local 副本被删）。incoming
  // 缺 id（空读派生/冷窗删除）仍走并集，不丢真条目、删除可重做。
  if (Array.isArray(existing) && Array.isArray(incoming) && existing.length) {
    const identity = item => object(item) && (typeof item.id === 'string' || typeof item.id === 'number')
      ? 'id:' + item.id : null
    const incomingIds = new Set(incoming.map(identity))
    if (existing.every(item => identity(item) && incomingIds.has(identity(item))))
      return incomingText
  }
  return JSON.stringify(mergeColdValues(existing, incoming))
}
function isSkipColdKey(key) {
  return FORCE_INDEXED_LOCAL_KEYS.has(key) ||
    (typeof key === 'string' && (key.startsWith('ai-home.phoneLayout.') ||
      key === 'ai-home.miniPhone.v1.corrupt-backup' ||
      key === 'ai-home.study.v1.corrupt-backup' ||
      key === 'ai-home.candy.v1.corrupt-backup' ||
      key === 'ai-home.homeLife.v1.corrupt-backup'))
}
function isColdProtectedKey(key) {
  return isHeavyLocalKey(key) || key === 'ai-home.miniPhone.v1.corrupt-backup' ||
    key === 'ai-home.study.v1.corrupt-backup' ||
    key === 'ai-home.candy.v1.corrupt-backup' ||
    key === 'ai-home.homeLife.v1.corrupt-backup'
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
  if (storage === defaultStorage() && !stateReadDelivered) coldSnapshotRead = true
  const raw = storage?.getItem(STATE_KEY) ?? null
  if (cachedState && cachedStorage === storage) {
    if (raw === cachedLightRaw) return cachedState
    // 外部路径直写了轻量子集（如固定记忆恢复改 assistants）：以新轻量
    // 为准合并已缓存的大字段；若直写的是含大字段的整包，以整包为准
    // （下一次 warmup 会把它迁入 IndexedDB）。
    const parsed = parseState(raw)
    if (!parsed) return cachedState
    if (hasHeavyStateFields(parsed)) { cachedState = stripStateGeneration(parsed); cachedLightRaw = raw; return cachedState }
    cachedState = { ...stripStateGeneration(parsed), ...splitLocalState(cachedState).heavy }
    cachedLightRaw = raw
    return cachedState
  }
  return stripStateGeneration(parseState(raw))
}

async function loadHeavyLocalCache(storage) {
  let keys = await idbKeys()
  // 恢复镜像暂存裁决（P1）：提交标记与暂存 generation 一致（或带
  // 快照的恢复轻字段已落新 generation——persist 顺序里快照在标记
  // 前一步、其余轻字段在快照前，两者任一成立都说明 persist 已
  // 完成）才晋升暂存为活镜像；标记不在说明 persist 前被杀，丢弃
  // 暂存回旧完整代。本进程正在恢复的暂存不裁决，等提交/回滚。
  const stagingKeys = keys.filter(key => typeof key === 'string' && key.startsWith(RESTORE_STAGING_PREFIX))
  if (stagingKeys.length || storage?.getItem(RESTORE_MIRROR_COMMIT_KEY) != null) {
    const marker = Number(storage?.getItem(RESTORE_MIRROR_COMMIT_KEY)) || 0
    const lightGeneration = stateGeneration(parseState(storage?.getItem(STATE_KEY)))
    let promotedMarker = false
    for (const stagingKey of stagingKeys) {
      const entry = await idbGet(stagingKey)
      if (!entry || typeof entry.text !== 'string' || typeof entry.key !== 'string') {
        await idbDelete(stagingKey)
        continue
      }
      const committed = (marker > 0 && entry.generation === marker) ||
        (entry.hasState && lightGeneration > 0 && entry.generation === lightGeneration)
      if (committed) {
        await promoteRestoreMirrorEntry(storage, entry)
        if (entry.generation === marker) promotedMarker = true
      } else if (pendingRestoreStaging?.generation !== entry.generation) {
        await idbDelete(stagingKey) // persist 前被杀的残留暂存，旧代为准
      }
    }
    // 标记对应的暂存已全部晋升（或提交中途被杀、暂存已清）：清标记。
    if (marker > 0 && pendingRestoreStaging?.generation !== marker &&
        (promotedMarker || !stagingKeys.length)) {
      try { storage?.removeItem(RESTORE_MIRROR_COMMIT_KEY) } catch { /* 下次预热再清 */ }
    }
    keys = await idbKeys()
  }
  const idbRecords = new Map() // key -> {version,text}
  for (const key of keys) {
    if (typeof key !== 'string' || !key.startsWith('local:')) continue
    const record = parseHeavyRecord(await idbGet(key))
    if (record) idbRecords.set(key.slice(6), record)
  }
  const idbValues = new Map([...idbRecords].map(([key, record]) => [key, record.text]))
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
    const version = nextHeavyVersion(key, storage)
    await idbSet(localRecord(key), heavyEnvelope(version, merged))
    idbRecords.set(key, { version, text: merged })
    idbValues.set(key, merged)
    heavyLocalCache.set(key, merged)
    heavyLocalVersions.set(key, version)
    writeVersionStamp(storage, key, version)
    try { storage?.removeItem(key) } catch { /* 缓存/IDB 已为准 */ }
    announceHeavyMerged(key)
  }
  writeNewerKeys(storage, stillNewer)
  // 版本仲裁（P1-14）：local 版本戳比 IDB envelope 新 = 大变小/删除
  // 已合法落盘、IDB 旧副本只是异步删除没跑完被杀——以 local 为准
  // （含墓碑：local 无值不复活），并把 IDB 修回同代。反之 IDB 新，
  // 清掉 local 旧副本。legacy 双无版本保持旧语义 IDB 为准。
  const stamps = readVersionStamps(storage)
  const arbitrated = new Set()
  for (const [key, record] of idbRecords) {
    if (stillNewer.includes(key)) continue
    const stamp = Number(stamps[key]) || 0
    let localValue = null
    try { localValue = storage?.getItem(key) ?? null } catch { localValue = null }
    if (stamp > record.version) {
      arbitrated.add(key)
      heavyLocalVersions.set(key, stamp)
      if (typeof localValue === 'string') {
        heavyLocalCache.set(key, localValue)
        void enqueue(() => idbSet(localRecord(key), heavyEnvelope(stamp, localValue))).catch(() => {})
      } else {
        heavyLocalCache.delete(key)
        void enqueue(() => idbDelete(localRecord(key))).catch(() => {})
      }
      continue
    }
    heavyLocalVersions.set(key, Math.max(record.version, stamp))
    if (typeof localValue === 'string' && localValue !== record.text && record.version > 0) {
      try { storage?.removeItem(key) } catch { /* 缓存/IDB 已为准 */ }
    }
  }
  for (const [key, value] of idbValues) {
    if (arbitrated.has(key)) continue
    // 内存缓存比 IDB 读到的旧值新（刚写入未落盘/冷写乐观缓存），
    // 预热不得覆盖回退；冷写任务随后会与 IDB 真值合并并更新缓存。
    if (!heavyLocalCache.has(key)) heavyLocalCache.set(key, value)
  }
  // 只有 local 副本、无 IDB 记录的镜像键：版本戳照常登记，
  // 后续快照仲裁（P1-16）据此判断镜像是否比快照新。
  for (const [key, stamp] of Object.entries(stamps)) {
    if (Number(stamp) > 0 && !heavyLocalVersions.has(key)) heavyLocalVersions.set(key, Number(stamp))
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
    if (corruptSnapshotRaw(raw)) {
      preserveCorruptRaw(storage, STATE_KEY, raw)
      const error = new Error('本机快照损坏，原文已保留到 ' + STATE_KEY + '.corrupt-backup，未当空数据处理；请从备份恢复')
      noteError(storage, error)
      cachedState = null; cachedStorage = storage; cachedLightRaw = raw
      return { ok: false, migrated: false, backupSafe: false, recoverableByRestore: true, error: error.message }
    }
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
  const heavyRecords = await readHeavyRecords()
  const lightGeneration = stateGeneration(stored)
  const selected = selectHeavyRecord(heavyRecords, lightGeneration)
  const storedHeavy = selected ? selected.fields : null
  if (corruptSnapshotRaw(raw)) {
    // 快照损坏不空上传（P1）：GET 带回错误而非空快照，界面不会走
    // 首次迁移把初始空状态 PUT 回来抹掉损坏原文；大字段缓存仍供
    // 只读查看，备份导出拒绝（backupSafe:false）不生成缺项文件。
    preserveCorruptRaw(storage, STATE_KEY, raw)
    const error = new Error('本机快照损坏，原文已保留到 ' + STATE_KEY + '.corrupt-backup，未当空数据处理；请从备份恢复')
    noteError(storage, error)
    cachedState = storedHeavy
      ? overlayNewerMirrors({ ...storedHeavy }, storage, lightGeneration) : null
    cachedStorage = storage; cachedLightRaw = raw
    return { ok: false, migrated: false, backupSafe: false, recoverableByRestore: true, error: error.message }
  }
  const maxGeneration = Math.max(0, ...[...heavyRecords.values()].map(r => r.generation))
  if (hasHeavyStateFields(stored)) {
    // 旧快照（或外部整包写入）含大字段：先备份保险、写 IDB、读回校验，
    // 全成功后才把 localStorage 换成轻量子集。失败时旧快照原样保留。
    const { light, heavy } = splitLocalState(stripStateGeneration(stored))
    // 外部整包写入时它没带的大字段仍以 IDB 现有记录为准，不丢。
    const fields = { ...(storedHeavy || {}), ...heavy }
    // legacy 首迁 generation=0（镜像仲裁双 0 时镜像胜，修 P1-16 存量）；
    // 升级后外部整包写入取 max+1 新代，写另一槽不毁上一完整代。
    const generation = heavyRecords.size ? Math.max(Date.now(), maxGeneration + 1) : 0
    const slot = generation === 0 ? HEAVY_RECORD
      : HEAVY_SLOTS.find(name => name !== selected?.slot) || HEAVY_SLOTS[0]
    try {
      await idbSet(LEGACY_BACKUP_RECORD, { raw, at: new Date().toISOString() })
      await idbSet(slot, { fields, updatedAt: storage?.getItem(STATE_UPDATED_KEY) || null, generation })
      const readBack = await idbGet(slot)
      if (JSON.stringify(readBack?.fields ?? null) !== JSON.stringify(fields)) {
        throw new Error('IndexedDB 写入校验不一致')
      }
      const lightRaw = JSON.stringify({ ...light, [STATE_GENERATION_FIELD]: generation })
      storage.setItem(STATE_KEY, lightRaw)
      try { storage.setItem(STATE_MARKER_KEY, 'indexed') } catch { /* 标记写不进下次幂等重迁 */ }
      noteError(storage, null)
      // 名单代次用迁移前轻字段的 generation（legacy=0），不用
      // 本次迁移新铸的代号，否则名单元数据的 known/seen 永远
      // 不比名单新、滞后保护失效（P2-2）。
      cachedState = overlayNewerMirrors({ ...light, ...fields }, storage, generation, lightGeneration)
      cachedStorage = storage; cachedLightRaw = lightRaw
      // 迁移已读回校验成功：legacyBackup 只是迁移期保险，残余整份
      // 副本（含已删会话）随即清掉，不长期留第二份。失败路径保留。
      try { await idbDelete(LEGACY_BACKUP_RECORD) } catch { /* 下次清理再删 */ }
      return { ok: true, migrated: true, backupSafe: true }
    } catch (error) {
      // 回滚路径：localStorage 旧快照未动（或仅标记未写），GET 继续返回
      // 完整旧数据；下次启动/读取自动重试。IDB 里可能已有副本，不冲突。
      noteError(storage, error)
      // 备份仍安全：镜像缓存已加载，LS 旧快照完整，IDB 里独有的大字段
      // 并进缓存供导出叠回，不缺项。
      cachedState = overlayNewerMirrors(
        { ...(storedHeavy || {}), ...stripStateGeneration(stored) }, storage, lightGeneration)
      cachedStorage = storage; cachedLightRaw = raw
      return { ok: false, migrated: false, backupSafe: true, error: String(error?.message || error) }
    }
  }
  // 同代拼装 + 镜像更新时镜像胜（P1-15/16）；半写的新代大字段
  // （generation > 轻字段）不参与拼装，上一完整代为准。
  cachedState = stored || storedHeavy
    ? overlayNewerMirrors({ ...stripStateGeneration(stored || {}), ...(storedHeavy || {}) }, storage, lightGeneration)
    : null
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
      if (leftoverRestoreJournal(storage)) {
        const error = restoreJournalError('备份导出与普通写入')
        noteError(storage, error)
        lastWarmup = { ...lastWarmup, ok: false, backupSafe: false, recoverableByRestore: true, error: error.message }
      }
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
  if (storage === defaultStorage()) markStateReadDelivered()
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
  // 恢复写闸：恢复期间快照保存明示拒绝，不把恢复前状态写回拼代。
  const gated = gateReject('快照保存', options, storage)
  if (gated) throw gated
  // 225：连点保存背靠背排队全量链——队列里未开始的只留最新一份，
  // 旧等待者随最新一份落盘一起完成（最新状态即权威）。
  // 冷判定（rescan P1-6）：预热未完成或 GET 未交付都算冷——预热
  // 完成只代表镜像进缓存，界面 state 仍可能是 GET 前空读派生，
  // 整包保存不得权威覆盖轻+重大字段。非默认 storage（测试/隔离）
  // 不看全局交付标记。
  const coldAtCallNow = () => !idbStateWarmed(storage) ||
    (coldSnapshotPending(storage) && !options.restoreBypass)
  if (pendingStateWrite) {
    pendingStateWrite.state = state; pendingStateWrite.storage = storage; pendingStateWrite.options = options
    pendingStateWrite.coldAtCall = pendingStateWrite.coldAtCall || coldAtCallNow()
    return new Promise((resolve, reject) => pendingStateWrite.waiters.push({ resolve, reject }))
  }
  const job = pendingStateWrite = { state, storage, options, waiters: [], coldAtCall: coldAtCallNow() }
  const run = enqueue(async () => {
    pendingStateWrite = null
    const { state, storage, options } = job
    const gatedNow = gateReject('快照保存', options, storage)
    if (gatedNow) throw gatedNow
    if (!storage) throw new Error('本地存储不可用（隐私模式？）')
    // 快照损坏不空上传（P1）：已存原文损坏时普通保存拒绝覆盖，
    // 原文保留到 .corrupt-backup；恢复 persist 直写修复后照常。
    const existingRaw = storage.getItem(STATE_KEY)
    if (!options.restoreBypass && corruptSnapshotRaw(existingRaw)) {
      preserveCorruptRaw(storage, STATE_KEY, existingRaw)
      const error = new Error('本机快照损坏，原文已保留到 ' + STATE_KEY + '.corrupt-backup，本次保存已拒绝以免空覆盖；请从备份恢复')
      noteError(storage, error)
      throw error
    }
    const updatedAt = new Date().toISOString()
    const cleanState = stripStateGeneration(state)
    if (!idbStateAvailable() && !memoryFallbackAllowed()) {
      // 无 IDB 回退路径同样认 GET 未交付（rescan P1-6）：冷保存与
      // 已存快照结构合并，空读派生不权威覆盖整包。
      let effectiveState = cleanState
      if (coldSnapshotPending(storage) && !options.restoreBypass) {
        const existing = parseState(storage.getItem(STATE_KEY))
        if (object(existing)) effectiveState = mergeColdValues(stripStateGeneration(existing), cleanState)
      }
      const payload = JSON.stringify(effectiveState)
      if (payload.length > LEGACY_STATE_MAX_CHARS) {
        const error = new Error('本地数据超过 4.5 MB 存储限制（此设备 IndexedDB 不可用）')
        error.code = 'STATE_TOO_LARGE'
        throw error
      }
      // 名单元数据先于快照落（P2-2，含删除墓碑）。
      recordAssistantRosterMeta(storage, {
        rosterIds: rosterIdsOf(effectiveState?.assistants),
        heavyFields: splitLocalState(effectiveState || {}).heavy,
        generation: Date.now(),
        previousRosterIds: rosterIdsOf(parseState(existingRaw)?.assistants),
      })
      storage.setItem(STATE_KEY, payload)
      storage.setItem(STATE_UPDATED_KEY, updatedAt)
      cachedState = effectiveState; cachedStorage = storage; cachedLightRaw = payload
      return { updatedAt, storage: 'local' }
    }
    const { light: incomingLight, heavy } = splitLocalState(cleanState)
    let light = incomingLight
    const cachedHeavy = cachedState && cachedStorage === storage ? splitLocalState(cachedState).heavy : null
    const skipHeavy = !!options.heavyUnchanged && !hasHeavyStateFields(cleanState) && cachedHeavy && Object.keys(cachedHeavy).length > 0
    // R1：预热未完成时的整包保存可能基于空读派生（大字段为空/缺失），
    // 与 IDB 现有大字段结构合并再落盘，不整包盖掉真聊天/记忆/世界书；
    // 现有记录读失败时宁可保存失败明示，也不拿未知状态覆盖（热路径
    // 同样：读失败当无旧副本会让回滚删掉上一代，P1-15）。
    // 调用时未预热即算冷保存：任务排队期间预热完成，不代表这份
    // state 是基于真值派生的。
    const coldState = job.coldAtCall || !idbStateWarmed(storage) ||
      (coldSnapshotPending(storage) && !options.restoreBypass)
    let records = new Map(), previous = null, previousGeneration = 0
    try {
      records = await readHeavyRecords()
      previousGeneration = stateGeneration(parseState(storage?.getItem(STATE_KEY)))
      previous = selectHeavyRecord(records, previousGeneration)
    } catch (error) {
      noteError(storage, error)
      throw new Error('大体积数据读取失败，本次保存已暂停以免覆盖已有数据：' +
        String(error?.message || error), { cause: error })
    }
    // 冷启动 GET 未回先写（P1）：GET 交付前保存的轻字段同样可能
    // 基于空读派生（助手/模型配置/主题为空壳），与已存轻字段结构
    // 合并，空值不盖真值；GET 交付后的保存照常权威替换。
    if (coldState && !options.restoreBypass) {
      const existing = parseState(storage?.getItem(STATE_KEY))
      if (object(existing)) {
        const existingLight = splitLocalState(stripStateGeneration(existing)).light
        // 只救 present-but-empty/部分字段：incoming 缺失的字段按
        // 整包快照语义删除，不复活（与大字段缺失保留不同，轻字段
        // 是整包替换契约）。
        const mergedLight = { ...light }
        for (const [field, value] of Object.entries(light)) {
          if (Object.hasOwn(existingLight, field) && !emptyish(existingLight[field]))
            mergedLight[field] = mergeColdValues(existingLight[field], value, field)
        }
        // GET 未交付的冷保存：incoming 缺失的轻字段同样可能是空读
        // 派生（整包还没水合），已存非空字段保留不权威删；窗口内
        // 真删除会被保留，可重做（与冷合并同口径）。
        if (!stateReadDelivered && storage === defaultStorage())
          for (const [field, value] of Object.entries(existingLight))
            if (!Object.hasOwn(mergedLight, field) && !emptyish(value)) mergedLight[field] = value
        light = mergedLight
      }
    }
    let heavyFields = heavy
    if (coldState && !skipHeavy && object(previous?.fields)) {
      heavyFields = { ...previous.fields }
      for (const field of HEAVY_STATE_FIELDS) {
        if (Object.hasOwn(cleanState, field)) {
          heavyFields[field] = mergeColdValues(previous.fields[field], cleanState[field])
        }
      }
    }
    // 双槽 generation：新大字段写另一槽，轻字段原子带新代号；
    // 任一步被杀，读侧选上一完整代，不拼代。lightOnly 不换代。
    const generation = skipHeavy ? previousGeneration
      : Math.max(Date.now(), previousGeneration + 1)
    // 名单元数据先于重字段/轻名单落（P2-2）：重字段先 flush、
    // 轻名单没落就被杀时 known/seen 仍比名单新，第三助手不被
    // prune 裁；删除保存的墓碑同理先落，镜像残留重启被裁。
    // lightOnly 不换代时元数据代次取当前时刻，保证墓碑照常记。
    recordAssistantRosterMeta(storage, {
      rosterIds: rosterIdsOf(light.assistants),
      heavyFields: skipHeavy ? { ...(cachedHeavy || {}), ...heavy } : heavyFields,
      generation: generation > 0 ? generation : Date.now(),
      previousRosterIds: rosterIdsOf(parseState(existingRaw)?.assistants),
    })
    if (!skipHeavy) {
      const slot = HEAVY_SLOTS.find(name => name !== previous?.slot) || HEAVY_SLOTS[0]
      try { await idbSet(slot, { fields: heavyFields, updatedAt, generation }) }
      catch (error) { throw noteHeavyWriteFailure(storage, STATE_KEY, error) }
    }
    const lightRaw = JSON.stringify({ ...light, [STATE_GENERATION_FIELD]: generation })
    try {
      storage.setItem(STATE_KEY, lightRaw)
      storage.setItem(STATE_UPDATED_KEY, updatedAt)
      try { storage.setItem(STATE_MARKER_KEY, 'indexed') } catch { /* 忽略 */ }
    } catch (error) {
      // 轻字段写失败：新代大字段留在另一槽成孤儿，读侧仍选旧代
      // 完整快照；明示失败，不静默回退假装已保存。
      throw noteHeavyWriteFailure(storage, STATE_KEY, error)
    }
    heavyWriteErrors.delete(STATE_KEY)
    noteError(storage, null)
    cachedState = skipHeavy ? { ...light, ...cachedHeavy }
      : coldState ? { ...light, ...heavyFields } : cleanState
    cachedStorage = storage; cachedLightRaw = lightRaw
    // 冷保存不冒充预热完成：镜像键还没进缓存，标 ok 会让后续
    // warmupIdbState 直接复用旧结果、镜像永远加载不进来。
    if (!coldState) lastWarmup = { ok: true, migrated: true, backupSafe: true }
    return { updatedAt, storage: 'indexed', generation }
  })
  run.then(value => job.waiters.forEach(w => w.resolve(value)), error => job.waiters.forEach(w => w.reject(error)))
  return run
}
// 外部路径（固定记忆恢复/大聊天提升）删除快照里的聊天字段时，同步清掉
// IndexedDB 大字段里的旧副本，防止 GET 合并时旧聊天复活。
export function purgeStateHeavyFields(fields) {
  return enqueue(async () => {
    const gated = gateReject('快照大字段清理', {}, defaultStorage())
    if (gated) { noteError(defaultStorage(), gated); throw gated }
    if (!idbStateAvailable() && !memoryFallbackAllowed()) return
    // 双槽 + legacy 全清：只清同代槽，另一代回退时会把已删字段复活。
    for (const slot of [HEAVY_RECORD, ...HEAVY_SLOTS]) {
      const record = await idbGet(slot).catch(() => undefined)
      if (!object(record?.fields)) continue
      const next = { ...record.fields }
      let changed = false
      for (const field of fields) if (Object.hasOwn(next, field)) { delete next[field]; changed = true }
      if (changed) await idbSet(slot, { ...record, fields: next })
    }
    if (cachedState) {
      cachedState = { ...cachedState }
      for (const field of fields) delete cachedState[field]
    }
  }).catch(() => {})
}

// ── 大体积镜像键：同步读缓存、溢出写 IDB ─────────────────────────────────
export function readHeavyLocal(key, storage = defaultStorage()) {
  // 冷读标记（rescan P1-6）：GET 未交付时读过的重键都登记（不限
  // 预热前、不限快照镜像键），写回走冷合并；交付后读不登记。
  if (storage === defaultStorage() && !stateReadDelivered && isHeavyLocalKey(key))
    coldReadMirrorKeys.set(key, Date.now() + COLD_READ_MAX_PROTECT_MS)
  kickWarmupRetry(storage)
  if (heavyLocalCache.has(key)) return heavyLocalCache.get(key)
  try { return storage?.getItem(key) ?? null } catch { return null }
}
export function heavyLocalCached(key) { return heavyLocalCache.has(key) }
// 写镜像键：小值同步写 localStorage（旧语义）；大值或配额不足时写
// IndexedDB + 内存缓存，并清掉 localStorage 里的旧副本释放配额。
// 返回 Promise（落盘完成），同步调用方可以不 await，缓存已即时更新。
const pendingHeavyWrites = new Map()
export function writeHeavyLocal(key, value, storage = defaultStorage(), options = {}) {
  const text = String(value)
  const gated = gateReject('大体积数据写入（' + key + '）', options, storage)
  if (gated) { noteError(storage, gated); return Promise.reject(gated) }
  kickWarmupRetry(storage)
  // 无 IndexedDB 的真实浏览器不假装落盘：强制键也回退 localStorage 保数据。
  const forceIndexed = FORCE_INDEXED_LOCAL_KEYS.has(key) && (idbStateAvailable() || memoryFallbackAllowed())
  const version = nextHeavyVersion(key, storage)
  const prevText = heavyLocalCache.has(key) ? heavyLocalCache.get(key)
    : (() => { try { return storage?.getItem(key) ?? null } catch { return null } })()
  const prevVersion = knownHeavyVersion(key, storage)
  // 损坏当空首写回（P1）：已存原文损坏时读侧回退空值，首个写回
  // 若是空值派生绝不能抹掉损坏原文——先抄 .corrupt-backup 并拒绝
  // 空写回明示；带真实新内容的写在保留原文后照常落盘。恢复
  // bypass 与权威删除（销毁清理）不受此拦。
  if (!options?.restoreBypass && !options?.authoritativeWrite &&
      typeof prevText === 'string' && prevText && !isCorruptBackupKey(key)) {
    // 形状损坏同算损坏（rescan P1-1）：重键存标量/null/异类容器
    // （characters 存数组、memoryEntries 值不是数组）不是合法镜像
    // 形状，读侧回退空后首写不得抹原文。已知形状表判，表外重键
    // 仍按「必须是容器」兜底。
    let prevCorrupt = false
    try {
      const parsed = JSON.parse(prevText)
      if (!parsed || typeof parsed !== 'object') prevCorrupt = true
      else if (knownStoredShapeOk(key, parsed) === false) prevCorrupt = true
    } catch { prevCorrupt = true }
    if (prevCorrupt) {
      const detail = preserveCorruptRawDetailed(storage, key, prevText)
      // 结构空壳与默认空壳（characters 补名空卡、memory {id:''}）
      // 都是空读派生：原文保留失败时拒绝覆盖（rescan 82c0 P1-1）；
      // 原文已保留时空写回同样拒绝——镜像读侧回退空不代表真清空，
      // 真清空走 authoritativeWrite/恢复 bypass。
      let incomingEmpty = !text
      if (!incomingEmpty) {
        try { const incoming = JSON.parse(text); incomingEmpty = emptyishValue(incoming) || defaultShellValue(key, incoming) }
        catch { incomingEmpty = false }
      }
      if (incomingEmpty) {
        const error = new Error('大体积数据损坏（' + key + '），空写回已拒绝以免抹掉损坏原文（原文' + (detail.preserved ? '已保留到 ' + key + '.corrupt-backup' : '无法保留') + '）；请从备份恢复或写入真实内容')
        noteError(storage, error)
        return Promise.reject(error)
      }
      if (!detail.preserved) {
        // 真实非空内容照常落盘不锁死（rescan P1-3），诊断明示
        // 原文未能保留已被覆盖，不谎报已保留。
        const error = new Error('大体积数据损坏（' + key + '）且原文无法保留到 ' + key +
          '.corrupt-backup，本次新内容已照常保存、损坏原文已被覆盖无法找回；请清理存储空间并从备份核对')
        noteError(storage, error)
        try { if (storage) recordError(storage, error, { source: '存储落盘' }) } catch { /* 诊断写不进不掩盖 */ }
      }
    }
  }
  // R1 冷写闸（扩到全部重键）：预热未完成时同步读到的空值可能只是
  // 真值还没进缓存。冷写不走小值 localStorage 路径（会被预热缓存
  // 遮蔽丢改动）、不整包覆盖 IDB（丢真历史）：排队执行时直查 IDB
  // 真值——小手机/桌面跳过覆盖，其余重键结构合并（旧历史+新改动
  // 都保），IDB 里真没有则照常落盘（首次创建不误拦）。
  // 冷启动 GET 未回先写（P1）：预热完成但 GET /api/state 尚未把
  // 快照交付界面时，快照镜像键的写回可能基于空读派生——与已存
  // 真值结构合并（同冷写口径），GET 交付后恢复权威写。权威删除
  // （销毁清理，先等预热读真值）走 authoritativeWrite 不合并，
  // 已销毁条目不复活。
  const snapshotMirrorKey = Object.values(HEAVY_FIELD_MIRROR_KEYS).includes(key)
  // skip 类键（小手机/桌面）只在未预热时跳过：预热后缓存即真值，
  // GET 未交付的读标记不该把正常写跳过成 skipped-unwarmed。
  const coldProtected = isColdProtectedKey(key) && !options?.authoritativeWrite &&
    (!idbStateWarmed(storage) ||
      (!isSkipColdKey(key) && coldReadProtected(key) && storage === defaultStorage() && !options?.restoreBypass))
  const skipCold = coldProtected && isSkipColdKey(key)
  const bypass = !!options?.restoreBypass
  const pendingCold = pendingHeavyWrites.get(key)
  // pending 合并只合并同类（P1）：恢复 bypass 写与恢复前排队的非
  // bypass 写同键合并会吞掉 bypass，恢复被自己的闸拒。异类不合并，
  // 各自成 job 按入队顺序执行（先到先落/先被闸拒，后到随后）。
  if (!coldProtected && pendingCold?.cold && !pendingCold.skipCold && !pendingCold.cancelled &&
      !!pendingCold.options?.restoreBypass === bypass) {
    pendingCold.text = text; pendingCold.storage = storage; pendingCold.version = version
    heavyLocalCache.set(key, text); heavyLocalVersions.set(key, version)
    return new Promise((resolve, reject) => pendingCold.waiters.push({ resolve, reject }))
  }
  if (!coldProtected && !forceIndexed && text.length <= HEAVY_LOCAL_SPILL_CHARS) {
    try {
      // 版本戳先落（P1-14）：戳+小值落盘后被杀，IDB 旧大副本异步
      // 删除没跑完也不会在重启时复活已删内容。
      writeVersionStamp(storage, key, version)
      storage?.setItem(key, text)
      const pendingJob = pendingHeavyWrites.get(key)
      if (pendingJob) { pendingJob.cancelled = true; pendingHeavyWrites.delete(key) }
      heavyLocalCache.delete(key); heavyLocalVersions.set(key, version)
      heavyWriteErrors.delete(key)
      void enqueue(() => idbDelete(localRecord(key))).catch(() => {})
      clearLocalNewer(storage, key)
      return Promise.resolve('local')
    } catch { /* 配额不足 → spill */ }
  }
  if (!skipCold) { heavyLocalCache.set(key, text); heavyLocalVersions.set(key, version) }
  const pending = pendingHeavyWrites.get(key)
  if (pending && !pending.cancelled && !!pending.options?.restoreBypass === bypass) {
    pending.text = text; pending.storage = storage; pending.version = version
    pending.cold = pending.cold || coldProtected
    pending.skipCold = pending.cold && isSkipColdKey(key)
    return new Promise((resolve, reject) => pending.waiters.push({ resolve, reject }))
  }
  // 异类 pending 在前：新 job 排在其后。bypass 恢复写的回滚基准是
  // pending 之前的落盘值（pending 的乐观缓存未落盘，不能当基准）。
  const job = { text, storage, waiters: [], cold: coldProtected, skipCold, version, options,
    prevText: pending && bypass && !pending.options?.restoreBypass ? pending.prevText : prevText,
    prevVersion: pending && bypass && !pending.options?.restoreBypass ? pending.prevVersion : prevVersion }
  pendingHeavyWrites.set(key, job)
  const run = enqueue(async () => {
    if (pendingHeavyWrites.get(key) === job) pendingHeavyWrites.delete(key)
    if (job.cancelled) return 'local'
    // 本 job 执行期间又有更新的写（乐观缓存版本更高）：旧 job 落盘完成
    // 不得把缓存/版本戳/local 副本盖回旧值——小手机切房间后返回读到
    // 旧 activeSpaceId 就是这么来的。新写自有 job 随后落盘覆盖 IDB。
    const superseded = () => (heavyLocalVersions.get(key) || 0) > job.version
    let finalText = job.text
    try {
      // 执行时才撞闸（排队期间恢复立闸/提交）：与落盘失败同口径
      // 回滚乐观缓存+记账明示，不留未落盘值毒化读与备份导出（P1）。
      const gatedNow = gateReject('大体积数据写入（' + key + '）', job.options, job.storage)
      if (gatedNow) throw gatedNow
      if (job.cold) {
        let existingRecord
        try {
          existingRecord = parseHeavyRecord(await idbGet(localRecord(key)))
        } catch (error) {
          noteError(job.storage, new Error('大体积数据暂时无法读取（' +
            String(error?.message || error) + '），' + (job.skipCold
              ? '小手机暂时只读以免覆盖已有内容，恢复后自动重试'
              : '本次改动先保存在本机，恢复后会自动与已有数据合并')))
          if (job.skipCold) return 'skipped-unwarmed'
          if (superseded()) return 'superseded'
          try {
            writeVersionStamp(job.storage, key, job.version)
            job.storage?.setItem(key, job.text)
            markLocalNewer(job.storage, key)
            heavyLocalCache.set(key, job.text); heavyLocalVersions.set(key, job.version)
            return 'local-fallback'
          } catch { throw error }
        }
        let existing = existingRecord?.text
        // 镜像小值只在 localStorage（未 spill）时 IDB 无记录：GET
        // 未回的合并基准是 local 已存值，不拿空读派生整包覆盖。
        if (typeof existing !== 'string' && snapshotMirrorKey) {
          try { existing = job.storage?.getItem(key) ?? undefined } catch { existing = undefined }
          if (typeof existing === 'string' && existing === job.text) existing = undefined
        }
        if (typeof existing === 'string' && existing !== job.text) {
          try { JSON.parse(existing) } catch { preserveCorruptRaw(job.storage, key, existing) }
          if (job.skipCold) {
            if (!superseded()) {
              heavyLocalCache.set(key, existing)
              if (existingRecord) heavyLocalVersions.set(key, existingRecord.version)
            }
            return 'skipped-unwarmed'
          }
          const merged = mergeColdHeavyText(existing, job.text)
          if (merged === null) {
            if (!superseded()) heavyLocalCache.set(key, existing)
            noteError(job.storage, new Error('冷启动期间的改动与已存数据无法自动合并，已保留已有数据、本次改动未落盘：' + key))
            return 'skipped-unwarmed'
          }
          finalText = merged
          // 全覆盖写证明本会话持有该键全量值：清冷读标记，后续子集
          // 写是真删除而非部分读派生，不再并集复活已删条目。
          if (merged === job.text) coldReadMirrorKeys.delete(key)
          // 合并结果即 incoming 本身（全覆盖权威写）：小值照常落
          // localStorage，不必 spill 到 IDB 并删 local 副本——冷窗
          // 保护不该改变小镜像键的常态落盘位置。
          if (merged === job.text && !forceIndexed && !job.skipCold &&
              job.text.length <= HEAVY_LOCAL_SPILL_CHARS && job.storage) {
            if (superseded()) return 'superseded'
            try {
              writeVersionStamp(job.storage, key, job.version)
              job.storage.setItem(key, job.text)
              // 同步读缓存保留刚落盘值：显式 storage 的调用方随后
              // readHeavyLocal 不必等预热也读得到（非冷小写删缓存靠
              // localStorage 回退，自定义 storage 无此回退）。
              heavyLocalCache.set(key, job.text); heavyLocalVersions.set(key, job.version)
              heavyWriteErrors.delete(key)
              // 队列内直接删 IDB 旧副本：排队删除可能排到后续大写
              // 之后、把新记录误删；删失败靠版本戳仲裁 local 胜。
              try { await idbDelete(localRecord(key)) } catch { /* 戳仲裁兜底 */ }
              clearLocalNewer(job.storage, key)
              return 'local'
            } catch { /* 配额不足 → IDB */ }
          }
        } else if (typeof existing !== 'string' && !forceIndexed && !job.skipCold &&
            job.text.length <= HEAVY_LOCAL_SPILL_CHARS && job.storage) {
          if (superseded()) return 'superseded'
          try {
            writeVersionStamp(job.storage, key, job.version)
            job.storage.setItem(key, job.text)
            heavyLocalCache.delete(key); heavyLocalVersions.set(key, job.version)
            heavyWriteErrors.delete(key)
            clearLocalNewer(job.storage, key)
            return 'local'
          } catch { /* 配额不足 → IDB */ }
        }
      }
      await idbSet(localRecord(key), heavyEnvelope(job.version, finalText))
    } catch (error) {
      // 落盘失败/闸拒（P1-18）：缓存回滚到落盘值 + 明示进诊断，
      // 不留「本会话看似已保存、重启回退、备份导出未落盘值」。
      // 回滚值优先重读落盘真值（异类 job 先后执行时 prevText 可能
      // 已不是最新落盘值），读不到才用入队时捕获的基准。
      if (heavyLocalCache.get(key) === job.text || heavyLocalCache.get(key) === finalText) {
        let persistedText = job.prevText, persistedVersion = job.prevVersion
        try {
          const record = parseHeavyRecord(await idbGet(localRecord(key)))
          const stamp = Number(readVersionStamps(job.storage)[key]) || 0
          if (record && record.version >= stamp) {
            persistedText = record.text; persistedVersion = Math.max(record.version, persistedVersion)
          } else if (!FORCE_INDEXED_LOCAL_KEYS.has(key)) {
            // 版本戳比 IDB 记录新 = local 小值才是落盘真值（大变小仲裁）。
            const localText = job.storage?.getItem(key) ?? null
            if (typeof localText === 'string' && localText !== job.text) persistedText = localText
            else if (stamp > (record?.version || 0)) persistedText = null // 删除墓碑，不复活
            else if (record) persistedText = record.text
          }
        } catch { /* 重读失败用捕获基准 */ }
        if (heavyLocalCache.get(key) === job.text || heavyLocalCache.get(key) === finalText) {
          if (typeof persistedText === 'string') heavyLocalCache.set(key, persistedText)
          else heavyLocalCache.delete(key)
          heavyLocalVersions.set(key, persistedVersion)
        }
      }
      if (error?.code === 'RESTORE_WRITE_GATE' || error?.code === 'RESTORE_COMMITTED_AWAITING_RELOAD') {
        // 闸拒保留原错误码给调用方，记账使备份导出拒绝未落盘值。
        heavyWriteErrors.set(key, error)
        noteError(job.storage, error)
        try { if (job.storage) recordError(job.storage, error, { source: '存储落盘' }) } catch { /* 诊断写不进不掩盖原失败 */ }
        throw error
      }
      throw noteHeavyWriteFailure(job.storage, key, error)
    }
    if (!superseded()) {
      heavyLocalCache.set(key, finalText); heavyLocalVersions.set(key, job.version)
      writeVersionStamp(job.storage, key, job.version)
      heavyWriteErrors.delete(key)
      try { job.storage?.removeItem(key) } catch { /* 旧副本清不掉也以缓存/IDB 为准 */ }
      clearLocalNewer(job.storage, key)
      if (finalText !== job.text) announceHeavyMerged(key)
    }
    return 'indexed'
  })
  run.then(value => job.waiters.forEach(w => w.resolve(value)), error => job.waiters.forEach(w => w.reject(error)))
  return run
}
export async function removeHeavyLocal(key, storage = defaultStorage(), options = {}) {
  const gated = gateReject('大体积数据删除（' + key + '）', options, storage)
  if (gated) throw gated
  const pendingJob = pendingHeavyWrites.get(key)
  if (pendingJob) { pendingJob.cancelled = true; pendingHeavyWrites.delete(key) }
  // 墓碑版本戳先落：IDB 异步删除没跑完被杀，重启仲裁以墓碑为准
  // 不复活已删值；删除确认后清戳。
  const version = nextHeavyVersion(key, storage)
  writeVersionStamp(storage, key, version)
  heavyLocalVersions.set(key, version)
  heavyLocalCache.delete(key)
  try { storage?.removeItem(key) } catch { /* 忽略 */ }
  clearLocalNewer(storage, key)
  if (storage && storage === defaultStorage() && !idbStateWarmed(storage)) {
    await warmupIdbState(storage).catch(() => {})
    heavyLocalCache.delete(key)
    try { storage?.removeItem(key) } catch { /* 忽略 */ }
  }
  try {
    await enqueue(() => idbDelete(localRecord(key)))
  } catch (error) {
    throw noteHeavyWriteFailure(storage, key, error)
  }
  if (heavyLocalVersions.get(key) === version) {
    heavyLocalVersions.delete(key)
    writeVersionStamp(storage, key, 0)
  }
  heavyWriteErrors.delete(key)
}
// 流式 JSON 等值判定（scan77 P2）：判断 JSON.stringify(value) 是否
// 与 text 逐字相等，但不构造整包字符串、首个差异即早退。旧实现
// 对每个大字段全量 stringify 再比对，启动 settingsOnly 在大库上
// 是整段主线程 jank。语义与 stringify 对齐：toJSON、undefined/
// 函数/Symbol 在对象里省略在数组里变 null、NaN/Infinity 变 null、
// 键序同 Object.keys；BigInt/循环引用抛错（调用方保留字段）。
// 大字符串本身也不整段 stringify 造逃逸副本（rescan P2-8）：
// 普通字符段分块与原文比对（块长有界，首块不同即早退、扫描量
// 可测），只有引号/反斜杠/控制符/孤代理逐个拼逃逸 token 比对。
const JSON_OMIT = Symbol('json-omit')
const JSON_MISMATCH = Symbol('json-mismatch')
const JSON_STRING_CHUNK = 8192
// eslint-disable-next-line no-control-regex -- JSON 逃逸判定本就要匹配控制符
const JSON_SPECIAL_RE = /["\\\u0000-\u001f\ud800-\udfff]/g
let jsonEqualsCharsScanned = 0
export function __jsonEqualsStatsForTests() { return { charsScanned: jsonEqualsCharsScanned } }
export function __resetJsonEqualsStatsForTests() { jsonEqualsCharsScanned = 0 }
export function jsonValueEqualsText(value, text) {
  if (typeof text !== 'string') return false
  let pos = 0
  const expect = token => {
    jsonEqualsCharsScanned += token.length
    if (!text.startsWith(token, pos)) throw JSON_MISMATCH
    pos += token.length
  }
  const expectJsonString = v => {
    expect('"')
    let i = 0
    while (i < v.length) {
      JSON_SPECIAL_RE.lastIndex = i
      const match = JSON_SPECIAL_RE.exec(v)
      const runEnd = match ? match.index : v.length
      while (i < runEnd) {
        const chunk = v.slice(i, Math.min(runEnd, i + JSON_STRING_CHUNK))
        expect(chunk)
        i += chunk.length
      }
      if (!match) break
      const code = v.charCodeAt(i)
      if (code >= 0xd800 && code <= 0xdbff) {
        const next = v.charCodeAt(i + 1)
        if (next >= 0xdc00 && next <= 0xdfff) { expect(v.slice(i, i + 2)); i += 2; continue }
      }
      const escape = code === 0x22 ? '\\"' : code === 0x5c ? '\\\\'
        : code === 0x08 ? '\\b' : code === 0x09 ? '\\t' : code === 0x0a ? '\\n'
        : code === 0x0c ? '\\f' : code === 0x0d ? '\\r'
        : '\\u' + code.toString(16).padStart(4, '0')
      expect(escape)
      i += 1
    }
    expect('"')
  }
  const prepare = (raw, key) => {
    let v = raw
    if (v !== null && (typeof v === 'object' || typeof v === 'function') &&
        typeof v.toJSON === 'function') v = v.toJSON(key)
    if (v instanceof Number || v instanceof String || v instanceof Boolean) v = v.valueOf()
    if (v === undefined || typeof v === 'function' || typeof v === 'symbol') return JSON_OMIT
    return v
  }
  const write = (v, depth, ancestors) => {
    if (depth > 512) throw new Error('JSON 嵌套过深')
    if (v === null) { expect('null'); return }
    switch (typeof v) {
      case 'string': expectJsonString(v); return
      case 'number': expect(Number.isFinite(v) ? String(v) : 'null'); return
      case 'boolean': expect(v ? 'true' : 'false'); return
      case 'bigint': throw new TypeError('BigInt 不可 JSON 序列化')
      case 'object': break
      default: throw JSON_MISMATCH
    }
    if (ancestors.has(v)) throw new TypeError('循环引用不可 JSON 序列化')
    ancestors.add(v)
    try {
      if (Array.isArray(v)) {
        expect('[')
        for (let i = 0; i < v.length; i++) {
          if (i) expect(',')
          const item = prepare(v[i], String(i))
          if (item === JSON_OMIT) expect('null')
          else write(item, depth + 1, ancestors)
        }
        expect(']')
      } else {
        expect('{')
        let first = true
        for (const key of Object.keys(v)) {
          const item = prepare(v[key], key)
          if (item === JSON_OMIT) continue
          if (!first) expect(',')
          first = false
          expectJsonString(key); expect(':')
          write(item, depth + 1, ancestors)
        }
        expect('}')
      }
    } finally { ancestors.delete(v) }
  }
  try {
    const prepared = prepare(value, '')
    if (prepared === JSON_OMIT) return false
    write(prepared, 0, new Set())
    return pos === text.length
  } catch (error) {
    if (error === JSON_MISMATCH) return false
    throw error
  }
}
// 启动 settingsOnly 用：省略已有镜像键的大字段（见 HEAVY_FIELD_MIRROR_KEYS）。
export function stripMirroredHeavyFields(state, storage = defaultStorage()) {
  if (!object(state)) return state
  const out = { ...state }
  for (const [field, key] of Object.entries(HEAVY_FIELD_MIRROR_KEYS)) {
    if (!Object.hasOwn(out, field)) continue
    const text = heavyLocalCache.has(key) ? heavyLocalCache.get(key)
      : (()=>{try{return storage?.getItem(key)??null}catch{return null}})()
    // A legacy merged snapshot may contain an assistant not present in the
    // mirror. Settings-only hydration must deliver that difference, not omit it.
    if(typeof text==='string'){
      // 来源标记命中（字段对象就是这份镜像 parse 出来的）直接省略；
      // 否则流式等值判定，早退且不造大字符串。
      const fromMirror = out[field] && typeof out[field] === 'object' &&
        mirroredFieldText.get(out[field]) === text
      try{if(fromMirror||jsonValueEqualsText(out[field],text))delete out[field]}catch{/* keep the field when equality cannot be established */}
    }
  }
  return out
}
// 备份导出：把 IDB 里的镜像键与完整快照叠回 local 收集结果，
// 保证导出文件与旧格式 100% 同构（完整 ai-home.local.state 字符串）。
export function heavyLocalEntries() { return [...heavyLocalCache.entries()] }
export async function overlayIdbBackupLocal(local, storage = defaultStorage(), options = {}) {
  if (!object(local) || storage !== defaultStorage()) return local
  // 恢复期间导出会拼代；有未落盘/落盘失败的大字段时导出未落盘值
  // 等于假备份——先等队列落盘，失败明示拒绝，旧备份未动（P1-18/19）。
  // 例外：恢复前保险备份（allowLeftoverJournal）正是要在重做恢复
  // 前把当前（可能混合的）状态原样存下，否则残留 journal 把
  // 「重新完成恢复」这条修复之路也堵死、只剩放弃。
  if (isRestoreWriteGateActive()) throw restoreWriteGateError('备份导出')
  if (!options.allowLeftoverJournal && leftoverRestoreJournal(storage)) throw restoreJournalError('备份导出')
  const status = await warmupIdbState(storage)
  if (status && status.backupSafe === false && !(options.allowLeftoverJournal && status.recoverableByRestore)) {
    throw new Error('大体积数据预热失败（' + (status.error || '原因不明')
      + '），已拒绝生成可能缺项的备份；请重启应用后重试，旧备份未动')
  }
  await enqueue(async () => {})
  if (heavyWriteErrors.size) {
    const [key, error] = [...heavyWriteErrors.entries()][0]
    throw new Error('有大体积数据未成功落盘（' + key + '：' + error.message
      + '），已拒绝生成包含未落盘值的备份；请先解决落盘失败后重试，旧备份未动')
  }
  for (const [key, value] of heavyLocalCache) {
    if (isCorruptBackupKey(key)) continue // 保留原文不进备份（P2）
    local[key] = value
  }
  if (cachedState && (stateStorageMigrated(storage) || hasHeavyStateFields(cachedState))) {
    local[STATE_KEY] = JSON.stringify(stripStateGeneration(cachedState))
  }
  return local
}
// 备份恢复：把恢复值里的大体积部分（完整快照 + 大镜像键）先落
// IndexedDB，返回给同步 persist 的轻量剩余 + 提交/回滚函数。失败时
// 原数据未动。恢复是权威新代：generation/镜像版本都取比现有更新，
// 旧镜像/旧槽不得在重启仲裁时盖回恢复结果。
// 镜像两阶段（P1）：镜像只写暂存记录，活镜像与版本戳 persist 前
// 一律不动——旧实现先落新戳+活镜像，persist 前被杀重启时恢复镜像
// 盖旧快照（大镜像）或旧镜像凭新戳盖快照（小镜像）拼代。persist
// 顺序由返回 values 的键序保证：其余轻字段 → 快照轻字段 → 提交
// 标记最后落；调用方 persist 完成后调 commit 晋升暂存，persist 后
// commit 前被杀则重启预热按标记晋升（见 loadHeavyLocalCache）。
export async function applyIdbRestore(storage, values) {
  if (storage !== defaultStorage()) return { values, rollback: null, commit: null }
  let rest = { ...values }
  const heavyKeys = Object.keys(rest).filter(isHeavyLocalKey)
  const hasState = typeof rest[STATE_KEY] === 'string'
  if (!hasState && !heavyKeys.length) return { values, rollback: null, commit: null }
  if (!idbStateAvailable() && !memoryFallbackAllowed()) return { values, rollback: null, commit: null }
  return enqueue(async () => {
    const previousRecords = new Map()
    for (const slot of [HEAVY_RECORD, ...HEAVY_SLOTS])
      previousRecords.set(slot, await idbGet(slot).catch(() => undefined))
    const previousLocal = new Map()
    const previousStaging = new Map()
    for (const key of heavyKeys) {
      previousLocal.set(key, await idbGet(localRecord(key)).catch(() => undefined))
      previousStaging.set(key, await idbGet(restoreStagingRecord(key)).catch(() => undefined))
    }
    const previousCache = new Map(heavyLocalCache)
    const previousVersions = new Map(heavyLocalVersions)
    const previousStamps = storage?.getItem(HEAVY_VERSION_KEY) ?? null
    const previousMarker = storage?.getItem(RESTORE_MIRROR_COMMIT_KEY) ?? null
    const previousState = cachedState
    const previousLightRaw = cachedLightRaw
    let generation = 0
    const restoreRecords = async () => {
      for (const [slot, value] of previousRecords) {
        if (value === undefined) await idbDelete(slot)
        else await idbSet(slot, value)
      }
      for (const [key, value] of previousLocal) {
        if (value === undefined) await idbDelete(localRecord(key))
        else await idbSet(localRecord(key), value)
      }
      for (const [key, value] of previousStaging) {
        if (value === undefined) await idbDelete(restoreStagingRecord(key))
        else await idbSet(restoreStagingRecord(key), value)
      }
      heavyLocalCache.clear()
      for (const [key, value] of previousCache) heavyLocalCache.set(key, value)
      heavyLocalVersions.clear()
      for (const [key, value] of previousVersions) heavyLocalVersions.set(key, value)
      try {
        if (previousStamps === null) storage?.removeItem(HEAVY_VERSION_KEY)
        else storage?.setItem(HEAVY_VERSION_KEY, previousStamps)
        if (previousMarker === null) storage?.removeItem(RESTORE_MIRROR_COMMIT_KEY)
        else storage?.setItem(RESTORE_MIRROR_COMMIT_KEY, previousMarker)
      } catch { /* 戳/标记回滚失败时版本仲裁仍以 envelope 为准 */ }
      cachedState = previousState; cachedLightRaw = previousLightRaw
      if (pendingRestoreStaging?.generation === generation) pendingRestoreStaging = null
    }
    const entries = []
    // 有镜像待提交时内存侧也保持旧完整代：缓存/版本/cachedState
    // 提交晋升时才换恢复值，恢复窗口内预热重跑/活读不拼代。
    const deferVisible = heavyKeys.some(key => typeof rest[key] === 'string')
    let pendingCleanState = null, pendingLightRaw = null
    try {
      const maxGeneration = Math.max(0,
        ...[...previousRecords.values()].map(r => Number(r?.generation) || 0),
        ...[...heavyLocalVersions.values()])
      generation = Math.max(Date.now(), maxGeneration + 1)
      pendingRestoreStaging = { generation }
      let stateParsed = false
      if (hasState) {
        const parsed = parseState(rest[STATE_KEY])
        if (parsed) {
          stateParsed = true
          const clean = stripStateGeneration(parsed)
          const { light, heavy } = splitLocalState(clean)
          // 恢复快照没有的大字段同样清掉（新代 fields 为准）。
          // 写非当前槽（P1，与 writeLocalState 同口径）：当前完整代
          // 在槽 A 时固定写 A 会在 persist 轻字段前被杀时毁掉当前代，
          // 重启回退上一代拼代。写另一槽后，persist 前被杀读侧仍选
          // 当前完整代，persist 后按新 generation 选恢复槽。
          const currentGeneration = stateGeneration(parseState(storage?.getItem(STATE_KEY)))
          const current = selectHeavyRecord(
            new Map([...previousRecords].filter(([, r]) => r && typeof r === 'object' && object(r.fields))
              .map(([slot, r]) => [slot, { fields: r.fields, generation: Number(r.generation) || 0 }])),
            currentGeneration)
          const slot = HEAVY_SLOTS.find(name => name !== current?.slot) || HEAVY_SLOTS[0]
          await idbSet(slot, { fields: heavy, updatedAt: rest[STATE_UPDATED_KEY] || null, generation })
          rest[STATE_KEY] = JSON.stringify({ ...light, [STATE_GENERATION_FIELD]: generation })
          if (deferVisible) { pendingCleanState = clean; pendingLightRaw = rest[STATE_KEY] }
          else { cachedState = clean; cachedStorage = storage; cachedLightRaw = rest[STATE_KEY] }
        }
      }
      let versionOffset = 1
      for (const key of heavyKeys) {
        const value = rest[key]
        if (typeof value !== 'string') continue
        const version = generation + versionOffset++
        const mode = FORCE_INDEXED_LOCAL_KEYS.has(key) || value.length > HEAVY_LOCAL_SPILL_CHARS
          ? 'indexed' : 'local'
        const entry = { key, version, generation, mode, text: value, hasState: stateParsed }
        entries.push(entry)
        // 只落暂存：活镜像/版本戳/local 旧副本/内存缓存 persist
        // 与提交前全不动，活读保持旧完整代。
        await idbSet(restoreStagingRecord(key), entry)
        if (mode === 'indexed')
          delete rest[key] // 同步 persist 不再写它；提交晋升时清旧 local 副本
        // 小镜像随 persist 落 local，提交时清 IDB 旧副本+落戳
      }
      if (entries.length) {
        // persist 键序即提交顺序：其余轻字段先落，快照轻字段次之，
        // 提交标记最后——标记在即 persist 全部完成，重启才晋升暂存。
        const ordered = {}
        for (const [key, value] of Object.entries(rest)) if (key !== STATE_KEY) ordered[key] = value
        if (Object.hasOwn(rest, STATE_KEY)) ordered[STATE_KEY] = rest[STATE_KEY]
        ordered[RESTORE_MIRROR_COMMIT_KEY] = String(generation)
        rest = ordered
      } else {
        pendingRestoreStaging = null
      }
    } catch (error) {
      try { await restoreRecords() } catch { /* 尽力回滚 */ }
      throw error
    }
    // persist 完成后调用：晋升暂存为活镜像并清标记。幂等——预热已
    // 晋升过再调也只是重写同值；提交中途被杀重启按标记续晋升。
    const commit = entries.length ? async () => enqueue(async () => {
      for (const entry of entries) await promoteRestoreMirrorEntry(storage, entry)
      if (pendingCleanState) {
        cachedState = pendingCleanState; cachedStorage = storage; cachedLightRaw = pendingLightRaw
      }
      try {
        if (Number(storage?.getItem(RESTORE_MIRROR_COMMIT_KEY)) === generation)
          storage?.removeItem(RESTORE_MIRROR_COMMIT_KEY)
      } catch { /* 标记清不掉下次预热清，活镜像已是恢复代 */ }
      if (pendingRestoreStaging?.generation === generation) pendingRestoreStaging = null
    }) : null
    const rollback = async () => { await enqueue(restoreRecords) }
    return { values: rest, rollback, commit, spilledKeys: heavyKeys.filter(key => !(key in rest)) }
  })
}
// 测试辅助：清内存模拟与缓存（真实 IndexedDB 数据不动）。
// 模拟重启：恢复 committed 标记随页面重建清零，一并清。
export function __resetIdbStateForTests() {
  clearRestoreCommittedForTests()
  pendingRestoreStaging = null // 模拟重启：暂存按提交标记裁决
  memoryKv.clear()
  heavyLocalCache.clear()
  heavyLocalVersions.clear()
  heavyWriteErrors.clear()
  pendingHeavyWrites.clear()
  pendingStateWrite = null
  cachedState = null
  cachedLightRaw = undefined
  cachedStorage = null
  warmupPromise = null
  warmupInflight = false
  lastWarmup = null
  heavyCacheLoaded = false
  heavyCacheLoadedFor = null
  stateReadDelivered = false
  coldReadMirrorKeys.clear()
  coldSnapshotRead = false
  lastWarmupRetryAt = 0
  dbPromise = null
}
