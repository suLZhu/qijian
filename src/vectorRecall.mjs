import { readStoredJsonGuarded } from './corruptBackup.mjs'
// 221 G2：硅基流动向量预检索（BAAI/bge-m3 + 可选 bge-reranker-v2-m3）。
//
// 设计边界：
// - 开关默认关（隐私：文本外发硅基流动，需顾惟在设置里主动开并保存）；
//   开了但无 Key 自动关（resolveVectorTarget 返回 target:null + reason）；
//   Key 来源优先级：单独填 > 现有硅基流动供应商配置 > 旧向量模型槽位供应商。
// - 消息/记忆向量增量存独立 IndexedDB（qijian-vector-v1），不碰记忆主库版本；
//   分批、限速、失败重试，全部后台进行，绝不卡聊天（enqueue 即返回）。
// - 断网/无 Key/请求失败一律降级纯关键词（historyPreflight 原样保留为关键词路）。
// - 隐私与现行一致：私聊群聊相通；L3_intimate、已删/销毁、nonFactual、
//   workflowFolded、含密钥类敏感文本不进向量库；删除后增量同步即清行。
import { historyPreflight, historyTokens, parseRecallTimeRange, historyEvidenceAllowed } from './historyIndex.mjs'
import { isPrivateMemory } from './memoryPrivacy.mjs'
import { canExternalizeText, containsSensitiveExternal } from './sensitiveText.mjs'
import { directModelFetch } from './nativeSystem.mjs'
import {centralSet,centralRemove,centralAssertNoLeftover} from './centralWriteGate.mjs'
import { orderedKeys } from './vendors.mjs'

export const VECTOR_EMBED_MODEL = 'BAAI/bge-m3'
export const VECTOR_RERANK_MODEL = 'BAAI/bge-reranker-v2-m3'
export const SILICONFLOW_ENDPOINT = 'https://api.siliconflow.cn/v1'
export const VECTOR_DB = 'qijian-vector-v1'
const DAY = 86400000
const encoder = new TextEncoder()
// 与 chatTurnTokens.estimateTokenText 同口径：UTF-8 字节/4 向上取整
// （旧版直接拿字节数冒充 token，面板数字虚高约 4 倍）。仍是估算，
// 面板须标注「估算」，不冒充接口实报 usage。
export const estimateTokens = text => Math.ceil(encoder.encode(String(text || '')).length / 4)

// ── 配置（按助手存 localStorage；单独 Key 只存本机，不进云端快照） ──
export const canVectorizeQuery = text => canExternalizeText(text)
export function validVector(value){return Array.isArray(value)&&value.length>=2&&value.length<=8192&&value.every(n=>Number.isFinite(n))}
export function cosine(a,b){if(!validVector(a)||!validVector(b)||a.length!==b.length)return 0;let dot=0,na=0,nb=0;for(let i=0;i<a.length;i++){dot+=a[i]*b[i];na+=a[i]*a[i];nb+=b[i]*b[i]}return na&&nb?dot/Math.sqrt(na*nb):0}
export const vectorConfigKey = person => 'ai-home.vectorRecall.' + encodeURIComponent(person || '')
export function normalizeVectorConfig(raw) {
  const v = raw && typeof raw === 'object' ? raw : {}
  return {
    enabled: v.enabled === true, // 默认关；主动开启后无 Key 时 resolve 自动关
    rerank: v.rerank === true, // 重排默认关（补22），主动勾了才开
    apiKey: typeof v.apiKey === 'string' ? v.apiKey.trim() : '',
    endpoint: typeof v.endpoint === 'string' ? v.endpoint.trim() : '',
    embedModel: typeof v.embedModel === 'string' ? v.embedModel.trim().slice(0,160) : '',
    rerankModel: typeof v.rerankModel === 'string' ? v.rerankModel.trim().slice(0,160) : '',
  }
}
// 形状校验（rescan P1-1）：存成数组/标量、字段类型不对算损坏保留原文。
export const validVectorConfigShape = value =>
  !!value && typeof value === 'object' && !Array.isArray(value) &&
  (value.enabled === undefined || typeof value.enabled === 'boolean') &&
  (value.rerank === undefined || typeof value.rerank === 'boolean') &&
  (value.apiKey === undefined || typeof value.apiKey === 'string') &&
  (value.endpoint === undefined || typeof value.endpoint === 'string') &&
  (value.embedModel === undefined || typeof value.embedModel === 'string') &&
  (value.rerankModel === undefined || typeof value.rerankModel === 'string')
