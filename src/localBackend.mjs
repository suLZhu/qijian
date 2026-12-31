import { createNotionMcpClient, disconnectNotion, isNotionAllowedTool, notionLinked, NOTION_MCP_URL } from './notionMcp.mjs'
import { createGmailMcpClient, disconnectGmail, isGmailAllowedTool, gmailLinked, GMAIL_MCP_URL } from './gmailMcp.mjs'
import { createDouyinMcpClient, disconnectDouyin, isDouyinAllowedTool, douyinLinked, DOUYIN_MCP_URL } from './douyinMcp.mjs'
import {listMcpToolCatalog} from './mcpToolCatalog.mjs'
import {readStoredJsonGuarded, storedShapeValidator, preserveCorruptRawDetailed} from './corruptBackup.mjs'
import {linkAbortSignals} from './requestAbort.mjs'
import {normalizeToolArguments,repairKnownToolSchema} from './toolSchema.mjs'
import {currentLargeChats, currentGroupChat, readCompleteLargeChats, readCompleteGroupChat, largeChatEnabled, largeChatPending, groupChatPending, largeChatGroupWarmupError, readChatStorage, stripChatSnapshot, warmupLargeChats} from './largeChatStore.mjs'
import {pickActiveMessagesFromSnapshot} from './cloudRecovery.mjs'
import {heavyLocalEntries, markStateReadDelivered, readLocalState, readLocalStateSync, stripMirroredHeavyFields, writeLocalState} from './idbStateStore.mjs'
import {upstreamErrorBody,readHttpErrorDetail} from './chatHttpError.mjs'
import { readDestroyedIntercept, interceptDestroyedResult } from './destroyPropagation.mjs'
import { parseLatentHarvest, assessLatentExport, createCoreHistoryFilter } from './memoryCore.mjs'
import { readCoreState, convergeLocalMemorySnapshot } from './memoryCoreStore.mjs'
import {centralSet,centralAssertNoLeftover} from './centralWriteGate.mjs'
import { normalizeMcpHeaders } from './mcpCredentials.mjs'
import {deniedToolNames,isToolDenied} from './chatToolPolicy.mjs'
import {TOOL_BRIDGE_NAMES} from './chatToolMountPlan.mjs'
import {loadChatDisplay} from './chatDisplayPrefs.mjs'
import { startLocalAgentRun, listLocalAgentRuns, getLocalAgentRun, cancelLocalAgentRun, subscribeLocalAgentEvents } from './localAgentRuns.mjs'
import { createMcpConnectionPool } from './server/mcpConnectionPool.mjs'
import { hashTextChunked } from './fingerprintHash.mjs'
import { assetIdsOfMessages, assetIdsOfStoredValues } from './attachmentRefs.mjs'
// 本地模式后端垫片（LocalBackend）：未配置服务器地址时，浏览器/WebView 内
// 直接应答全部 /api/* 请求，让 App 开箱即用——不依赖任何云端或本机后端进程。
//
// 分层原则（与 src/server.mjs 保持同一套响应形状，前端零感知）：
//   - 状态快照 /api/state        → 冷热分离：轻字段 localStorage 同步读、
//                                  大字段 IndexedDB（idbStateStore，与云端 PUT/GET 同构）
//   - 会话 /api/session /login   → 恒为已登录（本地模式没有密码门）
//   - 聊天 /api/chat             → 直连用户填写的 OpenAI 兼容接口（CORS 已实测放行），
//                                  时间上下文沿用共享纯函数 injectTimeContext
//   - 模型列表 /api/models       → 直连上游 /models
//   - 记忆检索 /api/memory/search → 本机会话关键词检索（镜像服务端 FTS 语义）
//   - 附件 /api/attachments      → IndexedDB 存字节 + objectURL 注册表（<img> 直接可用）
//   - 记忆 core → localStorage 唯一源（memoryCoreStore）
//   - 工具日志/收件箱/MCP 配置/定时任务 → localStorage CRUD
//   - 本地 Agent 在注册真实执行器前拒绝启动，不伪装成功。
//
// 纯 ESM、无框架依赖；apiBase.mjs 在 local 模式下把 apiFetch 路由到这里。
import { mcpMigrationKey } from './mcpMigration.mjs'
import { isPrivateMemory } from './memoryPrivacy.mjs'
import { inMemoryPartition } from './memorySchema.mjs'
import { injectTimeContext, buildTimeContext } from './timeContext.mjs'
import { readKeyCandidates, isRetryableKeyStatus } from './vendors.mjs'
import { applySpecExtras, normalizeSpecExtras } from './modelSpecs.mjs'
import { subscriptionOperations } from './subscriptionOperations.mjs'
import { fetchProviderModels } from './providerModels.mjs'
import { runRouteChat } from './chatRouteRunner.mjs'
import { routeTraceHeader } from './routeFallback.mjs'
import { subscriptionChatResponse } from './subscriptionChatResponse.mjs'
import { directModelFetch, publicWebFetch, publicWebFetchAvailable, subscriptionModelFetch, nativeHttpStreamAvailable, nativeResolveHostAvailable, resolveHostNative } from './nativeSystem.mjs'
import { runWebSearch } from './webSearch.mjs'
import { readWebPage } from './webRead.mjs'
import { WIDGET_TYPES, WIDGET_TITLES, defaultConfig, normalizeConfig } from './server/widgets.mjs'

// ── localStorage 存储层 ─────────────────────────────────────────────────────
const K = {
  state: 'ai-home.local.state',
  stateUpdatedAt: 'ai-home.local.stateUpdatedAt',
  keys: 'ai-home.local.keys',
  toolLogs: 'ai-home.local.toolLogs',
  mcp: 'ai-home.local.mcp',
  mcpBindings: 'ai-home.local.mcpBindings',
  inbox: 'ai-home.local.inbox',
  policies: 'ai-home.local.policies',
  widgets: 'ai-home.local.widgets',
}

// 快照大字段已迁 IndexedDB（idbStateStore），不再有 4.5MB 上限；
// 仅浏览器无 IndexedDB 回退旧路径时保留该保护（见 writeLocalState）。
const MAX_TOOL_LOGS = 500

function store() {
  try { return typeof localStorage !== 'undefined' ? localStorage : null } catch { return null }
}

// 按 key 形状表（rescan P1-1，82c0 收口到 corruptBackup 一份）：
// 解析成功但形状不对（keys 存数组、mcp 存对象…）同样算损坏保留
// 原文，不再 normalize/回退空后首写抹掉密钥映射/MCP 配置；表外
// 键按 fallback/incoming 类型推断。
export function localKeyShapeValidator(key, sample) {
  return storedShapeValidator(key, sample)
}
function readJSON(key, fallback) {
  const s = store()
  if (!s) return fallback
  // 损坏不当空（残留 P1）：原文保留到 <key>.corrupt-backup 后才回退，
  // 首个写回不抹掉唯一原文（MCP/绑定/密钥/小组件等普通键同口径）。
  return readStoredJsonGuarded(s, key, fallback, localKeyShapeValidator(key, fallback)).value
}

// Tool permissions are a security boundary: a corrupt/unreadable policy list
// is not the same as no policy. Never silently switch to the default auto mode.
function readToolPoliciesStrict() {
  const s=store()
  if (!s) throw new Error('本地工具权限无法读取')
  const rowShape = rows => Array.isArray(rows) && rows.every(row => row && typeof row.person==='string' && !!row.person && typeof row.tool==='string' && !!row.tool && ['auto','ask','deny'].includes(row.mode))
  const raw=s.getItem(K.policies)
  if(raw===null)return []
  let rows
  try{rows=JSON.parse(raw)}catch{/* invalid JSON is not empty permission state */}
  if(!rowShape(rows)){
    const detail=preserveCorruptRawDetailed(s,K.policies,raw)
    const error=new Error('本地工具权限损坏，已停止工具调用；原文'+(detail.preserved?'已保留到 '+detail.backupKey:'保留失败（空间不足？）')+'，可在工具权限里确认修复重置，或从备份恢复')
    error.code='policy-corrupt';error.status=409;error.preserved=detail.preserved
    throw error
  }
  return rows
}
// 工具策略损坏修复入口（scan77 P2）：此前 GET/PUT 都被损坏堵死，
// 只能恢复备份/清存储。显式确认后：原文先保留到 .corrupt-backup
// （保留失败拒绝重置，不毁唯一原文），策略重置为空（回到默认
// 自动执行，确认文案明示），之后逐项改回询问/禁止。普通 PUT
// 仍 fail-closed，不因修复入口放宽。
function repairToolPolicies() {
  const s=store()
  if (!s) throw new Error('本地工具权限无法读取')
  const raw=s.getItem(K.policies)
  if (raw===null) return { repaired:false, note:'工具权限为空，未损坏' }
  let rows
  try{rows=JSON.parse(raw)}catch{rows=undefined}
  const rowShape = value => Array.isArray(value) && value.every(row => row && typeof row.person==='string' && !!row.person && typeof row.tool==='string' && !!row.tool && ['auto','ask','deny'].includes(row.mode))
  if (rowShape(rows)) return { repaired:false, note:'工具权限未损坏，无需修复' }
  const detail=preserveCorruptRawDetailed(s,K.policies,raw)
  if (!detail.preserved) {
    const error=new Error('工具权限原文无法保留（存储空间不足？），已拒绝重置以免毁掉唯一原文；请清理空间或从备份恢复')
    error.code='policy-corrupt-unpreserved';error.status=409
    throw error
  }
  writeJSON(K.policies, [])
  if (s.getItem(K.policies)!=='[]') throw new Error('工具权限重置后回读不一致，未修复')
  return { repaired:true, backupKey:detail.backupKey }
}
function writeJSON(key, value) {
  const s = store()
  if (!s) throw new Error('本地存储不可用（隐私模式？）')
  centralSet(s, key, JSON.stringify(value), {validate:localKeyShapeValidator(key, value)})
}

// ── Response 构造 ───────────────────────────────────────────────────────────
function json(status, body, headers) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', ...(headers || {}) },
  })
}

async function readBody(init) {
  const raw = init && init.body
  if (raw == null) return {}
  if (typeof raw === 'string') return JSON.parse(raw || '{}')
  if (typeof ArrayBuffer !== 'undefined' && raw instanceof ArrayBuffer) return JSON.parse(new TextDecoder().decode(raw) || '{}')
  if (typeof ArrayBuffer !== 'undefined' && ArrayBuffer.isView(raw)) return JSON.parse(new TextDecoder().decode(raw) || '{}')
  return JSON.parse(String(raw) || '{}')
}

