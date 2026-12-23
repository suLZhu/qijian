import test from 'node:test'
import assert from 'node:assert/strict'
import 'fake-indexeddb/auto'
import { LEGACY_MEMORY_KEY, restoreLocalMemories, warmupLocalMemory } from '../src/memoryDatabase.mjs'
import { localHandle } from '../src/localBackend.mjs'
import { buildBackupPayload } from '../src/backupService.mjs'
import { executeBackupRestore } from '../src/backupRestore.mjs'
import { fetchMemoryRecordsWithin, rankMemoryRecords } from '../src/memoryPages.mjs'
import { memorySourceWindow, relativeMemoryTime } from '../src/memorySource.mjs'
import { selectMemoryRecall } from '../src/memoryRecall.mjs'
import { eligibleForRecall, recordMemoryRecall } from '../src/memoryActivity.mjs'

const storage = new Map()
globalThis.localStorage = {
  getItem: key => storage.get(key) ?? null,
  setItem: (key, value) => storage.set(key, value),
  removeItem: key => storage.delete(key),
  key: index => [...storage.keys()][index] ?? null,
  get length() { return storage.size },
}
const first = {person:'first',id:'shared',title:'茉莉花茶',content:'喜欢茉莉花茶',lifecycle:'active',createdAt:'2020-01-01T00:00:00Z',sourceConversationId:'chat',sourceMessageIds:['m2','m3']}
const second = {...first,person:'second',content:'另一位助手的记录'}
const endpoint = '/api/memory/records/shared'
const call = async (path, method, data) => {
  const response = await localHandle(path, {method, ...(data ? {body:JSON.stringify(data)} : {})})
  return {status:response.status, ...(await response.json())}
}

test('启动迁移、聊天唤醒、记忆管理和备份共用一个本机数据库', async () => {
  storage.set(LEGACY_MEMORY_KEY, '{')
  assert.equal((await call(endpoint + '?person=first')).status, 500)
  assert.equal(storage.get(LEGACY_MEMORY_KEY), '{')
  const legacy = JSON.stringify([first,second])
  storage.set(LEGACY_MEMORY_KEY, legacy)
  await warmupLocalMemory()
  assert.equal((await call(endpoint)).status, 400)
  assert.equal((await call(endpoint + '?person=third')).status, 404)

  const candidates = await fetchMemoryRecordsWithin('first',undefined,{fetchApi:localHandle,recall:true})
  assert.deepEqual(candidates.map(record => [record.person, record.activityTier]), [['first','archived']])
  const ranked = rankMemoryRecords(candidates,'茉莉花茶',null)
  assert.equal(ranked[0].record.id,'shared')
  await call('/api/memory/recall','POST',{person:'first',ids:['shared']})
  const awake = (await call(endpoint + '?person=first')).record
  assert.equal(awake.activityTier,'hot')
  assert.equal(awake.wakeCount,1)
  assert.equal((await call(endpoint + '?person=second')).record.wakeCount,0)

  await call(endpoint,'PATCH',{person:'first',activityTier:'pinned'})
  await call(endpoint + '/transition','POST',{person:'second',lifecycle:'archived'})
  const archived = await fetchMemoryRecordsWithin('second',undefined,{fetchApi:localHandle,recall:true})
  assert.equal(archived[0].tier,'archived')
  assert.deepEqual(selectMemoryRecall(archived,'全无相关查询').hits,[])
  const payload = await buildBackupPayload('memory',['first'],{localMode:true})
  const exported = JSON.parse(payload.data.local[LEGACY_MEMORY_KEY])
  assert.equal(exported.length,2)
  assert.equal(exported.find(row=>row.person==='first').activityTier,'pinned')
  assert.equal(exported.find(row=>row.person==='second').lifecycle,'archived')

  const edited = {...awake, content:'恢复内容'}
  await assert.rejects(executeBackupRestore({
    storage:localStorage, local:{'ai-home.memoryAuto':'replaced'},
    memoryBackup:JSON.stringify([edited]),
    applyIndexed:async()=>async()=>{},
    syncServer:async()=>{ throw Error('恢复失败') },
  }),/恢复失败/)
  assert.equal((await call(endpoint + '?person=first')).record.activityTier,'pinned')
  assert.equal(storage.get(LEGACY_MEMORY_KEY),legacy)
  assert.equal(storage.has('ai-home.memoryAuto'),false)
  await restoreLocalMemories(JSON.stringify([edited]))
  assert.equal((await call(endpoint + '?person=first')).record.content,'恢复内容')
  assert.equal((await call(endpoint + '?person=second')).record.content,second.content)
  assert.equal(storage.get(LEGACY_MEMORY_KEY),legacy)
})