export function readVectorConfig(person = '', storage) {
  const store = storage || globalThis.localStorage
  const raw = readStoredJsonGuarded(store, vectorConfigKey(person), null, validVectorConfigShape).value
  if (raw) return normalizeVectorConfig(raw)
  // 旧 memoryModels.embed 槽位迁移：设过向量模型即视为已开启（Key 走供应商复用）。
  try {
    const legacy = JSON.parse(store?.getItem('ai-home.memoryModels.' + person) || 'null')
    if (legacy?.embed?.model) return normalizeVectorConfig({ enabled: true })
  } catch {}
  return normalizeVectorConfig(null)
}
export function writeVectorConfig(person, next, storage) {
  const normalized = normalizeVectorConfig(next)
  const store = storage || globalThis.localStorage
  if (!store) throw new Error('本地存储不可用，向量召回配置未保存')
  centralSet(store,vectorConfigKey(person), JSON.stringify(normalized),{validate:validVectorConfigShape})
  return normalized
}

const pickKey = vendor => orderedKeys(vendor?.keys).find(k => k.value)?.value || ''
const isSiliconVendor = vendor => !!vendor && (vendor.id === 'siliconflow' || /siliconflow\.(cn|com)/i.test(String(vendor.endpoint || '')))
const usableVendor = vendor => !!vendor && vendor.enabled !== false && vendor.hidden !== true && !vendor.subscription && !vendor.subscriptionAccountId && !vendor.subscriptionChannel
function baseEndpoint(endpoint) {
  const base = String(endpoint || '').trim().replace(/\/+$/, '').replace(/\/(embeddings|rerank)$/, '')
  if (!base) return ''
  return /\/v\d+$/.test(base) ? base : base + '/v1'
}

// 解析本轮向量目标。target=null 即降级关键词，reason 说明为什么（调试面板可见）。
export function resolveVectorTarget({ vendors = [], config } = {}) {
  const cfg = normalizeVectorConfig(config)
  if (!cfg.enabled) return { target: null, source: null, reason: '开关已关' }
  const make = (endpoint, apiKey, model, source) => {
    const base = baseEndpoint(endpoint)
    if (!base || !apiKey) return null
    const silicon = /siliconflow\.(cn|com)/i.test(base)
    return {
      target: {
        endpoint: base, embeddingsUrl: base + '/embeddings',
        rerankUrl: cfg.rerank ? base + '/rerank' : '',
        apiKey, model: model || VECTOR_EMBED_MODEL,
        rerankModel: cfg.rerankModel || VECTOR_RERANK_MODEL,
        silicon,
      },
      source, reason: '',
    }
  }
  // 1) 单独填的 Key（可配自有兼容端点，默认硅基流动）
  if (cfg.apiKey) {
    const made = make(cfg.endpoint || SILICONFLOW_ENDPOINT, cfg.apiKey, cfg.embedModel || VECTOR_EMBED_MODEL, 'separate')
    if (made) return made
  }
  // 2) 复用现有硅基流动供应商配置的 Key
  const silicon = (vendors || []).find(v => usableVendor(v) && isSiliconVendor(v) && pickKey(v))
  if (silicon) {
    const made = make(silicon.endpoint || SILICONFLOW_ENDPOINT, pickKey(silicon), cfg.embedModel || VECTOR_EMBED_MODEL, 'siliconflow-vendor')
    if (made) return made
  }
  return { target: null, source: null, reason: '无可用 Key（自动关）' }
}
// 向量行与查询共用的模型标识；换模型即全量重建（hash/model 比对触发）。
export const vectorModelKey = target => target ? 'qj-vector:' + JSON.stringify([target.endpoint, target.model]) : ''

export function hashText(text) {
  let h = 0x811c9dc5
  const s = String(text || '')
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193) }
  return (h >>> 0).toString(36) + ':' + s.length
}