const uuid = () => (typeof crypto !== 'undefined' && crypto.randomUUID ? crypto.randomUUID() : 'id-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 10))
const nowISO = () => new Date().toISOString()

// ── 附件：IndexedDB 字节 + objectURL 注册表 ─────────────────────────────────
const ATT_DB = 'ai-home-local-attachments'
const ATT_STORE = 'attachments'
// P2-5 元数据指纹：每条附件的段哈希（poly/multiplier/mime/长度）
// 随写入同事务落进 attachmentMeta 小表，指纹检查只读小表，
// 不再逐条把全部附件 data 从 IDB 读出反序列化。DB v1→v2 只
// 新增小表、附件行原样不动；存量附件首次指纹时逐条回填元数据
// （只读一次），之后增量。段哈希算法与旧全量顺序 mix 数学等价，
// 指纹值与旧版逐字一致，不误触发全量备份（兼容/迁移口径）。
// 元数据陈旧检测（rescan53 P2-3）：每行带 fpStamp 校验戳
// （由段哈希派生，随行同事务写），attachments 上建 fpStamp
// 索引；指纹扫描用 index key cursor 只读戳（不读 data 行）
// 与元数据 stamp 对照——绕过本模块同 id 覆盖行（旧版 App
// 行形状无戳、或戳与元数据不一致）即检出，只读该行重算
// 并回填元数据+行戳自愈。连戳一起原样复制只改 data 的
// 写入无从区分（须读 data 才能验），不在检测面内。
// DB 版本/降级：不再固定版本打开（旧口径 open(2) 撞上更高
// 版本库直接 VersionError，降级装旧包附件不可用）。先无版本
// 打开看现有库：结构齐全直接用（未来版本库降级到本版也能
// 读，行形状兼容时不丢数据）；已知旧版（≤v3）缺表/缺索引
// 才升级补齐（只加表/索引，附件行原样不动）；未来版本缺
// 索引不强行再升版，指纹退回逐行读验（慢但正确）。已升到
// v2/v3 的库旧版 App（固定 open(1)）仍打不开——IDB 版本
// 不能降，已发布旧代码改不了；数据未删，装回新版即恢复，
// 本版打开/升级失败一律明示「数据未删除」不冒充空库。
const ATT_META_STORE = 'attachmentMeta'
const ATT_STAMP_INDEX = 'fpStamp'
const ATT_DB_VERSION = 3
let attDbPromise = null
let attDbHandle = null
// id → blob: URL。展示时逐条懒加载，新上传即时注册。
const attUrls = new Map()

function attSchemaOk(db) {
  try {
    if (!db.objectStoreNames.contains(ATT_STORE) ||
        !db.objectStoreNames.contains(ATT_META_STORE)) return false
    const store = db.transaction(ATT_STORE, 'readonly').objectStore(ATT_STORE)
    return store.indexNames.contains(ATT_STAMP_INDEX)
  } catch { return false }
}
function trackAttDb(db) {
  attDbHandle = db
  // 其他窗口要升级时让路关连接，不把升级堵成 onblocked 死等；
  // 下次用时无版本重开（可能已是更高版本，结构齐全照常读）。
  db.onversionchange = () => { try { db.close() } catch { /* 忽略 */ }
    if (attDbHandle === db) { attDbHandle = null; attDbPromise = null } }
  return db
}
function openAttDbRaw(version) {
  return new Promise((resolve, reject) => {
    const req = version ? indexedDB.open(ATT_DB, version) : indexedDB.open(ATT_DB)
    let blocked = false
    req.onupgradeneeded = () => {
      const db = req.result
      if (!db.objectStoreNames.contains(ATT_STORE)) db.createObjectStore(ATT_STORE)
      if (!db.objectStoreNames.contains(ATT_META_STORE)) db.createObjectStore(ATT_META_STORE)
      const store = req.transaction.objectStore(ATT_STORE)
      if (!store.indexNames.contains(ATT_STAMP_INDEX))
        store.createIndex(ATT_STAMP_INDEX, 'fpStamp', { unique: false })
    }
    req.onsuccess = () => {
      if (blocked) { try { req.result.close() } catch { /* 忽略 */ } return }
      resolve(trackAttDb(req.result))
    }
    req.onerror = () => reject(req.error || new Error('附件库打开失败（附件数据未删除）'))
    // 升级被旧窗口连接挡住时明示失败可重试，不无限挂、不动数据。
    req.onblocked = () => { blocked = true
      reject(new Error('附件库升级被其他窗口占用，请关闭其他栖间窗口后重试（附件数据未删除）')) }
  })
}
async function openAttDbOnce() {
  if (typeof indexedDB === 'undefined') throw new Error('IndexedDB 不可用')
  const db = await openAttDbRaw()
  if (attSchemaOk(db)) return db
  if (db.version > ATT_DB_VERSION) return db // 未来版本库：原样用，缺索引走逐行验回退
  const target = db.version < ATT_DB_VERSION ? ATT_DB_VERSION : db.version + 1
  try { db.close() } catch { /* 忽略 */ }
  if (attDbHandle === db) attDbHandle = null
  try {
    return await openAttDbRaw(target)
  } catch (error) {
    // 竞态：另一窗口已升到更高版本，无版本重开原样用，不报 VersionError 砖死。
    if (error?.name === 'VersionError') return openAttDbRaw()
    throw error
  }
}
function openAttDb() {
  if (!attDbPromise) {
    attDbPromise = openAttDbOnce()
    // 失败后允许下次重试（不缓存 rejected promise）。
    attDbPromise.catch(() => { attDbPromise = null })
  }
  return attDbPromise
}
export async function __resetAttachmentDbForTests() {
  const pending = attDbPromise
  attDbPromise = null
  try { attDbHandle?.close() } catch { /* 忽略 */ }
  attDbHandle = null
  if (pending) { try { (await pending)?.close() } catch { /* 忽略 */ } }
}

function putAttachment(store, record) { return store.keyPath === null ? store.put(record, record.id) : store.put(record) }

function attTx(mode, run, { ordinaryWrite = false } = {}) {
  return openAttDb().then(db => new Promise((resolve, reject) => {
    // Recheck after opening IndexedDB: a restore may have started while awaiting it.
    if (ordinaryWrite) centralAssertNoLeftover(store(), '附件写入')
    const hasMeta = db.objectStoreNames.contains(ATT_META_STORE)
    const tx = db.transaction(hasMeta ? [ATT_STORE, ATT_META_STORE] : ATT_STORE, mode)
    const req = run(tx.objectStore(ATT_STORE), hasMeta ? tx.objectStore(ATT_META_STORE) : null)
    let result
    if (req) { req.onsuccess = () => { result = req.result } ; req.onerror = () => reject(req.error) }
    tx.oncomplete = () => resolve(result)
    tx.onerror = () => reject(tx.error)
    tx.onabort = () => reject(tx.error || new Error('附件事务中止'))
  }))
}

// 备份复用附件库本身；读取失败向调用方报告，不能生成缺附件的成功备份。
// fpStamp 是本机校验戳，不进备份（恢复时按内容重算）。
export async function exportLocalAttachments() {
  const rows = await attTx('readonly', store => store.getAll())
  return (rows || []).map(row => {
    if (!row || typeof row !== 'object' || !('fpStamp' in row)) return row
    const { fpStamp: _stamp, ...rest } = row
    return rest
  })
}
// 附件指纹（P2-5 元数据增量版）：段哈希在写入时算好落小表，
// 指纹只读元数据行（每条几十字节），总工作量随附件条数而非
// 总字节数；不再常驻附件 data 副本缓存。段哈希与旧顺序 mix
// 数学等价（h=33h+c 线性展开），指纹值与旧版逐字一致。
// 存量/外部写入缺元数据时只读缺失行回填（回填写前在同事务
// 复查元数据仍缺失，不覆盖并发恢复刚写入的新元数据）；多余
// 元数据（行已删）同事务复查行确不存在才清。扫描期间键集
// 变化重试一次，仍在变明示抛错，调用方据此不误跳过备份。
const attFpStats = { scans: 0, metaHits: 0, rowsRead: 0, backfilled: 0, staleMeta: 0 }
export function __attachmentFingerprintStatsForTests() { return { ...attFpStats } }
function pow33(n) {
  let result = 1, base = 33
  while (n > 0) {
    if (n & 1) result = Math.imul(result, base)
    base = Math.imul(base, base)
    n >>>= 1
  }
  return result
}
const attachmentStampFor = meta =>
  '1:' + meta.length + ':' + (meta.poly >>> 0).toString(36) + ':' +
  (meta.multiplier >>> 0).toString(36) + ':' + meta.mime
async function attachmentMetaFor(row) {
  const id = String(row.id || ''), mime = String(row.mime || '')
  const data = typeof row.data === 'string' ? row.data : ''
  const segment = id + ':' + mime + ':' + data.length + ':' + data + ';'
  const meta = { id, mime, length: data.length,
    poly: await hashTextChunked(segment, 0), multiplier: pow33(segment.length) }
  meta.stamp = attachmentStampFor(meta)
  return meta
}
// 元数据自洽校验：stamp 须与自身字段派生一致（poly 被改坏成
// 合法整数时 stamp 对不上，按陈旧读行自愈，不拿坏 poly 算指纹）。
const validAttachmentMeta = (meta, id) => !!meta && meta.id === id &&
  Number.isInteger(meta.poly) && Number.isInteger(meta.multiplier) &&
  Number.isSafeInteger(meta.length) && meta.length >= 0 && typeof meta.mime === 'string' &&
  meta.stamp === attachmentStampFor(meta)
// 行戳全表对照：index key cursor 只读戳与主键，不反序列化
// data 行。无索引（未来版本库）返回 null，调用方退回逐行验。
async function readAttachmentStamps() {
  const db = await openAttDb()
  if (!db.objectStoreNames.contains(ATT_STORE)) return null
  const tx = db.transaction(ATT_STORE, 'readonly')
  const store = tx.objectStore(ATT_STORE)
  if (!store.indexNames.contains(ATT_STAMP_INDEX)) return null
  return new Promise((resolve, reject) => {
    const stamps = new Map()
    const req = store.index(ATT_STAMP_INDEX).openKeyCursor()
    req.onsuccess = () => {
      const cursor = req.result
      if (!cursor) { resolve(stamps); return }
      stamps.set(cursor.primaryKey, cursor.key)
      cursor.continue()
    }
    req.onerror = () => reject(req.error)
    tx.onerror = () => reject(tx.error)
  })
}
// 行与元数据同事务写：meta 为 null 表示删元数据，逼下次指纹回填
// （回滚路径用，不在回滚时哈希大附件）。有 meta 时行带 fpStamp
// 同写，外部覆盖丢戳/戳不一致都会被指纹检出（P2-3）。
function putAttachmentWithMeta(store, metaStore, record, meta) {
  putAttachment(store, meta ? { ...record, fpStamp: meta.stamp } : record)
  if (!metaStore) return
  if (meta) metaStore.put(meta, record.id)
  else metaStore.delete(record.id)
}
// Last check at the authoritative byte-deletion endpoint, shared by private
// and group deletion. The caller already persisted the message removal; any
// remaining private/group/legacy/pending reference wins over physical cleanup.
function attachmentStillReferenced(id, durable, group) {
  const storage = store()
  if (assetIdsOfMessages(group?.messages,{includeBody:true}).has(id)) return true
  if (durable) {
    for (const conversations of Object.values(durable.conversations || {}))
      for (const conversation of conversations || [])
        if (assetIdsOfMessages(conversation.messages,{includeBody:true}).has(id)) return true
  } else {
    const refs = assetIdsOfStoredValues({
      conversations: readChatStorage('ai-home.conversations', storage),
      messages: readChatStorage('ai-home.messages', storage),
    })
    if (refs.has(id)) return true
  }
  // Old sidecar group records can coexist before a migration. They need not
  // be current to protect their media; don't use a corrupt/unknown row as a
  // reason to delete it.
  const sidecars = {}
  const relevantKey = key => key && (
    key.startsWith('ai-home.companionCircle.chat.v1.') ||
    key.startsWith('ai-home.widgetContext.') || key.startsWith('ai-home.phoneLayout.') ||
    key.startsWith('ai-home.sugarJar.v1.') ||
    ['ai-home.pendingSends.v1','ai-home.chatDrafts','ai-home.imageStickers','ai-home.study.v1','ai-home.miniPhone.v1','ai-home.candy.v1','ai-home.homeLife.v1','ai-home.chatNotebook.v1'].includes(key))
  // A stale LS copy must not overwrite a different IDB reference while scanning.
  for (const [key, value] of heavyLocalEntries()) if (relevantKey(key)) sidecars['idb:'+key] = value
  for (let i = 0; i < (storage?.length || 0); i++) {
    const key = storage.key(i)
    if (relevantKey(key)) sidecars['ls:'+key] = storage.getItem(key)
  }
  return assetIdsOfStoredValues(sidecars).has(id)
}
function deleteAttachmentWithMeta(store, metaStore, id) {
  store.delete(id)
  if (metaStore) metaStore.delete(id)
}
let attFpInflight = null
export function localAttachmentsFingerprint() {
  if (attFpInflight) return attFpInflight
  attFpInflight = localAttachmentsFingerprintOnce()
    .finally(() => { attFpInflight = null })
  return attFpInflight
}
async function localAttachmentsFingerprintOnce() {
  attFpStats.scans++
  for (let attempt = 0; attempt < 2; attempt++) {
    const keys = (await attTx('readonly', store => store.getAllKeys())) || []
    const metaRows = await attTx('readonly', (store, metaStore) =>
      metaStore ? metaStore.getAll() : null).catch(() => null)
    const metas = new Map()
    if (Array.isArray(metaRows)) for (const meta of metaRows)
      if (meta && typeof meta.id === 'string') metas.set(meta.id, meta)
    const keySet = new Set(keys)
    // 行戳对照（P2-3）：元数据自洽还不够，行戳须与元数据 stamp
    // 一致才算命中——外部同 id 覆盖行丢戳/换戳即陈旧，只读该行
    // 重算。无索引时 stamps=null，全部逐行验（慢但不拿陈旧冒充）。
    const stamps = await readAttachmentStamps().catch(() => null)
    const segments = new Map()
    const backfill = []
    for (const key of keys) {
      const meta = metas.get(key)
      if (validAttachmentMeta(meta, key) && stamps && stamps.get(key) === meta.stamp) {
        segments.set(key, meta); attFpStats.metaHits++
      } else if (meta) attFpStats.staleMeta++
    }
    // 缺/陈旧元数据的行才读 data（存量首次/外部写入），逐条算段哈希。
    for (const key of keys) {
      if (segments.has(key)) continue
      const row = await attTx('readonly', store => store.get(key))
      if (!row) continue // 并发删除：键集复查会触发重试/抛错
      attFpStats.rowsRead++
      const meta = await attachmentMetaFor(row)
      segments.set(key, meta)
      backfill.push({ meta, row })
    }
    const extraMetaIds = [...metas.keys()].filter(id => !keySet.has(id))
    let changedDuringBackfill = false
    if (backfill.length || extraMetaIds.length) {
      // 回填/清理同事务复查：行内容与刚哈希的快照逐字一致才写
      // 元数据+行戳（并发恢复已换行就不拿旧戳盖新行，整轮重试）；
      // 行已被并发重建就不清它的元数据。IDB readwrite 事务串行，
      // 复查与写入之间不会被另一写事务插入。
      await attTx('readwrite', (store, metaStore) => {
        for (const { meta, row } of backfill) {
          const get = store.get(meta.id)
          get.onsuccess = () => {
            const current = get.result
            if (!current) { changedDuringBackfill = true; return }
            const sameData = (typeof current.data === 'string' ? current.data : '') ===
              (typeof row.data === 'string' ? row.data : '')
            const sameMime = String(current.mime || '') === String(row.mime || '')
            if (!sameData || !sameMime) { changedDuringBackfill = true; return }
            if (current.fpStamp !== meta.stamp)
              putAttachment(store, { ...current, fpStamp: meta.stamp })
            if (metaStore) metaStore.put(meta, meta.id)
            attFpStats.backfilled++
          }
        }
        if (metaStore) for (const id of extraMetaIds) {
          const getKey = store.getKey(id)
          getKey.onsuccess = () => { if (getKey.result === undefined) metaStore.delete(id) }
        }
        return null
      }).catch(() => { /* 回填失败不影响本次指纹值，下次再补 */ })
    }
    if (changedDuringBackfill) {
      if (attempt === 1) throw new Error('附件库在指纹扫描期间持续变化')
      continue
    }
    const after = (await attTx('readonly', store => store.getAllKeys())) || []
    const sameKeys = keys.length === after.length && keys.every((key, i) => key === after[i])
    if (sameKeys && segments.size === keys.length) {
      let h = 5381
      for (const key of keys) {
        const entry = segments.get(key)
        h = (Math.imul(h, entry.multiplier) + entry.poly) >>> 0
      }
      return 'attachments:' + keys.length + ':' + (h >>> 0).toString(36)
    }
    if (attempt === 1) throw new Error('附件库在指纹扫描期间持续变化')
  }
}

// 原子合并：只改备份提供的 id，返回这些 id 的旧值供后续操作失败时回滚。
// 瘦身备份附件描述符：只读元数据行（id/mime/名/戳），字节入池时
// 按 id 单条读，不整库 getAll 进内存。戳变=内容变，池索引据此判重。
export async function listLocalAttachmentDescriptors(ids) {
  const db = await openAttDb()
  return new Promise((resolve, reject) => {
    const out = []
    const tx = db.transaction(ATT_STORE, 'readonly')
    const req = tx.objectStore(ATT_STORE).openCursor()
    req.onsuccess = () => {
      const cursor = req.result
      if (!cursor) return
      const row = cursor.value
      if (row && typeof row.id === 'string' && (!ids || ids.has(row.id)))
        out.push({
          id: row.id, name: row.name || row.id, mime: row.mime || 'application/octet-stream',
          createdAt: row.createdAt || row.created_at,
          // 字节数供图片池同名大小对账（截断池文件不算齐全）。
          size: Number(row.size) > 0 ? Number(row.size)
            : typeof row.data === 'string' ? Math.max(0, Math.floor(row.data.length * 3 / 4) - (row.data.endsWith('==') ? 2 : row.data.endsWith('=') ? 1 : 0)) : 0,
          stamp: row.fpStamp || '',
        })
      cursor.continue()
    }
    req.onerror = () => reject(req.error || new Error('附件库读取失败'))
    tx.oncomplete = () => resolve(out)
    tx.onabort = () => reject(tx.error || new Error('附件库读取失败'))
  })
}
export async function readLocalAttachmentBytes(id) {
  const row = await attTx('readonly', store => store.get(id))
  if (!row || typeof row.data !== 'string') throw new Error('附件原件缺失：' + id)
  return { bytes: b64ToBytes(row.data), mime: row.mime || 'application/octet-stream', name: row.name || id }
}
export async function applyLocalAttachments(records, {preserveExisting = false, replace = false, restoreBypass = false, keepIds = []} = {}) {
  // journal 禁写（rescan P1-4）：恢复自身传 restoreBypass。
  centralAssertNoLeftover(store(), '附件写入', {restoreBypass})
  if (!Array.isArray(records) || records.some(r => !r || !/^[0-9a-f-]{36}$/i.test(r.id) || typeof r.data !== 'string' || r.data.length > 32 * 1024 * 1024 || typeof r.mime !== 'string')) throw new Error('附件备份数据无效')
  if (new Set(records.map(r => r.id)).size !== records.length) throw new Error('附件备份包含重复编号')
  // 元数据在事务外分片算好（大附件不阻塞主线程），事务内与行
  // 同写；冲突 abort 时行与元数据一起回滚，不留陈旧元数据。
  const metas = new Map()
  for (const record of records) metas.set(record.id, await attachmentMetaFor(record))
  const db = await openAttDb()
  centralAssertNoLeftover(store(), '附件写入', {restoreBypass})
  return new Promise((resolve, reject) => {
    const hasMeta = db.objectStoreNames.contains(ATT_META_STORE)
    const tx = db.transaction(hasMeta ? [ATT_STORE, ATT_META_STORE] : ATT_STORE, 'readwrite')
    const store = tx.objectStore(ATT_STORE)
    const metaStore = hasMeta ? tx.objectStore(ATT_META_STORE) : null
    const previous = []
    let failure
    for (const record of records) {
      const get = store.get(record.id)
      get.onsuccess = () => {
        const existing = get.result
        if (preserveExisting && existing) {
          if (existing.data !== record.data || existing.mime !== record.mime) { failure = new Error('备份附件与现有附件冲突，未恢复'); tx.abort() }
          // 行已一致也要修元数据+行戳：存量陈旧/缺失元数据不能靠
          // 「行没变」继续冒充指纹（meta 按 record 算，行与
          // record 数据一致，写入即正确）。
          else {
            const meta = metas.get(record.id)
            if (existing.fpStamp !== meta.stamp)
              putAttachment(store, { ...existing, fpStamp: meta.stamp })
            if (metaStore) metaStore.put(meta, record.id)
          }
          return
        }
        previous.push({id:record.id, value:existing ?? null})
        putAttachmentWithMeta(store, metaStore, record, metas.get(record.id))
      }
    }
    if (replace) {
      // 回到那一天：备份里没有的附件删掉，旧值进 previous 供回滚。
      // 缺图附件（池里没这张）keepIds 本机已有保留不删（修16）。
      const incomingIds = new Set([...records.map(r => r.id), ...keepIds])
      const all = store.getAll()
      all.onsuccess = () => {
        for (const existing of all.result || []) {
          if (incomingIds.has(existing.id)) continue
          previous.push({id:existing.id, value:existing})
          deleteAttachmentWithMeta(store, metaStore, existing.id)
        }
      }
    }
    tx.oncomplete = () => resolve(previous)
    tx.onerror = () => reject(tx.error || new Error('附件恢复失败'))
    tx.onabort = () => reject(failure || tx.error || new Error('附件恢复失败'))
  })
}

export async function rollbackLocalAttachments(previous, { restoreBypass = false } = {}) {
  centralAssertNoLeftover(store(), '附件回滚', {restoreBypass})
  const db = await openAttDb()
  centralAssertNoLeftover(store(), '附件回滚', {restoreBypass})
  return new Promise((resolve, reject) => {
    const hasMeta = db.objectStoreNames.contains(ATT_META_STORE)
    const tx = db.transaction(hasMeta ? [ATT_STORE, ATT_META_STORE] : ATT_STORE, 'readwrite')
    const store = tx.objectStore(ATT_STORE)
    const metaStore = hasMeta ? tx.objectStore(ATT_META_STORE) : null
    for (const item of previous) {
      // 回滚不哈希大附件：恢复行时删元数据，下次指纹只读该行回填；
      // 删行时元数据同删，不留孤儿元数据冒充附件还在。
      if (item.value === null) deleteAttachmentWithMeta(store, metaStore, item.id)
      else putAttachmentWithMeta(store, metaStore, item.value, null)
    }
    tx.oncomplete = () => resolve()
    tx.onerror = () => reject(tx.error || new Error('附件回滚失败'))
    tx.onabort = () => reject(tx.error || new Error('附件回滚失败'))
  })
}

function b64ToBytes(b64) {
  const bin = atob(b64)
  const out = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i)
  return out
}