test('原文只能从该助手的来源会话取出，可扩展上下文', () => {
  const messages = Array.from({length:6},(_,i)=>({id:'m'+i,role:i%2?'assistant':'user',content:'原文'+i,at:'2020-01-01T00:00:00Z'}))
  const conversations = [{id:'chat',messages}]
  assert.equal(memorySourceWindow(first,'second',conversations),null)
  const excerpt = memorySourceWindow(first,'first',conversations,1,1)
  assert.deepEqual(excerpt.messages.map(message=>message.id),['m1','m2','m3','m4'])
  assert.equal(excerpt.moreBefore,true)
  assert.equal(excerpt.moreAfter,true)
  assert.deepEqual(memorySourceWindow(first,'first',conversations,2,2).messages,messages)
  assert.equal(relativeMemoryTime(excerpt.at,Date.parse('2020-01-03T00:00:00Z')),'2 天前')
})

test('归档冷却、常驻及候选保护', () => {
  const now = Date.parse('2026-12-02T00:00:00Z')
  const archived = {...first,activityTier:'archived',lastWokenAt:new Date(now-1000).toISOString()}
  assert.equal(recordMemoryRecall(archived,now).wakeCount,1)
  assert.equal(recordMemoryRecall(archived,now+86400000).wakeCount,1)
  assert.equal(recordMemoryRecall({...first,activityTier:'pinned'},now).activityTier,'pinned')
  assert.equal(eligibleForRecall({...first,lifecycle:'candidate'},now),false)
  assert.equal(eligibleForRecall({...first,lifecycle:'rejected'},now),false)
})

test('并发重试写入及召回幂等，状态与回收站轨迹保留到用户确认销毁', async () => {
  const person = 'history-person'
  const record = {person,title:'状态一',content:'第一版',sourceConversationId:'session',sourceMessageIds:['a','b'],coreQuote:'核心引文',
    asyncWrite:{sessionId:'session',assistantMessageId:'b',taskType:'organize',ordinal:0}}
  const results = await Promise.all([
    call('/api/memory/records','POST',record),
    call('/api/memory/records','POST',{...record,title:'模型重试输出不同'}),
  ])
  assert.deepEqual(results.map(row=>row.status).sort(),[200,201])
  const item = results[0].record
  assert.deepEqual(JSON.parse(item.idempotencyKey),['session','b','organize'])
  const route = '/api/memory/records/'+item.id
  const current = (await call(route,'PATCH',{person,title:'状态二',content:'第二版'})).record
  assert.equal(current.currentState.summary,'第二版')
  assert.equal(current.history[0].state.summary,'第一版')
  assert.equal(current.source.coreQuote,'核心引文')
  const recall = {person,sessionId:'session',assistantMessageId:'turn',ids:[item.id]}
  await Promise.all([call('/api/memory/recall','POST',recall),call('/api/memory/recall','POST',recall)])
  assert.equal((await call(route+'?person='+person)).record.recallCount,1)
  assert.equal((await call(route,'DELETE',{person,action:'destroy',confirmId:item.id})).status,409)
  await call(route,'DELETE',{person,action:'trash'})
  assert.deepEqual((await call('/api/memory/records?person='+person+'&recall=1')).records,[])
  assert.equal((await call('/api/memory/records?person='+person+'&trash=1')).records[0].history.at(-1).reason,'trash')
  await call(route,'DELETE',{person,action:'restore'})
  assert.equal((await call(route+'?person='+person)).record.history.at(-1).reason,'restore')
  await call(route,'DELETE',{person,action:'trash'})
  assert.equal((await call(route,'DELETE',{person,action:'destroy',confirmId:item.id})).status,200)
  assert.equal((await call(route+'?person='+person)).status,404)
  assert.equal((await call('/api/memory/records','POST',record)).destroyed,true)
})

