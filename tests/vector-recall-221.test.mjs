import test from 'node:test'
import assert from 'node:assert/strict'
import 'fake-indexeddb/auto'
import {
  resolveVectorTarget, normalizeVectorConfig, embedBatch, embedQuery, rerankDocuments,
  createVectorStore, createVectorIndexer, syncVectorIndex, messageVectorItems,
  semanticHits, runHistoryPreRetrieval, vectorModelKey,
} from '../src/vectorRecall.mjs'
import { createHistoryIndex } from '../src/historyIndex.mjs'

const siliconVendor = { id: 'siliconflow', name: '硅基流动', endpoint: 'https://api.siliconflow.cn/v1', keys: [{ value: 'sk-test' }], models: [] }
const target = resolveVectorTarget({ vendors: [siliconVendor], config: { enabled: true, rerank: true } }).target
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


test('热区权威同步保留已冻结原话向量，只清确实无来源的旧向量',async()=>{
 const person='archive-vector'
 const rows=[{key:'hot',kind:'message',person,refId:'m-hot',sessionId:'c',model:'m',hash:'x'},{key:'cold',kind:'message',person,refId:'m-cold',sessionId:'c',model:'m',hash:'x'},{key:'orphan',kind:'message',person,refId:'m-deleted',sessionId:'c',model:'m',hash:'x'}]
 const deleted=[]
 const store={getAll:async()=>rows,deleteKeys:async keys=>deleted.push(...keys)}
 const out=await syncVectorIndex({person,desired:[{key:'hot',kind:'message',person,refId:'m-hot',sessionId:'c',model:'m',text:'hot'}],kinds:['message'],store,authoritative:true,preserveStale:r=>r.refId==='m-cold'})
 assert.deepEqual(deleted,['orphan'])
 assert.equal(out.stale,1)
})

test('向量在途队列去重：相同 16 条二次同步不会重复请求，编辑版只生成最新一次', async () => {
  let resume
  const held=new Promise(r=>resume=r),requests=[],saved=[]
  const items=Array.from({length:16},(_,i)=>({key:'a-'+i,person:'a',model:'m',kind:'message',text:'长聊天原文 '+i}))
  const indexer=createVectorIndexer({target,store:{putMany:async rows=>{saved.push(...rows)}},minIntervalMs:0,
    fetchImpl:async(_,init)=>{const input=JSON.parse(init.body).input;requests.push(input);if(requests.length===1)await held;return okJson({data:input.map((_,index)=>({index,embedding:[1,2]}))})}})
  assert.equal(indexer.enqueue(items),16)
  assert.equal(indexer.enqueue(items),0)
  const changed={...items[0],text:'已更正的新原文'}
  assert.equal(indexer.enqueue([changed]),1)
  assert.equal(indexer.enqueue([changed]),0)
  resume();await indexer.whenIdle()
  assert.equal(requests.flat().length,17)
  assert.equal(saved.length,16)
  assert.equal(saved.find(row=>row.key===changed.key).snippet,changed.text)
})

test('限制历史补索引积压，停用向量后未发批次不出门；权威同步撤下已删任务',async()=>{
  let resume
  const held=new Promise(r=>resume=r),requests=[],saved=[]
  let enabled=true
  const items=Array.from({length:100},(_,i)=>({key:'b-'+i,person:'b',model:'m',kind:'message',text:'生活记录 '+i}))
  const indexer=createVectorIndexer({target,store:{putMany:async rows=>{saved.push(...rows)}},maxPending:64,minIntervalMs:0,canSubmit:()=>enabled,
    fetchImpl:async(_,init)=>{const input=JSON.parse(init.body).input;requests.push(input);await held;return okJson({data:input.map((_,index)=>({index,embedding:[1,2]}))})}})
  assert.equal(indexer.enqueue(items),64)
  assert.equal(indexer.pendingCount,48)
  const wanted=new Map(items.slice(16).map(row=>[row.key,row]))
  indexer.reconcile('b',new Set(['message']),wanted)
  enabled=false
  resume();await indexer.whenIdle()
  assert.equal(requests.length,1)
  assert.equal(saved.length,0,'已撤权/删的在途结果不落盘')
})

test('参数被拒或本地落盘失败，不重发已付费向量请求',async()=>{
  for(const failure of ['400','disk']){
    let calls=0
    const indexer=createVectorIndexer({target,store:{putMany:async()=>{throw Error('写盘失败')}},minIntervalMs:0,sleep:async()=>{},
      fetchImpl:async(_,init)=>{calls++;const input=JSON.parse(init.body).input;return failure==='400'?{ok:false,status:400}:okJson({data:input.map((_,index)=>({index,embedding:[1,2]}))})}})
    const items=Array.from({length:32},(_,i)=>({key:'c-'+i,person:'c',model:'m',kind:'message',text:'回忆数据 '+i}))
    indexer.enqueue(items);await indexer.whenIdle()
    assert.equal(calls,1,failure)
    assert.equal(indexer.enqueue(items),0,'失败退避期间不重新排队')
  }
})

test('同一坏向量线路的查询和历史索引共享冷却，390 次尝试只实际请求一次',async()=>{
  let calls=0;const usage=[]
  const fetchImpl=async(_,init)=>{
    calls++
    const input=JSON.parse(init.body).input
    if(init.headers.Authorization==='Bearer new-key')return okJson({data:input.map((_,index)=>({index,embedding:[1,2]}))})
    return {ok:false,status:401}
  }
  await assert.rejects(embedQuery(target,'历史查询',fetchImpl,info=>usage.push(info)),/401/)
  const indexer=createVectorIndexer({target,fetchImpl,store:{putMany:async()=>{}},minIntervalMs:0,sleep:async()=>{},onUsage:info=>usage.push(info)})
  const items=Array.from({length:64},(_,i)=>({key:'d-'+i,person:'d',kind:'message',text:'日常聊天原文 '+i,model:'m'}))
  for(let i=0;i<389;i++){
    if(i%2){indexer.enqueue(items);await indexer.whenIdle()}
    else await assert.rejects(embedQuery(target,'历史查询',fetchImpl,info=>usage.push(info)),/冷却/)
  }
  assert.equal(calls,1)
  assert.equal(usage.length,1,'未发出的冷却跳过不应计入费用或失败次数')
  assert.ok(usage[0].pausedUntil>Date.now())
  assert.deepEqual(await embedQuery({...target,apiKey:'new-key'},'历史查询',fetchImpl),[1,2])
  assert.equal(calls,2,'换正确 Key 可立即恢复')
})
test('持续网络故障两次即退避，回包无效也计为失败而非成功',async()=>{
  for(const mode of ['network','malformed']){
    let calls=0;const usage=[]
    const fetchImpl=async()=>{
      calls++
      if(mode==='network')throw Error('离线')
      return okJson({data:[],usage:{total_tokens:3}})
    }
    const query=()=>embedQuery(target,'旧日回忆',fetchImpl,info=>usage.push(info))
    for(let i=0;i<10;i++)await assert.rejects(query())
    assert.equal(calls,2,mode)
    assert.equal(usage.length,2)
    assert.equal(usage.every(row=>!row.ok),true)
    assert.ok(usage[1].pausedUntil>Date.now())
    if(mode==='malformed')assert.equal(usage[1].usage.total_tokens,3)
  }
})