// ── embedding / rerank 请求（mock fetch 可测；失败由调用方降级） ──
// onUsage(info)：调用一发出就回调记账（补27）——成功带接口 usage
//（没有就带文字估算并标 estimated），失败带 status，Token 未知
// 不冒充 0。校验/敏感词拦截在发出前，不记账。
// 查询和索引共用同一个上游故障冷却。按实际 endpoint/model/Key 隔离，
// 换线路/Key 不受旧故障拖累；只保留少量进程内状态，不存凭据到磁盘。
// 同一坏配置不能在每轮查询里绕过索引器的退避。
const embeddingHealth = new WeakMap()
function embeddingHealthState(fetcher,target){
  let map=embeddingHealth.get(fetcher)
  if(!map){map=new Map();embeddingHealth.set(fetcher,map)}
  const key=JSON.stringify([target.embeddingsUrl,target.model,target.apiKey])
  let state=map.get(key)
  if(!state){state={failures:0,until:0};map.set(key,state);if(map.size>24)map.delete(map.keys().next().value)}
  return state
}
function noteEmbeddingFailure(state,status){
  state.failures++
  const terminal=status>=400&&status<500&&status!==408
  const cooldown=terminal?(status===429?60000:300000):state.failures>=2?Math.min(300000,30000*2**Math.min(4,state.failures-2)):0
  const previous=state.until
  if(cooldown)state.until=Math.max(state.until,Date.now()+cooldown)
  return state.until>previous&&previous<=Date.now()?state.until:undefined
}
export async function embedBatch(target, texts, fetchImpl, onUsage) {
  const input = (Array.isArray(texts) ? texts : []).map(t => String(t || '').slice(0, 900))
  if (!target?.embeddingsUrl || !target.model || !input.length || input.length > 32) throw Error('向量批次无效。')
  // 外发门最后一道：整批任一条含敏感词（工资/病情/住址/手机/邮箱/凭据）
  // 就不发，调用方降级关键词；不靠上游记得过滤。
  if (input.some(text => containsSensitiveExternal(text))) throw Error('文本含敏感词，不外发向量化。')
  const doFetch = fetchImpl || directModelFetch
  const health=embeddingHealthState(doFetch,target)
  if(health.until>Date.now())throw Object.assign(Error('向量线路暂时冷却，已降级本地关键词'),{vectorCooldown:true})
  const estimatedTokens = input.reduce((sum, t) => sum + estimateTokens(t), 0)
  let response
  try {
    response = await doFetch(target.embeddingsUrl, {
      method: 'POST', signal: AbortSignal.timeout(15000),
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + target.apiKey },
      body: JSON.stringify({ model: target.model, input }),
    })
  } catch (error) {
    const pausedUntil=noteEmbeddingFailure(health,0)
    try { onUsage?.({ ok: false, status: 0, model: target.model, endpoint: target.endpoint, estimatedTokens, pausedUntil }) } catch { /* 记账不拖垮向量 */ }
    throw error
  }
  if (!response.ok) {
    const pausedUntil=noteEmbeddingFailure(health,response.status)
    try { onUsage?.({ ok: false, status: response.status, model: target.model, endpoint: target.endpoint, estimatedTokens, pausedUntil }) } catch { /* ignore */ }
    throw Object.assign(Error('向量请求失败（HTTP ' + response.status + '）'),{status:response.status})
  }
  const data = await response.json().catch(() => null)
  let vectors
  try{
    const rows = data?.data
    if (!Array.isArray(rows) || rows.length !== input.length) throw Error('向量回包不完整。')
    vectors = Array(input.length)
    for (const item of rows) {
      const i = item?.index
      if (!Number.isInteger(i) || i < 0 || i >= vectors.length || vectors[i] || !validVector(item.embedding)) throw Error('向量回包次序无效。')
      vectors[i] = item.embedding
    }
    if (vectors.some(v => v.length !== vectors[0].length)) throw Error('向量维度不一致。')
  }catch(error){
    const pausedUntil=noteEmbeddingFailure(health,0)
    // 供应商可能已计费，但结果不能建立索引：记实报用量同时标记失败。
    try{onUsage?.({ok:false,status:response.status,model:target.model,endpoint:target.endpoint,usage:data?.usage,estimatedTokens,pausedUntil})}catch{}
    throw error
  }
  health.failures=0;health.until=0
  try { onUsage?.({ ok: true, status: response.status, model: target.model, endpoint: target.endpoint, usage: data?.usage, estimatedTokens }) } catch { /* ignore */ }
  return vectors
}
export async function embedQuery(target, text, fetchImpl, onUsage) {
  const [vector] = await embedBatch(target, [String(text || '').slice(0, 500)], fetchImpl, onUsage)
  return vector || null
}
// reranker 可选：任何失败（断网/HTTP/回包坏）返回 null，调用方跳过重排。
export async function rerankDocuments(target, query, documents, fetchImpl, onUsage) {
  if (!target?.rerankUrl || !target.rerankModel || !documents?.length) return null
  // reranker 外发门与 embedding 同表：查询或任一候选原文含敏感词
  // （工资/病情/住址/手机/邮箱/凭据）整批不发，跳过重排降级原排序。
  if (!canExternalizeText(String(query || '')) ||
    documents.some(doc => containsSensitiveExternal(String(doc || '')))) return null
  const estimatedTokens = estimateTokens(String(query || '').slice(0, 500))
    + documents.reduce((sum, d) => sum + estimateTokens(String(d || '').slice(0, 900)), 0)
  try {
    const doFetch = fetchImpl || directModelFetch
    const response = await doFetch(target.rerankUrl, {
      method: 'POST', signal: AbortSignal.timeout(8000),
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + target.apiKey },
      body: JSON.stringify({
        model: target.rerankModel, query: String(query || '').slice(0, 500),
        documents: documents.map(d => String(d || '').slice(0, 900)),
        top_n: documents.length, return_documents: false,
      }),
    })
    if (!response.ok) {
      try { onUsage?.({ ok: false, status: response.status, model: target.rerankModel, endpoint: target.endpoint, estimatedTokens }) } catch { /* ignore */ }
      return null
    }
    const data = await response.json().catch(() => null)
    try { onUsage?.({ ok: true, status: response.status, model: target.rerankModel, endpoint: target.endpoint, usage: data?.usage, estimatedTokens }) } catch { /* ignore */ }
    const rows = data?.results
    if (!Array.isArray(rows)) return null
    const out = []
    for (const row of rows) {
      const index = row?.index, score = Number(row?.relevance_score)
      if (Number.isInteger(index) && index >= 0 && index < documents.length && Number.isFinite(score)) out.push({ index, score })
    }
    return out.length ? out : null
  } catch {
    try { onUsage?.({ ok: false, status: 0, model: target.rerankModel, endpoint: target.endpoint, estimatedTokens }) } catch { /* ignore */ }
    return null
  }
}

