import test from 'node:test'
import assert from 'node:assert/strict'
import 'fake-indexeddb/auto'
import {
  resolveVectorTarget, normalizeVectorConfig, embedBatch, rerankDocuments,
  createVectorStore, createVectorIndexer, syncVectorIndex, messageVectorItems,
  memoryVectorItems, semanticHits, runHistoryPreRetrieval, vectorModelKey,
  buildRecallDebugRecord, appendRecallDebug,
} from '../src/vectorRecall.mjs'
import { createHistoryIndex } from '../src/historyIndex.mjs'
import { selectMemoryRecall, RECALL_QUOTA, recallTimeFactor } from '../src/memoryRecall.mjs'
import { readMemoryDebugRecords } from '../src/memoryDebug.mjs'

const siliconVendor = { id: 'siliconflow', name: '硅基流动', endpoint: 'https://api.siliconflow.cn/v1', keys: [{ value: 'sk-test' }], models: [] }
const target = resolveVectorTarget({ vendors: [siliconVendor], config: { enabled: true } }).target
const okJson = body => ({ ok: true, status: 200, json: async () => body, text: async () => '' })

test('221 向量目标：默认关（隐私需主动开）、无 Key 自动关、单独 Key 优先、复用硅基流动', () => {
  assert.equal(normalizeVectorConfig(null).enabled, false, '默认关')
  assert.equal(normalizeVectorConfig({}).enabled, false, '未主动开不外发')
  assert.equal(resolveVectorTarget({ vendors: [siliconVendor], config: {} }).target, null, '有 Key 也默认关')
  const noKey = resolveVectorTarget({ vendors: [], config: { enabled: true } })
  assert.equal(noKey.target, null); assert.match(noKey.reason, /无可用 Key/)
  const reused = resolveVectorTarget({ vendors: [siliconVendor], config: { enabled: true } })
  assert.equal(reused.source, 'siliconflow-vendor')
  assert.equal(reused.target.model, 'BAAI/bge-m3')
  assert.equal(reused.target.rerankModel, 'BAAI/bge-reranker-v2-m3')
  assert.equal(reused.target.embeddingsUrl, 'https://api.siliconflow.cn/v1/embeddings')
  const separate = resolveVectorTarget({ vendors: [siliconVendor], config: { enabled: true, apiKey: 'sk-own' } })
  assert.equal(separate.source, 'separate'); assert.equal(separate.target.apiKey, 'sk-own')
  assert.equal(resolveVectorTarget({ vendors: [siliconVendor], config: { enabled: false } }).target, null, '开关可关')
  assert.equal(resolveVectorTarget({ vendors: [siliconVendor], config: { enabled: true, rerank: false } }).target.rerankUrl, '', 'rerank 可关')
  const slot = resolveVectorTarget({ vendors: [{ id: 'other', endpoint: 'https://example.com/v1', keys: [{ value: 'k' }] }], config: { enabled: true }, embedSlot: { vendorId: 'other', model: 'embed-x' } })
  assert.equal(slot.source, 'embed-slot'); assert.equal(slot.target.model, 'embed-x')
})

test('221 embedBatch/rerank mock fetch：形状校验与失败跳过', async () => {
  const seen = []
  const fetchImpl = async (url, init) => {
    seen.push([url, JSON.parse(init.body)])
    if (url.endsWith('/embeddings')) return okJson({ data: [{ index: 1, embedding: [0, 1] }, { index: 0, embedding: [1, 0] }] })
    return okJson({ results: [{ index: 1, relevance_score: 0.9 }, { index: 0, relevance_score: 0.2 }] })
  }
  assert.deepEqual(await embedBatch(target, ['甲', '乙'], fetchImpl), [[1, 0], [0, 1]], '按 index 还原次序')
  assert.equal(seen[0][1].model, 'BAAI/bge-m3')
  assert.deepEqual(await rerankDocuments(target, '问', ['甲', '乙'], fetchImpl), [{ index: 1, score: 0.9 }, { index: 0, score: 0.2 }])
  assert.equal(seen[1][1].model, 'BAAI/bge-reranker-v2-m3')
  assert.equal(await rerankDocuments(target, '问', ['甲'], async () => { throw Error('断网') }), null, 'rerank 失败跳过')
  assert.equal(await rerankDocuments(target, '问', ['甲'], async () => ({ ok: false, status: 500 })), null)
  await assert.rejects(embedBatch(target, ['甲'], async () => ({ ok: false, status: 429 })), /HTTP 429/)
})