function makeAttUrl(rec) {
  try {
    const blob = new Blob([b64ToBytes(rec.data)], { type: rec.mime || 'application/octet-stream' })
    return URL.createObjectURL(blob)
  } catch { return '' }
}

// 附件懒加载：以前启动时 getAll() 把全部附件字节读进内存再逐个建
// objectURL，附件越多启动越重、内存越涨。现在只在某个附件真的被渲染时
// 按 id 单条读取，注册后广播事件让界面换上 blob: URL。
const attLoading = new Map()
export function ensureLocalAttachment(id) {
  if (!id || attUrls.has(id)) return Promise.resolve(attUrls.get(id) || '')
  if (typeof indexedDB === 'undefined') return Promise.resolve('')
  let task = attLoading.get(id)
  if (!task) {
    task = attTx('readonly', store_ => store_.get(id)).then(rec => {
      const url = rec ? makeAttUrl(rec) : ''
      if (url) {
        attUrls.set(id, url)
        try { globalThis.dispatchEvent?.(new Event('aihome:attachments-warm')) } catch { /* 非浏览器环境忽略 */ }
      }
      return url
    }).catch(() => '').finally(() => attLoading.delete(id))
    attLoading.set(id, task)
  }
  return task
}

// assetUrl() 在本地模式下用它把稳定引用换成 blob: URL；未命中先触发
// 单条懒加载并返回透明占位图，加载完成后界面靠 aihome:attachments-warm
// 重渲染换上 blob。绝不能原样返回 /api/attachments/<id>：<img> 会真的
// 发网络请求（本地模式没有后端，必然失败并污染控制台/网络错误）。
export const ATTACHMENT_PLACEHOLDER='data:image/gif;base64,R0lGODlhAQABAAAAACw='
export function localAttachmentUrl(preview) {
  const m = /^\/api\/attachments\/([^/?#]+)$/.exec(String(preview == null ? '' : preview))
  if (!m) return preview
  const id = decodeURIComponent(m[1])
  const hit = attUrls.get(id)
  if (hit) return hit
  void ensureLocalAttachment(id)
  return ATTACHMENT_PLACEHOLDER
}

// ── 本地记忆检索（镜像 server 端 searchMemoryIndex 的分词与打分语义）──────
const LEGACY_CONV_KEY = 'ai-home.conversations'

async function loadConversationsForSearch() {
  const durable=await readCompleteLargeChats()
  if(largeChatEnabled()&&!durable)throw Error('聊天专库未完整读取，检索未完成')
  if(durable)return durable.conversations
  // 优先读 App 每次变更都镜像的本机键（最新），再回退本地快照。
  try {
    const legacy = JSON.parse((store() && store().getItem(LEGACY_CONV_KEY)) || 'null')
    if (legacy && typeof legacy === 'object' && !Array.isArray(legacy)) return legacy
  } catch { /* 损坏则回退快照 */ }
  const snapshot = readLocalStateSync(store())
  return (snapshot && typeof snapshot.conversations === 'object' && snapshot.conversations) || {}
}

function toAssistantId(key) {
  return ({ '晏未晞': 'assistant-yanweixi', '言朔': 'assistant-yanshuo' }[key]) || key
}

async function searchLocalMemory({ person, query, exclude, limit = 5 }) {
  const words = String(query || '').trim().slice(0, 160).split(/[\s，。！？、,.!?；;：:（）()]+/).filter(x => x.length >= 2).slice(0, 8)
  if (!words.length) return []
  const terms = [...new Set(words.flatMap(w => {
    if (!/[㐀-鿿]/u.test(w) || w.length <= 4) return [w.slice(0, 50)]
    const segments = []
    for (let i = 0; i + 3 <= w.length && segments.length < 12; i += 2) segments.push(w.slice(i, i + 3))
    return segments
  }))].slice(0, 20)
  if (!terms.length) return []

  const convs = await loadConversationsForSearch()
  // 销毁抑制同口径：已销毁事实的改写版原文不经检索端点带回。
  let historyAllowed=null
  try{historyAllowed=createCoreHistoryFilter(readCoreState(person,store()))}catch{historyAllowed=null}
  const rows = []
  for (const rawKey of Object.keys(convs)) {
    if (toAssistantId(rawKey) !== person) continue
    const list = Array.isArray(convs[rawKey]) ? convs[rawKey] : []
    for (const conversation of list) {
      if (!conversation || isPrivateMemory(conversation) || !inMemoryPartition(conversation) || conversation.id === exclude || !Array.isArray(conversation.messages)) continue
      const title = conversation.messages.some(isPrivateMemory) ? '历史会话' : String(conversation.title || '未命名会话').slice(0, 120)
      conversation.messages.forEach((message, index) => {
        if (!message || message.nonFactual || isPrivateMemory(message) || (message.role !== 'user' && message.role !== 'assistant')) return
        if (historyAllowed && !historyAllowed(message)) return
        const content = typeof message.content === 'string' ? message.content.trim() : ''
        if (content.length < 2) return
        const normalized = content.toLowerCase()
        const position = terms.map(term=>normalized.indexOf(term.toLowerCase())).filter(index=>index>=0).sort((a,b)=>a-b)[0]
        if (position === undefined) return
        rows.push({ conversationId: conversation.id, title, messageIndex: index, role: message.role, content, position, ...(typeof message.at==='string'&&!message.pending&&!message.streaming&&!message.taskRunId?{at:message.at}:{}) })
      })
    }
  }
  // 后出现的会话/消息（更近）排前面；打分使用稳定排序保持该次序。
  rows.reverse()
  const scored = rows
    .map(r => ({ ...r, score: terms.reduce((n, t) => n + (r.content.toLowerCase().includes(t.toLowerCase()) ? 1 : 0), 0) }))
    .filter(r => r.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, Math.min(30, Math.max(1, limit * 6)))
  return scored
    .map(({position,...row}) => ({ ...row, content: row.content.slice(Math.max(0,position-160),Math.max(0,position-160)+700) }))
    .sort((a, b) => b.score - a.score)
    .slice(0, limit)
}

// ── 订阅聊天（本地模式）：走 Android 原生流式 HTTPS，绕开 CORS ───────────────
// ── /api/chat：直连 OpenAI 兼容接口（CORS 预检已实测放行）─────────────────
// 线路模式：前端显式配了多条线路时走共享执行器（主线路 → fallback）；
// 没有 routes 时下面这段老逻辑一个字都不变，老配置零影响。
async function handleRouteChat(b, init) {
  const result = await runRouteChat({
    routes: b.routes, timeEnabled: b.timeEnabled,
    body: b.body,
    timeZone: b.timeZone,
    signal: (init && init.signal) || null,
    fetchImpl: directModelFetch, subscriptionFetchImpl: subscriptionModelFetch,
  })
  if (!result.ok) return json(result.status || 502, { ...(result.responseText!==undefined?upstreamErrorBody(result.status,result.responseText):{error:result.error}), routeReport: result.report }, {'X-Route-Trace':routeTraceHeader(result.report)})
  const upstream = result.upstream
  const headers = new Headers(upstream.headers)
  headers.set('X-Route-Trace', routeTraceHeader(result.report))
  headers.set('X-Route-Used', String(result.routeId || ''))
  headers.set('X-Route-Label', encodeURIComponent(String(result.routeLabel || '')))
  // 成功即锁定线路：这里开始流式透传，正文写出后不会再回头换线重新生成。
  return new Response(upstream.body, { status: upstream.status, statusText: upstream.statusText, headers })
}

async function handleChat(init) {
  let b
  try { b = await readBody(init) } catch { return json(400, { error: '请求无效' }) }
  if (b.subscriptionProtocol) {
    if (!nativeHttpStreamAvailable()) return json(400, { error: '订阅聊天需要 App 原生网络桥，请连接服务器或使用 APK' })
    if (b.timeEnabled !== false && b.body) b.body.messages = injectTimeContext(b.body.messages, new Date(), b.timeZone)
    return subscriptionChatResponse(b, init, subscriptionModelFetch)
  }
  if (Array.isArray(b.routes) && b.routes.length) return handleRouteChat(b, init)
  if (b.providerProtocol) return handleRouteChat({...b,routes:[{routeId:'provider',label:'供应商',source:'api',endpoint:b.endpoint,chatUrl:b.chatUrl,providerProtocol:b.providerProtocol,apiKeys:readKeyCandidates(b),specExtras:normalizeSpecExtras(b.specExtras)}]},init)
  const raw = String(b.endpoint || '').trim().replace(/\/+$/, '')
  if (!raw) return json(400, { error: '请先填写 API 地址' })
  if (!/^https?:\/\//i.test(raw)) return json(400, { error: 'API 地址需以 http:// 或 https:// 开头' })
  // 多 KEY：候选队列（备用优先、主号兜底）由前端排好；遇到额度 / 鉴权 / 限流自动换下一把。
  const apiKeys = readKeyCandidates(b)
  if (!apiKeys.length) return json(400, { error: '请先填写 API Key' })
  const chatBody = b.body
  if (!chatBody || typeof chatBody !== 'object' || Array.isArray(chatBody)) return json(400, { error: '缺少请求体' })
  // 动态时间上下文：与服务端 /api/chat 完全同源（共享纯函数），每轮实时生成。
  if (b.timeEnabled !== false) chatBody.messages = injectTimeContext(chatBody.messages, new Date(), b.timeZone)
  const target = /^https?:\/\//i.test(String(b.chatUrl || ''))
    ? String(b.chatUrl).trim()
    : /\/chat\/completions$/.test(raw) ? raw : raw.endsWith('/v1') ? raw + '/chat/completions' : raw + '/v1/chat/completions'
  const fetchModel = b.accountType === 'subscription' ? subscriptionModelFetch : directModelFetch
  for (let i = 0; i < apiKeys.length; i++) {
    let upstream
    try {
      upstream = await fetchModel(target, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + apiKeys[i], ...(normalizeSpecExtras(b.specExtras)?.headers || {}) },
        body: JSON.stringify(applySpecExtras(chatBody, b.specExtras, 'openai')),
        redirect: 'error',
        signal: init && init.signal,
      })
    } catch (error) {
      if (init && init.signal && init.signal.aborted) throw error
      if (i + 1 < apiKeys.length) continue
      const msg = error && (error.name === 'TimeoutError' || error.name === 'AbortError') ? '请求被中断或超时' : (error && error.cause && error.cause.code) || (error && error.message) || '请求失败'
      return json(502, { error: '无法连接该接口：' + msg })
    }
    if (!upstream.ok) {
      const text = await readHttpErrorDetail(upstream)
      if (isRetryableKeyStatus(upstream.status) && i + 1 < apiKeys.length) continue
      return json(upstream.status, upstreamErrorBody(upstream.status,text,{secrets:apiKeys}))
    }
    // SSE / 流式响应原样透传给前端 reader（不缓冲）。
    return upstream
  }
  return json(502, { error: '所有 API Key 均未能完成请求' })
}

// ── /api/models：直连上游模型列表 ──────────────────────────────────────────
async function handleModels(init) {
  let b
  try { b = await readBody(init) } catch { return json(400, { error: '请求无效' }) }
  const fetchModel = b.accountType === 'subscription' ? subscriptionModelFetch : directModelFetch
  const raw = String(b.endpoint || '').trim().replace(/\/+$/, '')
  if (!raw) return json(400, { error: '请先填写 API 地址' })
  const apiKey = String(b.apiKey || '').trim()
  if (!apiKey) return json(400, { error: '请先填写 API Key' })
  if (!/^https?:\/\//i.test(raw)) return json(400, { error: 'API 地址需以 http:// 或 https:// 开头' })
  const customModelsUrl = String(b.modelsUrl || '').trim()
  const target = /^https?:\/\//i.test(customModelsUrl)
    ? customModelsUrl
    : b.accountType !== 'subscription' && b.providerProtocol === 'gemini' ? raw.replace(/\/models$/,'') + '/models' : /\/v1$/.test(raw) ? raw + '/models' : raw + '/v1/models'
  try {
    const models = await fetchProviderModels({target,apiKey,protocol:b.accountType === 'subscription' ? '' : b.providerProtocol,fetchImpl:fetchModel,signal:AbortSignal.timeout(15000)})
    return json(200, { models })
  } catch (error) {
    if(error?.problem)return json(error.status,error.problem)
    const msg = error && (error.name === 'TimeoutError' || error.name === 'AbortError') ? '请求上游超时' : (error && error.cause && error.cause.code) || (error && error.message) || '请求失败'
    return json(502, { error: '无法连接该接口：' + msg })
  }
}

// ── 本地 MCP 客户端：JSON-RPC over Streamable HTTP ─────────────────────────
// WebView 里直接 fetch 会被远端 CORS 拦，所以优先走 Android 原生桥 AiHomeSystem.httpPost；
// 浏览器里退回 fetch（能否连通取决于对方是否允许跨域）。
async function mcpHttp(url, headers, body, signal) {
  // abort 透传到底层（P1-26）：按停即取消在途请求，不再后台跑满
  // 30 秒把写操作落到外部服务；已发出的请求不可撤，见调用方明示。
  signal?.throwIfAborted()
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), 30000)
  // 老 WebView 没有 AbortSignal.any：用 linkAbortSignals 组合，abort
  // 透传语义不变，不让 MCP 调用在发请求前就抛 TypeError 变 502。
  const linked = signal ? linkAbortSignals([controller.signal, signal]) : null
  try {
    const res = await directModelFetch(url, {method:'POST', headers, body, signal:linked ? linked.signal : controller.signal})
    const hs = Object.fromEntries(res.headers.entries())
    return {status:res.status, headers:hs, body:await res.text()}
  } finally {
    clearTimeout(timer)
    linked?.dispose()
  }
}