// ── IndexedDB 向量库（独立库，不动记忆主库版本） ──
export function createVectorStore({ indexed } = {}) {
  let opening
  const cache = new Map() // person -> Map key->row（会话内缓存，写时同步）
  const open = () => {
    if (!opening) {
      const idb = indexed || globalThis.indexedDB
      if (!idb) return Promise.reject(new Error('向量库不可用'))
      opening = new Promise((resolve, reject) => {
        const request = idb.open(VECTOR_DB, 1)
        request.onupgradeneeded = () => {
          const store = request.result.createObjectStore('vectors', { keyPath: 'key' })
          store.createIndex('person', 'person')
        }
        request.onsuccess = () => { request.result.onversionchange = () => { request.result.close(); opening = undefined }; resolve(request.result) }
        request.onerror = () => { opening = undefined; reject(request.error || new Error('向量库打开失败')) }
        request.onblocked = () => { opening = undefined; reject(new Error('向量库升级被阻止')) }
      })
    }
    return opening
  }
  const tx = async (mode, run) => {
    const db = await open()
    return new Promise((resolve, reject) => {
      const transaction = db.transaction('vectors', mode)
      const store = transaction.objectStore('vectors')
      let result
      try { result = run(store) } catch (error) { reject(error); return }
      transaction.oncomplete = () => resolve(result)
      transaction.onerror = () => reject(transaction.error || new Error('向量库事务失败'))
      transaction.onabort = () => reject(transaction.error || new Error('向量库事务中断'))
    })
  }
  async function getAll(person) {
    if (cache.has(person)) return [...cache.get(person).values()]
    const rows = await tx('readonly', store => new Promise((resolve, reject) => {
      const request = store.index('person').getAll(person)
      request.onsuccess = () => resolve(request.result || [])
      request.onerror = () => reject(request.error)
    })).then(promise => promise)
    cache.set(person, new Map(rows.map(row => [row.key, row])))
    return rows
  }
  async function putMany(rows) {
    if (!rows.length) return 0
    centralAssertNoLeftover(globalThis.localStorage, '向量索引写入')
    await tx('readwrite', store => { for (const row of rows) store.put(row) })
    for (const row of rows) {
      if (!cache.has(row.person)) cache.set(row.person, new Map())
      cache.get(row.person).set(row.key, row)
    }
    return rows.length
  }
  async function deleteKeys(keys, { restoreBypass = false } = {}) {
    if (!keys.length) return 0
    if (!restoreBypass) centralAssertNoLeftover(globalThis.localStorage, '向量索引删除')
    await tx('readwrite', store => { for (const key of keys) store.delete(key) })
    for (const rows of cache.values()) for (const key of keys) rows.delete(key)
    return keys.length
  }
  async function clearAll() {
    const rows = await tx('readonly', store => new Promise((resolve, reject) => {
      const request = store.getAll()
      request.onsuccess = () => resolve(request.result || [])
      request.onerror = () => reject(request.error)
    })).then(promise => promise)
    if (rows.length) await deleteKeys(rows.map(row => row.key), { restoreBypass: true }) // clearAll 是恢复/重建通道
    cache.clear()
    return rows.length
  }
  return { getAll, putMany, deleteKeys, clearAll, _cache: cache }
}
let sharedStore
export const vectorStore = () => (sharedStore ??= createVectorStore())