test('221 增量索引：分批限速、失败重试、存 IndexedDB、删除清行、L3/敏感不入', async () => {
  const store = createVectorStore()
  const person = 'vec-test-' + Date.now()
  const conversations = [{ id: 'c1', title: '日常', messages: [
    { id: 'm1', role: 'user', content: '周六去江边看日落记得带相机', at: '2026-12-01T10:00:00Z' },
    { id: 'm2', role: 'assistant', content: '好，我提前把胶片相机充好电', at: '2026-12-01T10:01:00Z' },
    { id: 'm3', role: 'user', content: '这是私密内容不要外发啊', privacyLevel: 'L3_intimate', at: '2026-12-01T10:02:00Z' },
    { id: 'm4', role: 'user', content: '我的密码是 hunter2 别记', at: '2026-12-01T10:03:00Z' },
  ] }]
  const model = vectorModelKey(target)
  const desired = messageVectorItems({ person, conversations, model })
  assert.deepEqual(desired.map(i => i.refId), ['m1', 'm2'], 'L3 与含密码文本不进向量库')
  let calls = 0
  const sleeps = []
  const fetchImpl = async (url, init) => {
    calls++
    if (calls === 1) throw Error('断网') // 首批失败重试
    const input = JSON.parse(init.body).input
    return okJson({ data: input.map((_, index) => ({ index, embedding: [1, index] })) })
  }
  const indexer = createVectorIndexer({ target, store, fetchImpl, batchSize: 1, minIntervalMs: 1000, sleep: async ms => { sleeps.push(ms) } })
  const first = await syncVectorIndex({ person, desired, kinds: ['message'], store, indexer })
  assert.equal(first.queued, 2)
  await indexer.whenIdle()
  assert.equal(indexer.stats.indexed, 2); assert.equal(indexer.stats.failed, 0)
  assert.ok(sleeps.some(ms => ms >= 600), '失败退避重试')
  assert.ok(sleeps.some(ms => ms > 0 && ms <= 1000), '批次间限速')
  let rows = await store.getAll(person)
  assert.equal(rows.length, 2); assert.equal(rows[0].model, model)
  // 无变更再同步不重复入队；删掉 m2 后清行
  const again = await syncVectorIndex({ person, desired, kinds: ['message'], store, indexer })
  assert.equal(again.changed, 0)
  const shrunk = await syncVectorIndex({ person, desired: desired.slice(0, 1), kinds: ['message'], store, indexer, authoritative: true })
  assert.equal(shrunk.stale, 1)
  rows = await store.getAll(person)
  assert.deepEqual(rows.map(r => r.refId), ['m1'], '已删消息向量行清除')
  // 记忆项：已删/撤回/L3 不入
  const memItems = memoryVectorItems({ person, model, records: [
    { id: 'a', title: '偏好', content: '喜欢桂花糯米藕', lifecycle: 'active' },
    { id: 'b', title: '删', content: '已删除的记忆内容', lifecycle: 'active', deletedAt: '2026-12-02' },
    { id: 'c', title: '私', content: '私密记忆内容啊', lifecycle: 'active', privacyLevel: 'L3_intimate' },
    { id: 'd', title: '撤', content: '被撤回的事实内容', lifecycle: 'active', factState: 'retracted' },
    { id: 'e', title: '工资', content: '工资每月一万二', lifecycle: 'active', sensitive: true },
    { id: 'f', title: '玩笑', content: '工资一个月一百万哈哈', lifecycle: 'active', factKind: 'joke' },
  ] })
  assert.deepEqual(memItems.map(i => i.refId), ['a'])
})