function mcpParse(text) {
  const raw = String(text || '').trim()
  if (!raw) return null
  if (raw.startsWith('{')) { try { return JSON.parse(raw) } catch { /* 继续按 SSE 解 */ } }
  for (const line of raw.split(/\r?\n/)) {
    const m = line.match(/^data:\s*(.+)$/)
    if (!m) continue
    const data = m[1].trim()
    if (!data || data === '[DONE]') continue
    try { return JSON.parse(data) } catch { /* 下一条 */ }
  }
  return null
}

async function mcpRpc(url, token, payload, sessionId, customHeaders = {}, signal) {
  const headers = new Headers({ 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' })
  if (token) headers.set('Authorization', 'Bearer ' + token)
  for (const [key,value] of Object.entries(normalizeMcpHeaders(customHeaders))) headers.set(key,value)
  if (sessionId) headers.set('mcp-session-id', sessionId)
  const res = await mcpHttp(url, headers, JSON.stringify(payload), signal)
  if (res.status < 200 || res.status >= 300) throw new Error('MCP HTTP '+res.status)
  const sid = (res.headers && (res.headers['mcp-session-id'] || res.headers['Mcp-Session-Id'])) || ''
  return { res, sid, data: mcpParse(res.body) }
}

async function mcpOpen(url, token, customHeaders) {
  const init = await mcpRpc(url, token, { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'ai-home', version: '0.1.0' } } }, undefined, customHeaders)
  if (init.data && init.data.error) throw new Error(init.data.error.message || 'MCP 初始化失败')
  if (!init.data?.result) throw new Error('MCP 初始化响应无效')
  const sid = init.sid
  await mcpRpc(url, token, { jsonrpc: '2.0', method: 'notifications/initialized' }, sid, customHeaders)
  return sid
}