test('删除会话时处理来源证据，阻止异步写回，同时隔离同名会话的其他助手', async () => {
  const body = {title:'证据记忆',content:'摘要',sourceConversationId:'evidence',sourceMessageIds:['start','end'],coreQuote:'一段原话'}
  const add = person=>call('/api/memory/records','POST',{...body,person})
  const redacted = (await add('redact')).record
  const removed = (await add('remove')).record
  const separate = (await add('separate')).record
  await call('/api/memory/source','POST',{person:'redact',sessionId:'evidence',action:'redact',quote:'脱敏版本'})
  await call('/api/memory/source','POST',{person:'remove',sessionId:'evidence',action:'remove'})
  const get = async (person,id)=>(await call('/api/memory/records/'+id+'?person='+person)).record
  const retained = await get('redact',redacted.id)
  assert.equal(retained.source.coreQuote,'脱敏版本')
  assert.equal(retained.source.startMessageId,undefined)
  assert.deepEqual(retained.sourceMessageIds,[])
  assert.equal(retained.currentState.summary,'摘要')
  assert.equal((await get('remove',removed.id)).source,null)
  assert.equal((await get('separate',separate.id)).source.coreQuote,'一段原话')
  assert.equal((await add('remove')).status,409)
})

test('多通道遵守配额、去重和预算，冷却降权后仍可被明确追问命中', () => {
  const now = Date.parse('2026-12-02T00:00:00Z')
  const make = (id,patch={})=>({id,title:id,content:id,lifecycle:'active',tier:'hot',...patch})
  const group = (name,count,patch)=>Array.from({length:count},(_,i)=>make(name+i,patch))
  const records = [
    ...group('pinned',5,{tier:'pinned'}),
    ...group('fact',4,{keywords:'航班改签'}),
    ...group('recent',3,{content:'航班近事',source:{sessionId:'s',occurredAt:new Date(now-1000).toISOString()}}),
    ...group('mood',3,{emotion:{primaryEmotion:'anxious'}}),
    ...group('rule',3,{category:'相处潜规则'}),
  ]
  const result = selectMemoryRecall(records,'航班改签，我好焦虑',{now,sessionId:'s',budget:500,render:r=>r.title+'词'.repeat(100)})
  assert.deepEqual(Object.groupBy(result.hits,hit=>hit.channel).facts.length,3)
  // 221 G2 配额：近期相关4/语义历史3/稳定事实2/未完成约定1（本夹具无未完成）。
  // 2026-12-23 失忆复查修订：长句里弱单命中 recent 不再 ambient 保底
  // 塞 1 条轮换（闲聊沾一个词连轮提旧事噪声源）；证据线 recent
  // （强关键词/多词面/话题问句）仍走配额4。stable 常驻配额2不变。
  assert.deepEqual(Object.fromEntries(Object.entries(Object.groupBy(result.hits,hit=>hit.channel)).map(([key,items])=>[key,items.length])),{
    stable:2,facts:3,
  })
  assert.equal(new Set(result.hits.map(hit=>hit.record.id)).size,5)
  assert.ok(result.tokens <= 500)
  const cooled = make('older',{manualArchive:true,tier:'archived',keywords:'茉莉花茶',cooldownUntil:new Date(now+3600000).toISOString()})
  const selected = selectMemoryRecall([cooled],'茉莉花茶',{now}).hits[0]
  assert.equal(selected.penalty,0.25)
  assert.equal(selected.channel,'facts')
  assert.equal(recordMemoryRecall(cooled,now).wakeCount,1)
})

test('同助手同会话编号在不同人格下只显示匹配的原文',()=>{
  const base={id:'source',messages:[{id:'m1',role:'user',content:'默认原文'}]}
  const other={...base,personaVersion:'2',messages:[{id:'m1',role:'user',content:'人格二原文'}]}
  const record={person:'first',sourceConversationId:'source',sourceMessageIds:['m1'],personaVersion:'2'}
  assert.equal(memorySourceWindow(record,'first',[base,other]).messages[0].content,'人格二原文')
  assert.equal(memorySourceWindow(record,'first',[base]),null)
})
