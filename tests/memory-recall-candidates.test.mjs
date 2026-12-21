import test from 'node:test'
import assert from 'node:assert/strict'
import 'fake-indexeddb/auto'
import { scanMemoryCandidates, warmupLocalMemory } from '../src/memoryDatabase.mjs'
import { normalizeMemory } from '../src/memorySchema.mjs'
import { fetchMemoryCandidatesWithin, MEMORY_SEARCH_INCOMPLETE_NOTICE } from '../src/memoryPages.mjs'
import { localHandle } from '../src/localBackend.mjs'

const storage = new Map()
globalThis.localStorage = {
  getItem: key => storage.get(key) ?? null,
  setItem: (key, value) => storage.set(key, value),
  removeItem: key => storage.delete(key),
  key: index => [...storage.keys()][index] ?? null,
  get length() { return storage.size },
}

const person = 'assistant-biglib'
function row(i, extra = {}) {
  return normalizeMemory({
    person, id:'mem-' + String(i).padStart(6,'0'), title:'记忆' + i,
    content:'第' + i + '条日常记录，天气和饭菜。'.repeat(4),
    lifecycle:'active', scope:'private', category:'其他', keywords:'',
    sourceConversationId:'', sourceMessageIds:[],
    history:[{state:{summary:'旧版本'.repeat(20)}, changedAt:'2026-01-01T00:00:00.000Z', reason:'edit'}],
    embedding:Array.from({length:16}, () => 0.01), embedModel:'m1',
    createdAt:'2026-01-01T00:00:00.000Z',
    updatedAt:new Date(Date.UTC(2026,0,1) + i * 60000).toISOString(),
    ...extra,
  })
}

test('大库召回只取少量候选投影，不整表拉取', async () => {
  const db = await warmupLocalMemory()
  const total = 3000
  await new Promise((resolve,reject)=>{
    const tx = db.transaction('items','readwrite')
    const store = tx.objectStore('items')
    for (let i=0;i<total;i++) store.put(row(i))
    store.put(row(999999, {id:'mem-target', title:'茉莉花茶', content:'用户最喜欢茉莉花茶', keywords:'茉莉花茶'}))
    store.put(row(999998, {id:'mem-pinned', title:'常驻', content:'常驻记忆', tier:'pinned', activityTier:'pinned'}))
    store.put(row(999997, {id:'mem-trashed', title:'茉莉花茶已删', content:'茉莉花茶', deletedAt:'2026-02-01T00:00:00.000Z'}))
    tx.oncomplete = resolve
    tx.onabort = () => reject(tx.error)
  })
  const started = performance.now()
  const result = await scanMemoryCandidates(person, {query:'我想喝茉莉花茶', forRecall:true}, db)
  const elapsed = performance.now() - started
  // complete 诚实：大库候选被桶上限截断就不是 complete，丢弃数可见。
  assert.equal(result.complete, false)
  assert.equal(result.truncated, true)
  assert.ok(result.dropped > 0)
  assert.equal(result.scanComplete, true)
  assert.equal(result.scanned, total + 3)
  assert.ok(result.records.length <= 128, '候选数应有界，实际 ' + result.records.length)
  assert.ok(result.records.some(r => r.id === 'mem-target'), '线索命中的记忆应在候选中')
  assert.ok(result.records.some(r => r.id === 'mem-pinned'), '常驻记忆应在候选中')
  assert.equal(result.records.some(r => r.id === 'mem-trashed'), false)
  for (const record of result.records) {
    assert.equal('history' in record, false, '候选投影不应带 history')
    assert.equal('embedding' in record, false, '默认不应带 embedding')
    assert.equal('currentState' in record, false)
  }
  assert.ok(elapsed < 5000, '大库预筛耗时应有界，实际 ' + Math.round(elapsed) + 'ms')

  const withVector = await scanMemoryCandidates(person,
    {query:'茉莉花茶', forRecall:true, includeEmbedding:true}, db)
  assert.ok(Array.isArray(withVector.records.find(r => r.id === 'mem-target').embedding),
    '明确要求时候选才带 embedding')

  // Endpoint shape used by chat recall.
  const response = await localHandle('/api/memory/records?person=' + person +
    '&candidates=1&recall=1&q=' + encodeURIComponent('茉莉花茶'))
  const data = await response.json()
  assert.equal(data.candidate, true)
  assert.equal(data.complete, false)
  assert.equal(data.truncated, true)
  assert.equal(data.reason, 'candidate-truncated')
  assert.ok(data.records.length <= 128)
  assert.ok(data.records.some(r => r.id === 'mem-target'))
})

test('召回超时是可见的未完成状态，不是没找到', async () => {
  const hanging = (_url, init) => new Promise((_resolve,reject)=>{
    init.signal.addEventListener('abort', () => reject(new Error('aborted')))
  })
  const result = await fetchMemoryCandidatesWithin(person, 'active',
    {query:'茉莉花茶', timeoutMs:10, fetchApi:hanging})
  assert.equal(result.complete, false)
  assert.equal(result.reason, 'timeout')
  assert.deepEqual(result.records, [])
  assert.match(MEMORY_SEARCH_INCOMPLETE_NOTICE, /没有查完/)
  assert.match(MEMORY_SEARCH_INCOMPLETE_NOTICE, /不得据此断言/)

  const failed = await fetchMemoryCandidatesWithin(person, 'active',
    {query:'x', fetchApi:async () => new Response('', {status:503})})
  assert.equal(failed.complete, false)
  assert.equal(failed.reason, 'error')
})