const publicMcpConnection = row => {
  if (!row || typeof row !== 'object') return row
  const { token, headers, assistantTokens: _assistantTokens, ...rest } = row
  // 只露有没有 token / 请求头名字，值永不进列表响应。
  return { ...rest, hasToken: !!token, headerNames: headers && typeof headers === 'object' ? Object.keys(headers) : [] }
}
const localMcpPool = createMcpConnectionPool({
  createClient: async ({url, token, headers, provider}) => {
    if (provider === 'notion') return createNotionMcpClient()
    if (provider === 'gmail') return createGmailMcpClient()
    if (provider === 'douyin') return createDouyinMcpClient()
    const sid = await mcpOpen(url, token, headers)
    let nextId = 2
    return {client: {
      async rpc(method, params, signal) {
        signal?.throwIfAborted()
        const out = await mcpRpc(url, token, {jsonrpc:'2.0', id:nextId++, method, params}, sid, headers, signal)
        if (out.data?.error) throw new Error(out.data.error.message || 'MCP 请求失败')
        if (!out.data || !Object.hasOwn(out.data,'result')) throw new Error('MCP 响应无效')
        return out.data.result
      },
      async close() { /* 本地 HTTP 会话不持有 socket；失效后重新初始化 */ }
    }}
  }
})
async function mcpTools(url, token, id = 'test:'+url, headers = {}, signal, provider) {
  const tools = await localMcpPool.use(id, JSON.stringify([url,token,headers,provider]), {url,token,headers,provider}, client =>
    listMcpToolCatalog(params=>client.rpc('tools/list',params,signal),{signal}))
  if (provider === 'notion') return tools.filter(tool => isNotionAllowedTool(tool.name))
  if (provider === 'gmail') return tools.filter(tool => isGmailAllowedTool(tool.name))
  if (provider === 'douyin') return tools.filter(tool => isDouyinAllowedTool(tool.name))
  return tools
}