// ── 待索引集合构建（隐私过滤与 historyIndex.sync 同口径） ──
export function messageVectorItems({ person, conversations, allow = () => true, model }) {
  const items = []
  for (const conv of Array.isArray(conversations) ? conversations : []) {
    if (!conv?.id || !Array.isArray(conv.messages) || isPrivateMemory(conv)) continue
    for (const msg of conv.messages) {
      if (!msg?.id || !['user', 'assistant'].includes(msg.role) || !historyEvidenceAllowed(msg)) continue
      const content = typeof msg.content === 'string' ? msg.content.trim() : ''
      if (content.length < 4 || isPrivateMemory(msg) || !allow(conv, msg) || !canVectorizeQuery(content)) continue
      items.push({
        key: person + '|message|' + conv.id + '|' + msg.id, person, kind: 'message',
        refId: msg.id, sessionId: conv.id, role: msg.role, at: msg.at || '',
        title: String(conv.title || ''), text: content.slice(0, 900), model,
      })
    }
  }
  return items
}
// ── 后台增量索引器：分批、限速、重试；enqueue 不阻塞，失败只记 stats ──
export function createVectorIndexer({ target, store, fetchImpl, batchSize = 16, minIntervalMs = 1000, maxRetries = 2, maxPending = 1024, canSubmit = () => true, sleep, now = Date.now, onUsage } = {}) {
  const wait = sleep || (ms => new Promise(resolve => setTimeout(resolve, ms)))
  const pending = new Map(), inFlight = new Map(), invalidated = new Set()
  const same = (a,b) => a?.model === b?.model && a?.text === b?.text
  const stats = { queued: 0, indexed: 0, failed: 0, batches: 0, lastError: '' }
  let running = null, lastBatchAt = 0, retryAfter = 0
  const authorized = item => { try { return canSubmit(item) && !invalidated.has(item) } catch { return false } }
  async function processBatch(batch) {
    let error
    for (let attempt = 0; attempt <= maxRetries; attempt++) {
      // 开关、供应商与恢复闸每次实际发出前复查；排队不是授权。
      const active=batch.filter(authorized)
      if(!active.length)return
      try {
        const vectors = await embedBatch(target, active.map(item => item.text), fetchImpl, info => onUsage?.(info, active))
        const rows = active.flatMap((item,i) => authorized(item) && (!pending.has(item.key)||same(item,pending.get(item.key))) ? [{
          key: item.key, person: item.person, kind: item.kind, refId: item.refId,
          sessionId: item.sessionId || '', role: item.role || '', at: item.at || '',
          title: item.title || '', snippet: item.text.slice(0, 500),
          model: item.model, hash: hashText(item.text), vector: vectors[i],
          updatedAt: new Date(now()).toISOString(),
        }] : [])
        // 接口已付费成功后只重试本地落盘，不能为同一份结果再调向量接口。
        try{if(rows.length)await store.putMany(rows)}
        catch(cause){
          stats.failed+=rows.length
          stats.lastError=cause instanceof Error?cause.message:'向量落盘失败'
          retryAfter=now()+5*60000
          pending.clear()
          return
        }
        stats.indexed += rows.length
        return
      } catch (cause) {
        error = cause
        // 参数/鉴权类拒绝不是临时故障；同一坏配置不连续重打整队。
        if(cause?.vectorCooldown||cause?.status>=400&&cause.status<500&&cause.status!==408){
          retryAfter=now()+5*60000
          pending.clear()
          break
        }
        if (attempt < maxRetries) await wait(600 * Math.pow(2, attempt))
      }
    }
    stats.failed += batch.length
    stats.lastError = error instanceof Error ? error.message : String(error || '向量索引失败')
  }
  async function loop() {
    while (pending.size) {
      const gap = minIntervalMs - (now() - lastBatchAt)
      if (lastBatchAt && gap > 0) await wait(gap)
      const batch = [...pending.values()].slice(0, Math.max(1, Math.min(32, batchSize)))
      for (const item of batch) { pending.delete(item.key); inFlight.set(item.key,item) }
      lastBatchAt = now()
      stats.batches++
      try{await processBatch(batch)}finally{
        for(const item of batch){inFlight.delete(item.key);invalidated.delete(item)}
      }
    }
  }
  function enqueue(items) {
    if(now()<retryAfter)return 0
    let added = 0
    for (const item of items || []) {
      if(!item?.key)continue
      const queued=pending.get(item.key), active=inFlight.get(item.key)
      if(same(item,queued)||(!queued&&same(item,active)&&!invalidated.has(active)))continue
      if(!queued&&pending.size+inFlight.size>=maxPending)continue
      pending.set(item.key,item);added++
    }
    stats.queued += added
    if (added && !running) running = loop().catch(() => {}).finally(() => { running = null })
    return added
  }
  // 权威热区同步顺手撤下已删、改写、移出权限范围的未发任务。
  function reconcile(person,kinds,wanted){
    for(const [key,item] of pending)if(item.person===person&&kinds.has(item.kind)&&!same(item,wanted.get(key)))pending.delete(key)
    for(const [key,item] of inFlight)if(item.person===person&&kinds.has(item.kind)&&!same(item,wanted.get(key)))invalidated.add(item)
  }
  return { enqueue, reconcile, stats, whenIdle: () => running || Promise.resolve(), get pendingCount() { return pending.size } }
}
const indexers = new Map()
export function sharedVectorIndexer(target, store = vectorStore(), onUsage, canSubmit) {
  // API Key 变化不复用原来的发请求闭包；Key 只在进程内比较，不进索引与日志。
  const key = vectorModelKey(target)+'\u0000'+target.apiKey
  if (!indexers.has(key)) indexers.set(key, createVectorIndexer({ target, store, onUsage, canSubmit, maxPending:64 }))
  return indexers.get(key)
}

