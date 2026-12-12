import test from 'node:test'
import assert from 'node:assert/strict'
import 'fake-indexeddb/auto'
import { restoreLocalMemories, warmupLocalMemory } from '../src/memoryDatabase.mjs'
import { exportEmotionMemorySnapshot } from '../src/emotionStore.mjs'
import { localHandle } from '../src/localBackend.mjs'
import { buildBackupPayload } from '../src/backupService.mjs'
import { parseBackup } from '../src/backups.mjs'

const storage = new Map()
globalThis.localStorage = {
  getItem: key => storage.get(key) ?? null,
  setItem: (key, value) => storage.set(key, value),
  removeItem: key => storage.delete(key),
  key: index => [...storage.keys()][index] ?? null,
  get length() { return storage.size },
}
const call = async (path, method, data) => {
  const response = await localHandle(path, {method, ...(data ? {body:JSON.stringify(data)} : {})})
  return {status:response.status, ...(await response.json())}
}
const person = 'assistant-tombstone'
const record = {
  person, id:'11111111-1111-4111-8111-111111111111', title:'要销毁的记忆', content:'销毁后不该回来',
  lifecycle:'active', scope:'private', category:'其他', keywords:'', sourceConversationId:'',
  sourceMessageIds:[], createdAt:'2026-01-01T00:00:00.000Z', updatedAt:'2026-01-01T00:00:00.000Z',
}

test('销毁后恢复旧备份不复活，备份只带无正文标记', async () => {
  await warmupLocalMemory()
  const oldBackup = JSON.stringify([record])
  await restoreLocalMemories(oldBackup)
  const route = '/api/memory/records/' + record.id
  assert.equal((await call(route + '?person=' + person)).status, 200)

  await call(route, 'DELETE', {person, action:'trash'})
  assert.equal((await call(route, 'DELETE', {person, action:'destroy', confirmId:record.id})).status, 200)
  assert.equal((await call(route + '?person=' + person)).status, 404)

  // The old backup predates tombstones and still contains the record.
  await restoreLocalMemories(oldBackup)
  assert.equal((await call(route + '?person=' + person)).status, 404)
  assert.deepEqual((await call('/api/memory/records?person=' + person + '&trash=1')).records, [])

  // A fresh backup carries only the content-free marker, not the record.
  const payload = await buildBackupPayload('memory', [person], {localMode:true})
  const exported = JSON.parse(payload.data.local['ai-home.local.memoryRecords'])
  assert.equal(exported.some(row => row.id === record.id), false)
  const marker = payload.data.memoryTombstones.find(row => row.id === record.id)
  assert.ok(marker, '备份应包含销毁标记')
  assert.equal(marker.assistantId, person)
  assert.equal('content' in marker, false)
  assert.equal('title' in marker, false)

  // Restoring that marker against a live copy (another device) deletes it.
  const other = {...record, id:'22222222-2222-4222-8222-222222222222'}
  await restoreLocalMemories(JSON.stringify([other]))
  assert.equal((await call('/api/memory/records/' + other.id + '?person=' + person)).status, 200)
  await restoreLocalMemories('[]', undefined, [{id:other.id, assistantId:person, destroyedAt:'2026-01-02T00:00:00.000Z'}])
  assert.equal((await call('/api/memory/records/' + other.id + '?person=' + person)).status, 404)
  await restoreLocalMemories(JSON.stringify([other]))
  assert.equal((await call('/api/memory/records/' + other.id + '?person=' + person)).status, 404)

  const snapshot = await exportEmotionMemorySnapshot()
  assert.ok(snapshot.tombstones.some(row => row.id === record.id))
})

test('旧备份不把回收站/已拒绝的新状态带回去', async () => {
  const trashed = {...record, id:'33333333-3333-4333-8333-333333333333',
    deletedAt:'2026-02-01T00:00:00.000Z', updatedAt:'2026-02-01T00:00:00.000Z'}
  const rejected = {...record, id:'44444444-4444-4444-8444-444444444444', lifecycle:'rejected',
    updatedAt:'2026-02-01T00:00:00.000Z'}
  await restoreLocalMemories(JSON.stringify([trashed, rejected]))
  const older = JSON.stringify([
    {...trashed, deletedAt:null, updatedAt:'2026-01-01T00:00:00.000Z'},
    {...rejected, lifecycle:'active', updatedAt:'2026-01-01T00:00:00.000Z'},
  ])
  await restoreLocalMemories(older)
  const rows = (await call('/api/memory/records?person=' + person + '&trash=1')).records
  assert.ok(rows.find(row => row.id === trashed.id).deletedAt)
  const rejectedRows = (await call('/api/memory/records?person=' + person + '&lifecycle=rejected')).records
  assert.ok(rejectedRows.some(row => row.id === rejected.id))
})

test('备份信封版本校验', () => {
  assert.throws(() => parseBackup(JSON.stringify({app:'qijian', kind:'memory', version:2, data:{}})), /不支持此版本/)
  assert.equal(parseBackup(JSON.stringify({app:'qijian', kind:'memory', version:1, data:{}})).version, 1)
})
