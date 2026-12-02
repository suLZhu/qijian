import test from 'node:test'
import assert from 'node:assert/strict'
import 'fake-indexeddb/auto'
import { LEGACY_MEMORY_KEY, restoreLocalMemories, warmupLocalMemory } from '../src/memoryDatabase.mjs'
import { localHandle } from '../src/localBackend.mjs'
import { buildBackupPayload } from '../src/backupService.mjs'
import { executeBackupRestore } from '../src/backupRestore.mjs'
import { fetchMemoryRecordsWithin, rankMemoryRecords } from '../src/memoryPages.mjs'
import { memorySourceWindow, relativeMemoryTime } from '../src/memorySource.mjs'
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
  assert.equal((await call(endpoint + '?person=second')).record.wakeCount,undefined)

  await call(endpoint,'PATCH',{person:'first',activityTier:'pinned'})
  await call(endpoint + '/transition','POST',{person:'second',lifecycle:'archived'})
  assert.deepEqual(await fetchMemoryRecordsWithin('second',undefined,{fetchApi:localHandle,recall:true}),[])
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
  assert.equal(recordMemoryRecall(archived,now),null)
  assert.equal(recordMemoryRecall(archived,now+86400000).wakeCount,1)
  assert.equal(recordMemoryRecall({...first,activityTier:'pinned'},now).activityTier,'pinned')
  assert.equal(eligibleForRecall({...first,lifecycle:'candidate'},now),false)
  assert.equal(eligibleForRecall({...first,lifecycle:'rejected'},now),false)
})