// 增量同步：desired 与已存比对，缺失/变更入队（新→旧优先）。
// kinds 限定本次负责的种类，避免只同步消息时误删记忆行（反之亦然）。
// 清 stale 只在 desired 是全量权威集时（authoritative:true，如全量记忆集/
// 全部会话消息）；候选子集同步绝不删候选外向量，否则向量池每轮被
// 候选轮换清空、反复重嵌入。desired 为空且已有行时拒绝清池
// （多半是数据没加载完，不是真删光），除非 allowEmpty 明示。
const vectorHashCache = new Map()
export async function syncVectorIndex({ person, desired, kinds, store = vectorStore(), indexer, maxEnqueue = 1024, authoritative = false, allowEmpty = false, preserveStale = () => false, includeRows = false }) {
  const scope = new Set(kinds || [...new Set(desired.map(item => item.kind))])
  const existing = await store.getAll(person)
  const byKey = new Map(existing.map(row => [row.key, row]))
  const wanted = new Map(desired.map(item => [item.key, item]))
  const scopedExisting = existing.filter(row => scope.has(row.kind))
  // 哈希缓存只是热区优化，不保留聊天全史正文；归档/删除后不再占内存。
  if(authoritative){
    const prefixes=[...scope].map(kind=>person+'|'+kind+'|')
    for(const key of vectorHashCache.keys())if(prefixes.some(prefix=>key.startsWith(prefix))&&!wanted.has(key))vectorHashCache.delete(key)
  }
  const prune = authoritative && (desired.length > 0 || allowEmpty || !scopedExisting.length)
  const stale = prune ? scopedExisting.filter(row => !wanted.has(row.key) && !preserveStale(row)).map(row => row.key) : []
  if (stale.length) await store.deleteKeys(stale)
  if(prune)indexer?.reconcile?.(person,scope,wanted)
  const staleKeys=includeRows?new Set(stale):null
  const changed = desired.filter(item => {
    const row = byKey.get(item.key)
    if (!row || row.model !== item.model) return true
    // 225：文本没变不重算 hash（key->text/hash 缓存，字符串相等短路）。
    const cached = vectorHashCache.get(item.key)
    const hash = cached && cached.text === item.text ? cached.hash : hashText(item.text)
    if (!cached || cached.text !== item.text) vectorHashCache.set(item.key, { text: item.text, hash })
    return row.hash !== hash
  }).sort((a, b) => String(b.at).localeCompare(String(a.at)))
  const queued = indexer ? indexer.enqueue(changed.slice(0, maxEnqueue)) : 0
  return { desired: desired.length, existing: existing.length, stale: stale.length, pruned: prune, changed: changed.length, queued, remaining: Math.max(0, changed.length - queued), ...(includeRows?{rows:existing.filter(row=>!staleKeys.has(row.key))}:{}) }
}

// ── 语义检索（余弦；同义扩展靠向量本身，不再堆同义词表） ──
export function semanticHits(rows, queryVector, { kind, limit = 8, minScore = 0.42, excludeIds, model } = {}) {
  if (!queryVector || !Array.isArray(rows)) return []
  const out = []
  for (const row of rows) {
    if (kind && row.kind !== kind) continue
    if (model && row.model !== model) continue
    if (excludeIds?.has(row.refId)) continue
    if (!validVector(row.vector) || row.vector.length !== queryVector.length) continue
    const score = cosine(queryVector, row.vector)
    if (score >= minScore) out.push({ row, score })
  }
  return out.sort((a, b) => b.score - a.score).slice(0, limit)
}