// 本地 SSE 与看板共享同一事件源；关闭流时取消订阅及心跳。
function localAgentEventStream() {
  let timer = null
  let unsubscribe = () => {}
  const encoder = new TextEncoder()
  const stream = new ReadableStream({
    start(controller) {
      const send = text => { try { controller.enqueue(encoder.encode(text)) } catch { /* stream closed */ } }
      send(': ping\n\n')
      unsubscribe = subscribeLocalAgentEvents(event => send(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`))
      timer = setInterval(() => send(': ping\n\n'), 25000)
    },
    cancel() { if (timer) clearInterval(timer); unsubscribe() },
  })
  return new Response(stream, {
    status: 200,
    headers: { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-cache, no-store', 'X-Accel-Buffering': 'no' },
  })
}

// ── 路由分发 ────────────────────────────────────────────────────────────────
// 入口：apiBase.mjs 在 local 模式把所有 /api/* 请求转发到这里。
// 任何未捕获异常都收敛成 500 JSON，绝不让请求裸奔失败。
export async function localHandle(path, init) {
  const method = String((init && init.method) || 'GET').toUpperCase()
  const url = new URL(String(path), 'http://local.invalid')
  const p = url.pathname
  const q = url.searchParams
  try {
    // ── 会话：本地模式恒为已登录（没有密码门、没有云端凭证） ──
    if (p === '/api/session' && method === 'GET') return json(200, { authenticated: true })
    if (p === '/api/login' && method === 'POST') return json(200, { authenticated: true, token: 'local' })
    if (p === '/api/logout' && method === 'POST') return json(200, { ok: true })

    // ── API Key ──
    if (p === '/api/keys' && method === 'GET') return json(200, { keys: readJSON(K.keys, {}) })
    if (p === '/api/keys' && method === 'PUT') {
      const b = await readBody(init)
      const person = String(b.person || '')
      if (!person) return json(400, { error: '人物身份无效' })
      const apiKey = String(b.apiKey || '').trim()
      const keys = readJSON(K.keys, {})
      if (apiKey.length > 8192) return json(400, { error: 'API Key 长度超出限制' })
      if (!apiKey) { delete keys[person] } else { keys[person] = apiKey }
      try { writeJSON(K.keys, keys) } catch { return json(500, { error: '本地存储写入失败' }) }
      return json(200, { ok: true, saved: !!apiKey })
    }

    const subscriptionOperation = subscriptionOperations.get(p)
    if (method === 'POST' && subscriptionOperation) {
      let body
      try { body = await readBody(init) } catch { return json(400, { error: '订阅请求无效' }) }
      const { status, data } = await subscriptionOperation(body, subscriptionModelFetch)
      return json(status, data)
    }

    // ── 模型列表（直连上游） ──
    if (p === '/api/models' && method === 'POST') return handleModels(init)

    // ── 聊天（直连上游 + 时间注入 + 流式透传） ──
    if (p === '/api/chat' && method === 'POST') return handleChat(init)

    // ── 状态快照 ──
    if (p === '/api/state' && method === 'GET') {
      await warmupLargeChats()
      // 冷热分离：先预热/自动迁移旧 localStorage 快照（失败时旧数据只读
      // 兜底并带回 stateStorageError 供界面提示重试，绝不丢数据）。
      const localState = await readLocalState(store())
      markStateReadDelivered()
      if (!localState.error) {
        try {
          const converged = convergeLocalMemorySnapshot(localState.state, store())
          if (converged !== localState.state) {
            // 唯一源写入并回读通过，才借已有快照写入事务收掉重复投影。
            await writeLocalState(largeChatEnabled()&&currentLargeChats()?stripChatSnapshot(converged):converged, store())
            localState.state = converged
          }
        } catch (error) {
          // 本地旧快照可能含唯一存量/损坏行。保留它并明示，绝不空覆盖。
          localState.error = '记忆快照收口未完成，原数据保留：' + String(error?.message || error)
        }
      }
      // 大聊天模式下会话已由 largeChatStore 直接装进 App 内存，启动路径
      // 带 settingsOnly=1 时只回设置部分，避免整包历史再走一次全量
      // stringify+parse 往返（启动卡死的主因之一）；applySnapshot 无
      // conversations 时保留现有会话。不带参数时保持与云端同构的完整
      // 快照契约（备份/恢复等调用方依赖它）。缓存缺失时走完整快照兜底。
      if (q.get('settingsOnly')==='1' && largeChatEnabled() && currentLargeChats()) {
        // 聊天不走启动往返；已有镜像键的大字段（记忆条目/世界书等）
        // App 初始 state 已同步读过，省略往返；镜像缺失的字段仍返回
        // 供 applySnapshot 水合（见 stripMirroredHeavyFields）。
        const settings = stripMirroredHeavyFields(stripChatSnapshot(localState.state), store())
        return json(200, { state: settings, chatStorage: 'indexed', stateStorage: 'indexed', ...(localState.error ? { stateStorageError: localState.error } : {}), updatedAt: (store() && store().getItem(K.stateUpdatedAt)) || null })
      }
      const complete=await readCompleteLargeChats()
      if(largeChatEnabled()&&!complete)throw Error('聊天专库未完整读取，快照导出已中止')
      const state=complete?{...stripChatSnapshot(localState.state||{}),conversations:complete.conversations,activeConversationIds:complete.activeConversationIds,messages:pickActiveMessagesFromSnapshot(complete.conversations,complete.activeConversationIds)}:localState.state
      return json(200, { state, stateStorage: 'indexed', ...(localState.error ? { stateStorageError: localState.error } : {}), updatedAt: (store() && store().getItem(K.stateUpdatedAt)) || null })
    }
    if (p === '/api/state' && method === 'PUT') {
      const b = await readBody(init)
      if (!b.state || typeof b.state !== 'object' || Array.isArray(b.state)) return json(400, { error: 'state 格式无效' })
      const snapshot=stripChatSnapshot(b.state) // 快照聊天字段删写路：聊天只写专库
      try { JSON.stringify(snapshot) } catch { return json(400, { error: 'state 无法序列化' }) }
      // 大字段进 IndexedDB、轻字段进 localStorage（idbStateStore 冷热
      // 分离），解除旧 4.5MB 上限；写失败已在 store 内回滚上一代。
      try {
        // 防直接 PUT 跳过启动迁移：已有轻快照可能持有唯一记忆，双方
        // 都先读回合并再剔投影。恢复本身仍走 backupRestore 唯一事务。
        const oldRaw = store()?.getItem(K.state)
        if(oldRaw)convergeLocalMemorySnapshot(JSON.parse(oldRaw),store())
        const nextState=convergeLocalMemorySnapshot(snapshot,store())
        // lightOnly：App 确认大字段未变、只发轻字段时跳过大字段整包重写。
        const saved = await writeLocalState(nextState, store(), { heavyUnchanged: b.lightOnly === true })
        return json(200, { ok: true, updatedAt: saved.updatedAt, stateStorage: saved.storage })
      } catch (error) {
        if (error?.code === 'STATE_TOO_LARGE') return json(413, { error: error.message })
        const quota = error && (error.name === 'QuotaExceededError' || /quota/i.test(String(error.message || error)))
        return json(quota ? 413 : 500, { error: quota ? '本地存储空间不足，保存失败。请清理旧聊天或附件后重试。' : '本地保存失败：' + (error && error.message) })
      }
    }

    // ── 记忆检索（本机会话关键词检索） ──
    if (p === '/api/memory/search' && method === 'GET') {
      const person = q.get('person') || ''
      const query = (q.get('q') || '').trim()
      const exclude = q.get('exclude') || ''
      if (!/^assistant-[a-zA-Z0-9-]{4,}$/.test(person)) return json(400, { error: '无效人物' })
      if (query.length < 2 || query.length > 160) return json(400, { error: '搜索内容长度应为 2 至 160 字' })
      return json(200, { results: await searchLocalMemory({ person, query, exclude, limit: 5 }) })
    }

    // ── Latent 一次性导入（harvest）：只读工具拼凑取回云端内容。
    // people 以连接存量 assistantTokens 为准，不硬编码助手 id；
    // 拼凑检索可能不全：complete 只在导出工具过完整性判据
    // （分页/截断/总数核对，判不准不完整）时为 true，只作提示；
    // 前端永不据此自动删连接，导入落盘后一律经用户二次确认
    // 才删连接。
    // 0 条/空文本不算成功：整体 0 条直接失败不删连接。
    if (p === '/api/memory/latent-import' && method === 'POST') {
      const row = readMcpCatalog().find(c => c.provider === 'latent')
      if (!row) return json(404, { error: '没有 Latent 连接可导入' })
      const connectionPeople = Object.entries(row.assistantTokens || {})
        .filter(([, token]) => typeof token === 'string' && token.trim()).map(([person]) => person)
      if (!connectionPeople.length)
        return json(502, { error: 'Latent 连接里没有任何助手的 token，导入未完成，连接未删除' })
      const people = {}
      const incompleteReasons = []
      // 有效内容按解析出的真实条数算：噪声行（No memories found/
      // 标题/截断提示）与空文本解析 0 条，不绕过 0 条守卫。
      const meaningfulText = value => parseLatentHarvest([value]).length > 0
      try {
        for (const person of connectionPeople) {
          const token = row.assistantTokens[person].trim()
          const headers = { 'X-Qijian-Assistant': person }
          const poolId = row.id + ':' + person
          const tools = await mcpTools(row.url, token, poolId, headers, init?.signal, 'latent')
          const byName = new Map(tools.map(t => [t.name, t]))
          const call = async (name, args) => {
            const raw = await localMcpPool.use(poolId, JSON.stringify([row.url, token, headers, 'latent']),
              { url: row.url, token, headers, provider: 'latent' },
              client => client.rpc('tools/call', { name, arguments: args }, init?.signal))
            return interceptDestroyedResult(raw, readDestroyedIntercept(person, store())).result
          }
          const results = []
          const stats = { tools: [...byName.keys()], calls: 0, emptyCalls: 0, failures: [], exportTool: '' }
          const harvest = async (name, args, mark) => {
            stats.calls++
            const raw = await call(name, args)
            if (!meaningfulText(raw)) stats.emptyCalls++
            results.push({ _qijianHarvest: mark, result: raw })
            return raw
          }
          // 全量导出工具（若服务端提供）也要过完整性判据：分页/
          // 截断/总数对不上/判不准一律不完整；判据通过也只作
          // 提示，前端一律二次确认，绝不自动删连接。
          const exportName = ['latent_export','latent_list_all','latent_list','latent_dump','latent_backup'].find(n => byName.has(n))
          if (exportName) {
            try {
              const raw = await harvest(exportName, {}, { tool: exportName, export: true })
              const assessed = assessLatentExport(raw)
              stats.exportAssessment = assessed
              if (assessed.complete) stats.exportTool = exportName
              else stats.exportIncomplete = assessed.reasons
            }
            catch (error) { stats.failures.push(exportName + ': ' + (error.message || '失败')) }
          }
          if (byName.has('latent_session_start')) {
            try { await harvest('latent_session_start', {}, { tool: 'latent_session_start' }) }
            catch {
              try { await harvest('latent_session_start', { context: 'private' }, { tool: 'latent_session_start' }) }
              catch (error) { stats.failures.push('latent_session_start: ' + (error.message || '失败')) }
            }
          } else stats.failures.push('缺少 latent_session_start 工具')
          if (byName.has('latent_search')) {
            const props = byName.get('latent_search').inputSchema?.properties || {}
            const queryKey = ['query','q','text','keyword'].find(k => props[k]) || 'query'
            for (const query of ['用户 偏好 习惯', '重要 事实 约定', '未完成 待办 线索', '关系 称呼 身份', '最近 发生 计划', '私密 亲密']) {
              const args = { [queryKey]: query }
              if (props.limit) args.limit = 50
              if (props.context) args.context = 'private'
              // 私密查询的结果标 L3：纯文本行无等级字段，不标会漏进群聊
              await harvest('latent_search', args, { tool: 'latent_search', query, level: /私密|亲密/.test(query) ? 'L3' : 'L1' })
            }
          } else stats.failures.push('缺少 latent_search 工具')
          if (byName.has('latent_passive_recall')) {
            const props = byName.get('latent_passive_recall').inputSchema?.properties || {}
            const args = {}
            if (props.query) args.query = '全部记忆'
            if (props.limit) args.limit = 50
            if (props.context) args.context = 'private'
            try { await harvest('latent_passive_recall', args, { tool: 'latent_passive_recall' }) }
            catch (error) { stats.failures.push('latent_passive_recall: ' + (error.message || '失败')) }
          }
          const meaningful = results.filter(r => meaningfulText(r.result)).length
          stats.meaningfulResults = meaningful
          if (!meaningful) incompleteReasons.push(person + ' 本次取回 0 条有效内容')
          if (stats.failures.length) incompleteReasons.push(person + ' 部分工具失败：' + stats.failures.join('；'))
          if (stats.exportIncomplete?.length) incompleteReasons.push(person + ' 导出不完整：' + stats.exportIncomplete.join('；'))
          else if (!stats.exportTool) incompleteReasons.push(person + ' 只能拼凑检索（session_start+关键词搜索），无法证明云端全量已取回')
          people[person] = { results, stats }
        }
      } catch (error) {
        return json(502, { error: 'Latent 一次性导入失败，连接未删除，可重试：' + (error.message || '导入失败') })
      }
      const totalMeaningful = Object.values(people).reduce((sum, p) => sum + (p.stats.meaningfulResults || 0), 0)
      if (!totalMeaningful)
        return json(502, { error: 'Latent 本次取回 0 条有效内容（空文本不算导入成功），连接未删除，可重试或放弃内容删除连接', people, connectionPeople, complete: false, incompleteReasons })
      const complete = incompleteReasons.length === 0
      return json(200, { people, connectionPeople, complete, incompleteReasons })
    }

    // ── 记账单 ──
    // ── 联网搜索：原生网络绕过 CORS，Bing 主源多源兜底（webSearch.mjs 共用逻辑）──
    if (p === '/api/web/search' && method === 'GET') {
      const query = String(q.get('q') || '').trim().slice(0, 200)
      if (!query) return json(400, { error: '搜索词不能为空' })
      try {
        const data = await runWebSearch(query, directModelFetch)
        return json(200, data)
      } catch (error) {
        return json(502, { error: error?.message || '搜索失败', attempts: error?.attempts || [] })
      }
    }

    // ── AI 自主网页阅读：只读公开网、不带登录态，跳转逐跳校验。
    // 新桥走独立 publicWeb 通道（PublicWebNetwork：校验过的解析地址
    // 就是实际连接地址，3xx 交回 JS 逐跳）；旧桥退回 modelHttpPublic
    // + JS 逐跳解析校验（解析失败 fail-closed，桥连接前再查收 TOCTOU）。
    // 桌面/无解析通道时只靠字面地址+重定向复检，不假装已做解析校验。
    if (p === '/api/web/read' && method === 'POST') {
      const body = await readBody(init).catch(() => null)
      const url = String(body?.url || '').trim()
      if (!url) return json(400, { error: '缺少网页 URL' })
      try {
        const data = await readWebPage(url, { offset: Number(body.offset) || 0, limit: Number(body.limit) || 6000,
          path: String(body.path || ''), ref: String(body.ref || ''),
          fetchImpl: publicWebFetchAvailable() ? publicWebFetch : directModelFetch, signal: init?.signal,
          ...(nativeResolveHostAvailable() ? { resolveHost: resolveHostNative } : {}) })
        return json(200, data)
      } catch (error) {
        return json(502, { error: error?.message || '网页读取失败' })
      }
    }

    // ── 房间小组件：长期保存，只有用户手动删除 ──────────────────────────────
    if (p === '/api/widgets' && method === 'GET') {
      const person = q.get('person') || ''
      const all = readJSON(K.widgets, [])
      return json(200, { widgets: (Array.isArray(all) ? all : []).filter(w => w && w.person === person && w.type !== 'ledger') })
    }
    if (p === '/api/widgets' && method === 'POST') {
      const body = await readBody(init).catch(() => null)
      if (!body || !body.person) return json(400, { error: '缺少人物' })
      if (body.type === 'ledger') return json(400, {error:'该小组件已停用'})
      const type = WIDGET_TYPES.includes(body.type) ? body.type : 'note'
      const now = new Date().toISOString()
      const widget = {
        id: (globalThis.crypto && crypto.randomUUID) ? crypto.randomUUID() : 'w-' + Date.now().toString(36),
        person: String(body.person),
        type,
        title: String(body.title || WIDGET_TITLES[type] || '小组件').slice(0, 60),
        config: normalizeConfig(type, body.config || defaultConfig(type)),
        createdAt: now,
        updatedAt: now,
      }
      writeJSON(K.widgets, [...readJSON(K.widgets, []), widget])
      return json(201, { widget })
    }
    const widgetMatch = /^\/api\/widgets\/([^/]+)$/.exec(p)
    if (widgetMatch && method === 'PATCH') {
      const body = await readBody(init).catch(() => null)
      if (!body || !body.person) return json(400, { error: '缺少人物' })
      const all = readJSON(K.widgets, [])
      const index = all.findIndex(w => w && w.id === widgetMatch[1] && w.person === body.person)
      if (index < 0) return json(404, { error: '小组件不存在' })
      const current = all[index]
      if (current.type === 'ledger') return json(404, {error:'小组件不存在'})
      const next = {
        ...current,
        title: body.title != null ? String(body.title).slice(0, 60) || current.title : current.title,
        config: body.config != null ? normalizeConfig(current.type, body.config) : current.config,
        updatedAt: new Date().toISOString(),
      }
      all[index] = next
      writeJSON(K.widgets, all)
      return json(200, { widget: next })
    }
    if (widgetMatch && method === 'DELETE') {
      const body = await readBody(init).catch(() => null)
      if (!body || !body.person) return json(400, { error: '缺少人物' })
      const all = readJSON(K.widgets, [])
      writeJSON(K.widgets, all.filter(w => !(w && w.id === widgetMatch[1] && w.person === body.person && w.type !== 'ledger')))
      return json(200, { ok: true })
    }

    // ── 工具调用日志（聊天卡片 + 看板共用） ──
    if (p === '/api/tool-logs' && method === 'GET') {
      const all = readJSON(K.toolLogs, [])
      const person = q.get('person') || ''
      const source = q.get('source') || ''
      const status = q.get('status') || ''
      const conversationId = q.get('conversationId') || ''
      const limit = Math.min(500, Math.max(1, Number(q.get('limit')) || 200))
      const logs = all
        .filter(r => r && (!person || r.person === person) && (!source || r.source === source) && (!status || r.status === status) && (!conversationId || r.conversationId === conversationId))
        .slice(0, limit)
      return json(200, { logs })
    }
    if (p === '/api/tool-logs' && method === 'POST') {
      const b = await readBody(init)
      const eventId = String(b.eventId || '')
      const all = readJSON(K.toolLogs, [])
      // 幂等：同一 eventId 重复发布返回既有记录（与服务端一致，绝不产生第二行）。
      if (eventId) {
        const existing = all.find(r => r && r.eventId === eventId)
        if (existing) return json(201, { id: existing.id })
      }
      const record = {
        id: uuid(),
        person: String(b.person || ''), source: String(b.source || 'mcp'),
        toolName: String(b.toolName || ''), serverName: String(b.serverName || ''),
        arguments: b.arguments === undefined ? null : b.arguments,
        status: String(b.status || 'queued'),
        eventId, runId: String(b.runId || ''), conversationId: String(b.conversationId || ''),
        messageId: String(b.messageId || ''),
        startedAt: nowISO(),
      }
      all.unshift(record)
      try { writeJSON(K.toolLogs, all.slice(0, MAX_TOOL_LOGS)) } catch { return json(500, { error: '本地存储写入失败' }) }
      return json(201, { id: record.id })
    }
    const toolLogPut = p.match(/^\/api\/tool-logs\/([0-9a-f-]{36})$/)
    if (toolLogPut && method === 'PUT') {
      const b = await readBody(init)
      const all = readJSON(K.toolLogs, [])
      const record = all.find(r => r && r.id === toolLogPut[1])
      if (!record) return json(404, { error: '记录不存在' })
      if (b.status) record.status = String(b.status)
      if (b.resultSummary !== undefined) record.resultSummary = b.resultSummary
      if (b.errorMessage !== undefined) record.errorMessage = b.errorMessage
      if (b.errorCode !== undefined) record.errorCode = b.errorCode
      record.finishedAt = nowISO()
      try { record.durationMs = Math.max(0, Date.parse(record.finishedAt) - Date.parse(record.startedAt || record.finishedAt)) } catch { record.durationMs = 0 }
      try { writeJSON(K.toolLogs, all) } catch { return json(500, { error: '本地存储写入失败' }) }
      return json(200, { ok: true })
    }

    // ── MCP 配置（本地目录与助手绑定；连接与执行由本地连接池处理） ──
    if (p === '/api/mcp/test' && method === 'POST') {
      try {
        const b = await readBody(init)
        const url = String(b.url || '').trim()
        if (!/^https?:\/\//i.test(url)) return json(400, { ok: false, error: '主机地址需以 http:// 或 https:// 开头（与添加服务同一口径）' })
        const tools = await mcpTools(url, String(b.token || '').trim(), undefined, normalizeMcpHeaders(b.headers))
        return json(200, { ok: true, count: tools.length })
      } catch (e) { return json(502, { ok: false, error: e.message || '连接失败' }) }
    }
    // Migrate legacy per-person copies into a shared service catalog once.
    function readMcpCatalog() {
      const rows = readJSON(K.mcp, [])
      if (!rows.some(c => c && c.person)) return rows
      const bindings = readJSON(K.mcpBindings, {})
      const catalog = []
      const bySignature = new Map()
      const aliases = new Map()
      for (const row of rows) {
        if (!row) continue
        if (!row.person) {
          catalog.push(row)
          continue
        }
        const { person, ...service } = row
        const signature = mcpMigrationKey(row, [row.token ?? '', row.headers ?? {}])
        let id = bySignature.get(signature)
        if (!id) {
          id = row.id
          bySignature.set(signature, id)
          catalog.push(service)
        }
        aliases.set(row.id, id)
        bindings[person] = [...(bindings[person] || []), id]
      }
      for (const person of Object.keys(bindings)) {
        bindings[person] = [...new Set(bindings[person].map(id => aliases.get(id) ?? id))]
      }
      writeJSON(K.mcpBindings, bindings)
      writeJSON(K.mcp, catalog)
      return catalog
    }
    if (p === '/api/mcp' && method === 'GET') {
      return json(200, { connections: readMcpCatalog().map(row => publicMcpConnection(row)) })
    }
    if (p === '/api/mcp/bindings' && method === 'GET') {
      const person = q.get('person') || ''
      if (!person) return json(400, { error: '必须指定助手' })
      // 停用不丢绑定：目录里还在的服务（含已停用）绑定都保留，挂载侧
      // 再按 enabled 过滤；重新启用不用重绑。
      const valid = new Set(readMcpCatalog().map(c => c.id))
      return json(200, { connectionIds: (readJSON(K.mcpBindings, {})[person] || []).filter(id => valid.has(id)) })
    }
    if (p === '/api/mcp/bindings' && method === 'PUT') {
      const body = await readBody(init)
      const person = String(body.person || '')
      if (!person || !Array.isArray(body.connectionIds)) return json(400, { error: '助手和绑定列表无效' })
      const valid = new Set(readMcpCatalog().map(c => c.id))
      const connectionIds = [...new Set(body.connectionIds.filter(id => typeof id === 'string' && valid.has(id)))]
      const bindings = readJSON(K.mcpBindings, {})
      bindings[person] = connectionIds
      try { writeJSON(K.mcpBindings, bindings) } catch { return json(500, { error: '本地绑定保存失败' }) }
      return json(200, { connectionIds })
    }
    if (p === '/api/mcp/notion' && method === 'POST') {
      if (!notionLinked()) return json(409, {error:'Notion 尚未完成授权'})
      const all = readMcpCatalog()
      const previous = all.find(row => row.provider === 'notion')
      if (!previous && all.length >= 200) return json(507, {error:'本机 MCP 服务已达容量上限'})
      const connection = {id:previous?.id || uuid(), name:'Notion', url:NOTION_MCP_URL, transport:'httpStream',
        provider:'notion', enabled:previous?.enabled !== false, updated_at:nowISO()}
      try {
        writeJSON(K.mcp, [connection,...all.filter(row => row.provider !== 'notion')])
        if (previous) await localMcpPool.drop(previous.id)
        return json(200, {connection})
      } catch { return json(500, {error:'Notion 已授权，但服务目录保存失败，请回到 MCP 重试'}) }
    }
    if (p === '/api/mcp/gmail' && method === 'POST') {
      if (!gmailLinked()) return json(409, {error:'Gmail 尚未完成授权'})
      const all = readMcpCatalog()
      const previous = all.find(row => row.provider === 'gmail')
      if (!previous && all.length >= 200) return json(507, {error:'本机 MCP 服务已达容量上限'})
      const connection = {id:previous?.id || uuid(), name:'Gmail', url:GMAIL_MCP_URL, transport:'httpStream',
        provider:'gmail', enabled:previous?.enabled !== false, updated_at:nowISO()}
      try {
        writeJSON(K.mcp, [connection,...all.filter(row => row.provider !== 'gmail')])
        if (previous) await localMcpPool.drop(previous.id)
        return json(200, {connection})
      } catch { return json(500, {error:'Gmail 已授权，但服务目录保存失败，请回到 MCP 重试'}) }
    }
    if (p === '/api/mcp/douyin' && method === 'POST') {
      if (!douyinLinked()) return json(409, {error:'抖音尚未完成授权'})
      const all = readMcpCatalog()
      const previous = all.find(row => row.provider === 'douyin')
      if (!previous && all.length >= 200) return json(507, {error:'本机 MCP 服务已达容量上限'})
      const connection = {id:previous?.id || uuid(), name:'抖音', url:DOUYIN_MCP_URL, transport:'httpStream',
        provider:'douyin', enabled:previous?.enabled !== false, updated_at:nowISO()}
      try {
        writeJSON(K.mcp, [connection,...all.filter(row => row.provider !== 'douyin')])
        if (previous) await localMcpPool.drop(previous.id)
        return json(200, {connection})
      } catch { return json(500, {error:'抖音已授权，但服务目录保存失败，请回到 MCP 重试'}) }
    }
    if (p === '/api/mcp' && method === 'POST') {
      const b = await readBody(init)
      const name = String(b.name || '').trim().slice(0, 120)
      const remote = String(b.url || '').trim()
      if (!name) return json(400, { error: '请填写服务名称' })
      if (!/^https?:\/\//i.test(remote)) return json(400, { error: '主机地址需以 http:// 或 https:// 开头' })
      if (b.transport && b.transport !== 'httpStream') return json(400, { error: '仅支持 Streamable HTTP' })
      const token = String(b.token || '').trim()
      if (token.length > 8192) return json(400, { error: 'Token 长度超出限制' })
      let headers
      try { headers = normalizeMcpHeaders(b.headers) } catch (error) { return json(400, {error:error.message}) }
      const all = readMcpCatalog()
      if (all.length >= 200) return json(507, {error:'本机 MCP 服务已达容量上限，未新增服务'})
      const record = { id: uuid(), name, url: remote, transport: 'httpStream', enabled: true, token, headers, updated_at: nowISO() }
      try { writeJSON(K.mcp, [record, ...all]) } catch { return json(500, { error: '本地服务保存失败' }) }
      const connection = publicMcpConnection(record)
      return json(201, { connection })
    }
    const mcpMatch = p.match(/^\/api\/mcp\/([a-f0-9-]+)(?:\/(tools|call))?$/)
    if (mcpMatch && method === 'DELETE' && !mcpMatch[2]) {
      const all = readMcpCatalog()
      await localMcpPool.drop(mcpMatch[1])
      const deletedRow = all.find(c => c.id === mcpMatch[1])
      await Promise.all(Object.keys(deletedRow?.assistantTokens || {}).map(person => localMcpPool.drop(mcpMatch[1] + ':' + person)))
      const next = all.filter(c => c.id !== mcpMatch[1])
      if (next.length === all.length) return json(404, { error: '未找到 MCP 服务' })
      const bindings = readJSON(K.mcpBindings, {})
      for (const person of Object.keys(bindings)) bindings[person] = bindings[person].filter(id => id !== mcpMatch[1])
      try { writeJSON(K.mcp, next); writeJSON(K.mcpBindings, bindings) } catch { return json(500, { error: '本地删除失败' }) }
      if (all.some(row => row.id === mcpMatch[1] && row.provider === 'notion')) disconnectNotion()
      if (all.some(row => row.id === mcpMatch[1] && row.provider === 'gmail')) disconnectGmail()
      if (all.some(row => row.id === mcpMatch[1] && row.provider === 'douyin')) disconnectDouyin()
      return json(200, { ok: true })
    }
    if (mcpMatch && method === 'PUT' && !mcpMatch[2]) {
      const b = await readBody(init)
      const all = readMcpCatalog()
      const i = all.findIndex(c => c.id === mcpMatch[1])
      if (i < 0) return json(404, { error: '未找到 MCP 服务' })
      if (all[i].provider === 'notion' && ['url','token','headers','name'].some(key => Object.hasOwn(b,key)))
        return json(400, {error:'Notion 官方地址和授权不能手动修改，请重新授权'})
      if (all[i].provider === 'gmail' && ['url','token','headers','name'].some(key => Object.hasOwn(b,key)))
        return json(400, {error:'Gmail 官方地址和授权不能手动修改，请重新授权'})
      if (all[i].provider === 'douyin' && ['url','token','headers','name'].some(key => Object.hasOwn(b,key)))
        return json(400, {error:'抖音官方地址和授权不能手动修改，请重新授权'})
      if (all[i].provider === 'latent') {
        if (['url','token','headers','name','assistantTokens','tokens','provider'].some(key => Object.hasOwn(b,key)))
          return json(400, {error:'Latent 已退役：请到设置→记忆一次性导入后删除连接'})
        all[i] = { ...all[i], enabled: b.enabled === undefined ? all[i].enabled !== false : !!b.enabled, updated_at: nowISO() }
        try { writeJSON(K.mcp, all) } catch { return json(500, { error: '本地更新失败' }) }
        return json(200, { connection: publicMcpConnection(all[i]) })
      }
      const name = String(b.name ?? all[i].name).trim().slice(0, 120)
      const url = String(b.url ?? all[i].url).trim()
      if (!name || !/^https?:\/\//i.test(url)) return json(400, { error: '服务名称或地址无效' })
      const token = b.token === undefined ? all[i].token : String(b.token || '').trim()
      if (token.length > 8192) return json(400, { error: 'Token 长度超出限制' })
      let headers
      try { headers = b.headers === undefined ? normalizeMcpHeaders(all[i].headers) : normalizeMcpHeaders(b.headers) } catch (error) { return json(400, {error:error.message}) }
      all[i] = { ...all[i], name, url, token, headers, enabled: b.enabled === undefined ? all[i].enabled !== false : !!b.enabled, updated_at: nowISO() }
      try { writeJSON(K.mcp, all) } catch { return json(500, { error: '本地更新失败' }) }
      const connection = publicMcpConnection(all[i])
      return json(200, { connection })
    }
    if (mcpMatch && method === 'POST' && ['tools', 'call'].includes(mcpMatch[2])) {
      try {
        const b = await readBody(init)
        const person = String(b.person || '')
        if (!person) return json(400, { error: '必须指定人物身份' })
        const poolId = mcpMatch[1]
        // 服务绑定和启用状态始终从同一真实目录读取；模型不能指定其他助手的地址。
        const readBoundService = () => {
          const catalog = readMcpCatalog()
          const boundIds = readJSON(K.mcpBindings, {})[person] || []
          return boundIds.includes(poolId) ? catalog.find(c => c.id === poolId && c.enabled !== false && c.enabled !== 0) : null
        }
        const row = readBoundService()
        if (!row) return json(404, { error: '此 MCP 没有绑定到当前人物' })
        // Latent 已退役：generic tools/call fail-closed，只留一次性导入路。
        if (row.provider === 'latent')
          return json(403, { error: 'Latent 已退役，请到设置→记忆一次性导入后删除连接' })
        // context 真用：场景由栖间注入（private/group），进请求头给服务
        // 区分，并覆盖工具参数里同名字段，模型不能冒充场景。
        const sceneContext = b.context === 'group' ? 'group' : 'private'
        const accessConfig = service => ({
          url:service.url, token:service.token || '', provider:service.provider,
          headers:{...normalizeMcpHeaders(service.headers), 'X-Qijian-Context':sceneContext, 'X-Qijian-Assistant':person}
        })
        const configVersion = config => JSON.stringify([config.url,config.token,config.headers,config.provider])
        const config = accessConfig(row)
        const version = configVersion(config)
        const tools = await mcpTools(config.url,config.token,poolId,config.headers,init?.signal,config.provider)
        if (mcpMatch[2] === 'tools') {
          return json(200, { tools: tools.map((t) => ({ name: t.name, description: t.description || '', inputSchema: t.inputSchema })) })
        }
        const name = String(b.name || '')
        if (!name) return json(400, { error: '工具名称无效' })
        if (!tools.some((t) => t.name === name)) return json(403, { error: '该工具不属于当前人物绑定的 MCP 服务' })
        // 场景由栖间注入并覆盖模型给的值，池子/主人参数一律剥掉：
        // 群聊 context=group（只读说话人私池、L3 不进群聊）、私聊/自主
        // 活动 context=private，模型不能冒充场景或指定池子绕过私池隔离。
        // 提交 MCP 前按该工具原始 Schema 再规范化一次（去可选空占位、
        // 新旧字段不双填），与发给模型的定义同源；Latent 场景注入在规范化后。
        const toolSchema = repairKnownToolSchema(name, tools.find((t) => t.name === name)?.inputSchema)
        const rawArgs=b.arguments
        let args
        let verifyCurrent
        if(b.schemaRevision!==undefined){
          const {fullToolArgumentProblem,toolSchemaRevision}=await import('./bridgeToolSchema.mjs')
          if(typeof b.schemaRevision!=='string'||await toolSchemaRevision(toolSchema)!==b.schemaRevision)
            return json(409,{error:'MCP 工具定义已变或不完整，本轮未执行，请下轮重新查找'})
          const problem=fullToolArgumentProblem(rawArgs,toolSchema)
          if(problem)return json(400,{error:problem})
          args={...rawArgs}
          verifyCurrent=()=>fullToolArgumentProblem(args,toolSchema)
        }else args=normalizeToolArguments(rawArgs&&typeof rawArgs==='object'&&!Array.isArray(rawArgs)?rawArgs:{},toolSchema).args
        if (toolSchema?.properties && Object.hasOwn(toolSchema.properties, 'context')) args.context = sceneContext
        delete args.poolId; delete args.ownerId
        if(verifyCurrent){const problem=verifyCurrent();if(problem)return json(400,{error:problem})}
        // tools/list、revision 校验和连接池都可能异步等待。在真正发出
        // tools/call 前重新读权威绑定/权限，而不是复用开始时的快照。
        // 这里与前端共用权限键与总开关，且只拦尚未发出的调用。
        const dispatchBlocked = () => {
          // 已按停就不发起；已发出的请求取消只能断开等待，外部服务可能已执行。
          if (init?.signal?.aborted) return json(499,{error:'已停止：MCP 工具调用未发起，写操作没有落到外部服务'})
          const current = readBoundService()
          if (!current) return json(404,{error:'此 MCP 没有绑定到当前人物或已停用，本轮未执行'})
          if (configVersion(accessConfig(current)) !== version)
            return json(409,{error:'MCP 连接配置已变，本轮未执行，请下轮重新查找'})
          if (!loadChatDisplay().toolsEnabled) return json(403,{error:'工具总开关已关，未执行'})
          let denied
          try { denied = deniedToolNames(readToolPoliciesStrict().filter(policy=>policy.person===person)) }
          catch (error) { return json(error.status||500,{error:error.message,code:error.code||''}) }
          if (isToolDenied(denied,name,{id:poolId,name}) || (b.discovery===true&&TOOL_BRIDGE_NAMES.some(bridge=>denied.has(bridge))))
            return json(403,{error:'工具权限策略禁止了这次调用，未执行'})
          return null
        }
        const blocked = dispatchBlocked()
        if (blocked) return blocked
        return await localMcpPool.use(poolId,version,config,async client=>{
          const blocked = dispatchBlocked()
          if (blocked) return blocked
          const result = await client.rpc('tools/call', {name, arguments: args}, init?.signal)
          return json(200,{result})
        })
      } catch (e) {
        if (init?.signal?.aborted) return json(499, { error: '已停止：MCP 调用已取消等待；若请求此前已发出，外部服务可能已执行，不可撤回，请到对应服务确认' })
        return json(502, { error: e.message || 'MCP 调用失败' })
      }
    }

    // ── 定时任务 / 工作流：纯本机调度，不需要云端常驻服务 ──
    if (p === '/api/tasks' || p.startsWith('/api/tasks/') || p === '/api/workflows/manage')
      return json(410, { error: '旧定时任务已停用，请使用设置中的工作流' })

    // ── 收件箱（本地轮询可用；主动推送来源只有手动测试） ──
    if (p === '/api/inbox' && method === 'GET') {
      const messages = readJSON(K.inbox, []).filter(item => item?.kind !== "task_result" && item?.kind !== "task_notice").slice(0, 100)
      return json(200, { messages })
    }
    if (p === '/api/inbox/test' && method === 'POST') {
      const b = await readBody(init)
      const person = String(b.person || '')
      if (!person) return json(400, { error: '无效人物' })
      const message = { id: uuid(), person, content: '【通知测试】这是一条系统测试消息，不是 AI 自主生成的内容。', kind: 'test', created_at: nowISO(), read_at: null }
      const all = readJSON(K.inbox, [])
      all.unshift(message)
      try { writeJSON(K.inbox, all.slice(0, 200)) } catch { return json(500, { error: '本地存储写入失败' }) }
      return json(200, { message })
    }
    if (p === '/api/inbox/read' && method === 'POST') {
      const b = await readBody(init)
      if (typeof b.id !== 'string' || b.id.length > 100) return json(400, { error: '参数无效' })
      const all = readJSON(K.inbox, [])
      const message = all.find(m => m && m.id === b.id)
      if (message && !message.read_at) {
        message.read_at = nowISO()
        try { writeJSON(K.inbox, all) } catch { return json(500, { error: '收件箱确认失败，请稍后重试' }) }
      }
      return json(200, { ok: true })
    }

    // 本地运行生命周期：只有注册真实执行器后才接受新任务。
    if (p === '/api/agent/runs' && method === 'GET') return json(200, { runs: listLocalAgentRuns(q.get('person') || '', q.get('limit')) })
    if (p === '/api/agent/runs' && method === 'POST') {
      try { const b = await readBody(init); return json(201, { run: startLocalAgentRun({ ...b, internal:false }) }) }
      catch (error) { return json(400, { error: error instanceof Error ? error.message : '本地 Agent 启动失败' }) }
    }
    const agentRun = p.match(/^\/api\/agent\/runs\/([0-9a-f-]{36})$/)
    if (agentRun && method === 'GET') {
      const run = getLocalAgentRun(agentRun[1])
      if (!run) return json(404, { error: '运行记录不存在' })
      const logs = readJSON(K.toolLogs, []).filter(log => log?.runId === run.id).slice(0, 100)
      return json(200, { run, logs })
    }
    const agentCancel = p.match(/^\/api\/agent\/runs\/([0-9a-f-]{36})\/cancel$/)
    if (agentCancel && method === 'POST') {
      const result = cancelLocalAgentRun(agentCancel[1])
      return result ? json(200, result) : json(404, { error: '运行记录不存在' })
    }
    if (p === '/api/agent/events' && method === 'GET') return localAgentEventStream()
    if (p === '/api/agent/policies/repair' && method === 'POST') {
      const b = await readBody(init)
      if (b.acknowledged !== true) return json(400, { error: '修复工具权限需要确认重置（acknowledged），未修改' })
      try { return json(200, { ok: true, ...repairToolPolicies() }) }
      catch (error) { return json(error.status || 500, { error: error.message || '修复工具权限失败', code: error.code || '' }) }
    }
    if (p === '/api/agent/policies' && method === 'GET') {
      const person = q.get('person') || ''
      if (!person) return json(400, { error: '人物身份无效' })
      let rows
      try { rows = readToolPoliciesStrict() }
      catch (error) { return json(error.status || 500, { error: error.message, code: error.code || '', repairAvailable: error.code === 'policy-corrupt' }) }
      const policies = rows.filter(x => x && x.person === person).map(({ tool, mode }) => ({ tool, mode: mode === 'ask' ? 'auto' : mode })) // ask 假模式已删，存量按自动
      return json(200, { policies })
    }
    if (p === '/api/agent/policies' && method === 'PUT') {
      const b = await readBody(init)
      const person = String(b.person || '')
      const tool = String(b.tool || '').trim()
      if (!person) return json(400, { error: '人物身份无效' })
      if (!tool || tool.length > 300) return json(400, { error: '工具名无效' })
      if (!['auto', 'deny'].includes(String(b.mode || ''))) return json(400, { error: '策略模式无效（只有自动/禁止，ask 已删）' })
      let all
      try { all = readToolPoliciesStrict() }
      catch (error) { return json(error.status || 500, { error: error.message, code: error.code || '', repairAvailable: error.code === 'policy-corrupt' }) }
      const existing = all.find(x => x && x.person === person && x.tool === tool)
      if (existing) existing.mode = String(b.mode)
      else all.push({ person, tool, mode: String(b.mode) })
      try { writeJSON(K.policies, all.slice(0, 500)) } catch { return json(500, { error: '本地存储写入失败' }) }
      return json(200, { policy: { person, tool, mode: String(b.mode) } })
    }
    // ── 附件（字节进 IndexedDB；GET 兜底走二进制响应） ──
    if (p === '/api/attachments' && method === 'POST') {
      centralAssertNoLeftover(store(), '附件写入')
      const b = await readBody(init)
      const name = String(b.name || '未命名').slice(0, 200)
      const mime = String(b.mime || 'application/octet-stream').slice(0, 120)
      const data = String(b.data || '')
      if (!data) return json(400, { error: '缺少附件数据' })
      if (data.length > 32 * 1024 * 1024) return json(413, { error: '附件超过 32 MB 限制' })
      const id = uuid()
      const record = { id, name, mime, data, createdAt: nowISO() }
      try {
        const meta = await attachmentMetaFor(record)
        await attTx('readwrite', (s, m) => putAttachmentWithMeta(s, m, record, meta), { ordinaryWrite: true })
      } catch (error) { return json(error?.status || 500, { error: '附件保存失败：' + (error && error.message) }) }
      const url = makeAttUrl(record)
      if (url) attUrls.set(id, url)
      return json(201, { id, url: '/api/attachments/' + id })
    }
    const attMatch = p.match(/^\/api\/attachments\/([0-9a-f-]{36})$/)
    if (attMatch && method === 'GET') {
      try {
        const rec = await attTx('readonly', s => s.get(attMatch[1]))
        if (!rec) return json(404, { error: '附件不存在或已被清理' })
        return new Response(b64ToBytes(rec.data), {
          status: 200,
          headers: {
            'Content-Type': rec.mime || 'application/octet-stream',
            'Content-Disposition': `inline; filename*=UTF-8''${encodeURIComponent(rec.name || 'file')}`,
            'Cache-Control': 'no-cache',
          },
        })
      } catch { return json(404, { error: '附件不存在或已被清理' }) }
    }
    if (attMatch && method === 'DELETE') {
      const id = attMatch[1]
      centralAssertNoLeftover(store(), '附件删除')
      await warmupLargeChats()
      if (largeChatGroupWarmupError()) throw largeChatGroupWarmupError()
      // 冷包也是真原文；必须完整读取并核对读取前后的已提交代，
      // 避免异步加载期间新聊天引用到正要删除的附件。如果读取失败
      // 或有并发保存，宁可保留字节，不以热窗口无引用判真删。
      const chatBefore=currentLargeChats(),groupBefore=currentGroupChat()
      const [completeChat,completeGroup]=await Promise.all([readCompleteLargeChats(),readCompleteGroupChat()])
      if(largeChatEnabled()&&!completeChat)throw Error('聊天专库未完整读取，附件字节暂保留')
      let retained = false
      await attTx('readwrite', (s, m) => {
        if (largeChatPending() || groupChatPending() || currentLargeChats()!==chatBefore || currentGroupChat()!==groupBefore) {
          const error = new Error('聊天仍在落盘，附件字节暂保留')
          error.status = 409
          throw error
        }
        // Recheck after opening the attachment transaction.
        retained = attachmentStillReferenced(id,completeChat,completeGroup)
        if (!retained) deleteAttachmentWithMeta(s, m, id)
      }, { ordinaryWrite: true })
      if (retained) return json(200, { ok: true, deleted: 0, retained: true })
      const url = attUrls.get(id)
      if (url) { try { URL.revokeObjectURL(url) } catch { /* 忽略 */ }; attUrls.delete(id) }
      return json(200, { ok: true, deleted: 1 })
    }

    return json(404, { error: 'not found' })
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    const badRequest = error instanceof SyntaxError
    const status = Number.isInteger(error?.status) && error.status >= 400 && error.status <= 599 ? error.status : badRequest ? 400 : 500
    return json(status, { error: badRequest ? '请求无效' : status < 500 ? message : '本地处理失败：' + message })
  }
}