test('221 预检索：语义同义命中、选2-3段带日期来源、无相关宁缺、rerank 重排', async () => {
  const now = Date.parse('2026-12-19T12:00:00Z')
  const index = createHistoryIndex()
  index.sync([{ id: 'c1', title: '江边', messages: [
    { id: 'old1', role: 'user', content: '上次在江边看夕阳，胶片相机拍了好多', at: '2026-10-01T18:00:00Z' },
    { id: 'old2', role: 'assistant', content: '夕阳那张我洗出来贴墙上了', at: '2026-10-01T18:05:00Z' },
    { id: 'noise', role: 'user', content: '今天超市纸巾打折买了两提', at: '2026-12-18T09:00:00Z' },
  ] }])
  // 查询说「日落」，原文说「夕阳」：关键词弱，语义向量强（同义靠向量）
  const rows = [
    { key: 'k1', person: 'p', kind: 'message', refId: 'old1', sessionId: 'c1', role: 'user', at: '2026-10-01T18:00:00Z', title: '江边', snippet: '上次在江边看夕阳，胶片相机拍了好多', model: 'm', vector: [1, 0] },
    { key: 'k2', person: 'p', kind: 'message', refId: 'noise', sessionId: 'c1', role: 'user', at: '2026-12-18T09:00:00Z', title: '江边', snippet: '今天超市纸巾打折买了两提', model: 'm', vector: [0, 1] },
  ]
  const pre = await runHistoryPreRetrieval({ index, text: '还记得江边日落那次吗', now, queryVector: [0.98, 0.2], messageRows: rows, model: 'm' })
  assert.ok(pre.hits.some(h => h.id === 'old1'), '语义命中同义旧话')
  assert.ok(!pre.hits.some(h => h.id === 'noise'), '无关不凑')
  assert.ok(pre.hits.length <= 3)
  assert.match(pre.context, /2026-10-01/)
  assert.equal(pre.diagnostic.lanes.semantic, 1)
  assert.ok(pre.diagnostic.filtered.length >= 0)
  // 无向量降级纯关键词仍可命中
  const kwOnly = await runHistoryPreRetrieval({ index, text: '胶片相机夕阳', now })
  assert.ok(kwOnly.hits.length >= 1); assert.equal(kwOnly.diagnostic.semanticAvailable, false)
  // 完全无关：0 段
  const none = await runHistoryPreRetrieval({ index, text: '量子纠缠实验数据', now, queryVector: [0, 1], messageRows: rows.map(r => ({ ...r, vector: [1, 0] })), model: 'm' })
  assert.equal(none.hits.length, 0); assert.equal(none.context, '')
  // rerank 失败跳过不影响结果；rerank 成功参与排序
  const rerankFail = await runHistoryPreRetrieval({ index, text: '江边日落', now, queryVector: [0.98, 0.2], messageRows: rows, model: 'm', rerank: async () => null })
  assert.equal(rerankFail.diagnostic.rerankUsed, false); assert.ok(rerankFail.hits.length >= 1)
  const hits = semanticHits(rows, [1, 0], { kind: 'message', model: 'm' })
  assert.deepEqual(hits.map(h => h.row.refId), ['old1'])
})

test('221 配额：近期4/语义3/稳定2/未完成1，时间权重与过滤原因', () => {
  assert.deepEqual(RECALL_QUOTA, { recent: 4, facts: 3, stable: 2, unfinished: 1 })
  const now = Date.parse('2026-12-19T12:00:00Z'), DAY = 86400000
  assert.ok(recallTimeFactor(now - DAY, now) > recallTimeFactor(now - 360 * DAY, now), '越近权重越高')
  assert.ok(recallTimeFactor(now - 3600 * DAY, now) >= 0.55, '老事实有地板')
  const rec = (id, extra = {}) => ({ id, title: id, content: '桂花糯米藕的做法', keywords: '桂花糯米藕', lifecycle: 'active', createdAt: new Date(now - 90 * DAY).toISOString(), ...extra })
  const records = [
    ...[1, 2, 3].map(i => rec('pin' + i, { tier: 'pinned', activityTier: 'pinned' })),
    ...[1, 2, 3, 4, 5].map(i => rec('recent' + i, { occurredAt: new Date(now - i * 3600000).toISOString() })),
    ...[1, 2, 3, 4].map(i => rec('fact' + i)),
    rec('todo1', { keywords: '桂花糯米藕,未完成', occurredAt: new Date(now - 30 * DAY).toISOString() }),
    rec('todo2', { keywords: '桂花糯米藕,待办', occurredAt: new Date(now - 31 * DAY).toISOString() }),
    { id: 'irrelevant', title: '无关', content: '超市纸巾打折', lifecycle: 'active', createdAt: new Date(now - DAY).toISOString() },
    { id: 'gone', title: '已删', content: '桂花糯米藕', keywords: '桂花糯米藕', lifecycle: 'active', deletedAt: new Date(now).toISOString() },
  ]
  const result = selectMemoryRecall(records, '桂花糯米藕', { now, budget: 8000 })
  const byChannel = Object.fromEntries(Object.entries(Object.groupBy(result.hits, h => h.channel)).map(([k, v]) => [k, v.length]))
  assert.deepEqual(byChannel, { stable: 2, unfinished: 1, recent: 4, facts: 3 })
  assert.ok(!result.hits.some(h => h.record.id === 'gone' || h.record.id === 'irrelevant'), '已删/无关不召回')
  assert.ok(result.filtered.some(f => f.id === 'irrelevant' && /相关性不足/.test(f.reason)), '过滤原因可查')
  assert.ok(result.filtered.some(f => /配额/.test(f.reason)), '超配额原因可查')
  assert.ok(result.terms.length > 0)
  // 语义相似单独可进语义历史（同义扩展靠向量）
  const semantic = selectMemoryRecall(
    [{ id: 's1', title: '夕阳', content: '江边夕阳很美', lifecycle: 'active', embedding: [1, 0], embedModel: 'm', createdAt: new Date(now - 60 * DAY).toISOString() }],
    '日落', { now, vector: [0.95, 0.31], cosine: (a, b) => a[0] * b[0] + a[1] * b[1], model: 'm' })
  assert.equal(semantic.hits[0]?.channel, 'facts')
})