// ── 自动预检索：关键词/语义/近期/长期四路并行（本地），去重排序选 2-3 段 ──
// 无相关宁缺不凑（0 段合法）；rerank 失败跳过；语义路无向量时纯关键词。
export async function runHistoryPreRetrieval({
  index, text, recent = [], now = Date.now(), excludeIds, queryVector = null,
  messageRows = [], model = '', rerank = null, budget = 1800, maxSegments = 3,
  semanticIncomplete = false, timeZone,
} = {}) {
  const started = Date.now()
  const query = String(text || '')
  // 明确时间问句（昨天说的…）四路都受同一范围约束，不拿今天的同词
  // 原文替代；今天/最近等当下词不硬锁（P1-12，见 parseRecallTimeRange）。
  const range = parseRecallTimeRange(query, now, timeZone)
  const inRange = at => { if (!range) return true; const t = Date.parse(at || ''); return Number.isFinite(t) && t >= range.from && t < range.to }
  const semantic = semanticHits(range?messageRows.filter(row=>inRange(row.at)):messageRows, queryVector, { kind: 'message', limit: 8, excludeIds, model: model || undefined })
  const prepared = index?.prepare
    ? await index.prepare(query,recent,{now,excludeIds,timeZone},semantic.map(({row})=>({sessionId:row.sessionId,refId:row.refId})))
    : null
  const keyword = prepared?.keyword || (index ? historyPreflight(index, query, recent, { now, excludeIds, budget: 100000, timeZone }) : { hits: [], diagnostic: null })
  const merged = new Map()
  const add = (hit, lane, patch) => {
    const key = (hit.sessionId || '') + '\u0000' + hit.id
    const prior = merged.get(key) || {
      id: hit.id, sessionId: hit.sessionId || '', title: hit.title || '', role: hit.role || '',
      at: hit.at || '', content: String(hit.content || '').slice(0, 500),
      lanes: new Set(), keywordScore: 0, similarity: 0, visibility: '',
    }
    prior.lanes.add(lane)
    Object.assign(prior, patch)
    if (!prior.content && hit.content) prior.content = String(hit.content).slice(0, 500)
    merged.set(key, prior)
  }
  for (const hit of keyword.hits || []) add(hit, 'keyword', {
    keywordScore: hit.score || 0, visibility: hit.visibility || '',
    // 泛问分段样本标记透传：段数上限与行截长都按样本口径（P1-8），
    // 不再被 maxSegments=3 砍回最后 3 条。
    ...(hit.timeFallback ? { timeFallback: true } : {}),
  })
  // 关键词路的 searchable 弱命中也进候选池（与语义互证时可升级），但单独不注入。
  if (index) {
    try {
      for (const hit of (prepared?.weak ?? index.search(query, { limit: 10, excludeIds, ...(range ? { from: range.from, to: range.to } : {}) }))) {
        if (!merged.has((hit.sessionId || '') + '\u0000' + hit.id)) add(hit, 'keyword', { keywordScore: hit.score || 0, visibility: hit.visibility || '' })
      }
    } catch { /* 索引异常只丢这一路 */ }
  }
  for (const [semanticIndex,{ row, score }] of semantic.entries()) {
    if (excludeIds?.has(row.refId) || !inRange(row.at)) continue
    // 向量行是旧快照：入上下文前按当前索引状态复核。已删/已排除/私密来源
    // 已不在索引里，一律不注入；仍在的用当前原文，不用旧 snippet。
    const current = prepared ? prepared.current[semanticIndex] : index?.get ? index.get(row.sessionId, row.refId, query) : null
    if (index && !current) continue
    if (current && !inRange(current.at)) continue
    add({ id: row.refId, sessionId: row.sessionId, title: current?.title || row.title, role: current?.role || row.role,
      at: current?.at || row.at, content: current?.content || row.snippet },
      'semantic', { similarity: score })
  }
  const candidates = [...merged.values()].map(item => {
    const atMs = Date.parse(item.at || '') || 0
    const ageDays = atMs ? Math.max(0, (now - atMs) / DAY) : null
    if (ageDays !== null && ageDays <= 7) item.lanes.add('recent')
    if (ageDays !== null && ageDays > 30) item.lanes.add('longTerm')
    const kw = Math.min(1, item.keywordScore / 8)
    const timeFactor = ageDays === null ? 0.85 : 0.6 + 0.4 * Math.pow(0.5, ageDays / 90)
    item.score = (0.55 * item.similarity + 0.45 * kw) * timeFactor + 0.04 * Math.max(0, item.lanes.size - 1)
    item.strong = item.visibility === 'inject' || item.similarity >= 0.5 || (item.similarity >= 0.42 && item.keywordScore > 0)
    return item
  }).sort((a, b) => b.score - a.score)
  let rerankUsed = false
  const pool = candidates.filter(item => item.strong).slice(0, 8)
  if (rerank && pool.length > 1) {
    const ranked = await Promise.resolve().then(() => rerank(pool.map(item => item.content))).catch(() => null)
    if (Array.isArray(ranked) && ranked.length) {
      rerankUsed = true
      for (const { index: i, score } of ranked) if (pool[i]) pool[i].rerankScore = score
      for (const item of pool) if (item.rerankScore !== undefined) item.score = 0.55 * item.rerankScore + 0.45 * item.score
      pool.sort((a, b) => b.score - a.score)
    }
  }
  const selected = [], filtered = []
  let used = 0
  // 证据线冷却（P1-10 历史路）：强命中（关键词 inject/语义高相似）是
  // 证据，话题问句（「耳机找到了吗」）豁免、提及只挡紧邻一轮；
  // 分段样本是 ambient 吃满窗口（泛问本身明确问旧事已豁免）。
  // 泛问分段样本需要全天覆盖：段数上限放宽到样本数（R4 短句座位后
  // 至多 12），普通话题召回仍守 maxSegments；样本行按条数动态截短，
  // 总预算不变。
  const fallbackCount = candidates.filter(item => item.timeFallback && item.strong).length
  const segmentCap = Math.max(maxSegments, Math.min(12, fallbackCount))
  const fallbackClip = Math.min(220, Math.max(70, Math.floor(budget / Math.max(1, segmentCap)) - 30))
  // 预算优先级：明确时间范围（昨天）与强相关先装，弱近期后装，
  // 不让弱 recent 先占满预算把昨天材料挤掉。同档内保持原排序
  // （含 rerank 结果）。
  const priority = item => (range && inRange(item.at) ? 2 : 0) +
    (item.similarity >= 0.6 || item.keywordScore >= 4 || item.visibility === 'inject' ? 1 : 0)
  // 重排结果决定实际入选顺序：先按重排后的 pool 顺序选，再补 pool 外的强候选。
  const baseOrdered = rerankUsed ? [...pool, ...candidates.filter(item => !pool.includes(item))] : candidates
  const ordered = baseOrdered.map((item, index) => ({ item, index }))
    .sort((a, b) => priority(b.item) - priority(a.item) || a.index - b.index).map(row => row.item)
  for (const item of ordered) {
    if (!item.strong) { filtered.push({ id: item.id, title: item.title, reason: '相关性不足（关键词弱命中且语义未达阈值）' }); continue }
    if (selected.length >= segmentCap) { filtered.push({ id: item.id, title: item.title, reason: '超过预检索段数上限（' + segmentCap + '）' }); continue }
    const line = '· [' + (item.role === 'user' ? '用户' : '助手') + (item.at ? ' ' + String(item.at).slice(0, 10) : '') +
      (item.title ? ' · ' + item.title.slice(0, 24) : '') + '] ' +
      (item.timeFallback ? item.content.slice(0, fallbackClip) : item.content)
    if (used + line.length > budget) { filtered.push({ id: item.id, title: item.title, reason: '预检索预算不足' }); continue }
    used += line.length
    selected.push({ ...item, lanes: [...item.lanes], line })
  }
  const laneCount = lane => candidates.filter(item => item.lanes.has(lane)).length
  return {
    context: selected.length ? '\n' + selected.map(item => item.line).join('\n') : '',
    hits: selected,
    diagnostic: {
      searched: candidates.length, injected: selected.length, chars: used, budget,
      outcome: selected.length ? 'injected' : semanticIncomplete ? 'incomplete' : candidates.length ? 'below-threshold' : 'no-hit',
      semanticIncomplete: !!semanticIncomplete, timeRange: range,
      lanes: { keyword: laneCount('keyword'), semantic: laneCount('semantic'), recent: laneCount('recent'), longTerm: laneCount('longTerm') },
      semanticAvailable: !!queryVector, rerankUsed,
      terms: historyTokens(query).slice(0, 20),
      filtered: filtered.slice(0, 30),
      anchors: selected.map(item => ({ sessionId: item.sessionId, messageId: item.id, at: item.at, role: item.role })),
      elapsedMs: Date.now() - started,
    },
  }
}