test('221 调试记录：写入 G3 约定 key，面板可读回', () => {
  const store = new Map()
  const storage = { getItem: k => store.get(k) ?? null, setItem: (k, v) => store.set(k, v) }
  for (let i = 0; i < 35; i++) {
    appendRecallDebug(storage, 'p1', buildRecallDebugRecord({
      person: 'p1', conversationId: 'c1', query: '桂花', terms: ['桂花'],
      layers: [{ name: '记忆召回', text: '· 桂花糯米藕' }, { name: '历史预检索', text: '' }],
      hits: [{ id: 'a', title: '偏好', channel: 'facts', score: 1.2 }],
      selected: [{ id: 'a', title: '偏好', channel: 'facts', score: 1.2 }],
      filtered: [{ id: 'b', title: '无关', reason: '相关性不足（宁缺不凑）' }],
      durationMs: 42, vector: { enabled: true, source: 'siliconflow-vendor', model: 'BAAI/bge-m3', rerankUsed: false, degraded: '' },
    }))
  }
  const records = readMemoryDebugRecords(storage, 'p1')
  assert.equal(records.length, 30, '只留最近 30 轮')
  assert.equal(records[0].terms[0], '桂花')
  assert.equal(records[0].selected[0].id, 'a')
  assert.equal(records[0].filtered[0].reason, '相关性不足（宁缺不凑）')
  assert.ok(records[0].layers[0].tokens > 0, '各层 token 估算')
  assert.equal(records[0].durationMs, 42)
})

test('预检按消息 ID 排除本轮提问，不按文本抹掉历史真实同句（关键词和向量）',async()=>{
 const query='还记得蓝猫便利店旧约定那次吗？'
 const earlier={id:'previous',role:'user',content:query,at:'2026-11-21T10:00:00Z'}
 const current={id:'current',role:'user',content:query,at:'2026-12-22T10:00:00Z'}
 const answer={id:'answer',role:'assistant',content:'蓝猫便利店旧约定：周末见。',at:'2026-11-21T10:01:00Z'}
 const index=createHistoryIndex()
 index.sync([{id:'old',title:'旧窗',messages:[earlier,answer]},{id:'here',title:'新窗',messages:[current]}])
 const messageRows=[earlier,current].map((m,i)=>({key:m.id,person:'p',kind:'message',refId:m.id,sessionId:i?'here':'old',role:'user',at:m.at,snippet:query,model:'m',vector:[1,0]}))
 for(const semantic of [false,true]){
  const pre=await runHistoryPreRetrieval({index,text:query,now:Date.parse(current.at),excludeIds:new Set([current.id]),model:'m',...(semantic?{queryVector:[1,0],messageRows}:{})})
  assert.ok(pre.hits.some(h=>h.id===earlier.id))
  assert.ok(!pre.hits.some(h=>h.id===current.id))
  assert.match(pre.context,/2026-11-21/)
  assert.doesNotMatch(pre.context,/2026-12-22/)
 }
})

test('仅相关事实的冷却来源ID交给历史路，不挡无关、明确追忆或指定日期以外的事实来源',()=>{
 const now=Date.parse('2026-12-22T10:00:00Z')
 const base={lifecycle:'active',createdAt:'2026-07-11T00:00:00Z',updatedAt:'2026-07-11T00:00:00Z',lastRecalledAt:new Date(now-1000).toISOString()}
 const rows=[
   {...base,id:'mint',title:'小手机外壳',content:'想做的小手机外壳用薄荷绿，还没有开始做。',keywords:'小手机，外壳',sourceMessageIds:['dated-origin']},
   {...base,id:'other',title:'胶片相机',content:'相机用蓝色',keywords:'相机，胶片',sourceMessageIds:['unrelated-origin']},
   {...base,id:'current',title:'小手机电池',content:'小手机电池现在有新进展',keywords:'小手机，电池',updatedAt:new Date(now).toISOString(),sourceMessageIds:['updated-origin']},
 ]
 const pick=query=>selectMemoryRecall(rows,query,{now})
 const mention=pick('我又看到别人搞小手机了')
 assert.deepEqual(mention.cooledSourceIds,['dated-origin'])
 assert.ok(!mention.hits.some(hit=>hit.record.id==='mint'))
 assert.ok(pick('以前聊的那个小手机，想用什么颜色？').hits.some(hit=>hit.record.id==='mint'))
 assert.deepEqual(pick('以前聊的那个小手机，想用什么颜色？').cooledSourceIds,[])
 assert.deepEqual(pick('前些天聊的那个小手机，想用什么颜色？').cooledSourceIds,[])
})
