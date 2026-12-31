import test from 'node:test'
import assert from 'node:assert/strict'
import { IDBFactory } from 'fake-indexeddb'
import { openMemoryDatabase, MEMORY_DATABASE, LEGACY_MEMORY_KEY, memoryTombstoneOf } from '../src/memoryDatabase.mjs'
import { migrateLegacyMemoryOnce, readCoreState } from '../src/memoryCoreStore.mjs'

const memStorage = () => { const m = new Map(); return { getItem: k => m.get(k) ?? null, setItem: (k, v) => m.set(k, String(v)), removeItem: k => m.delete(k), key: i => [...m.keys()][i] ?? null, get length() { return m.size } } }
const row = (person, id, content, extra = {}) => ({ workspaceId: 'local', userId: 'local', assistantId: person, personaVersion: '1', person, id, title: content, content, lifecycle: 'active', ...extra })
const putAll = (db, store, rows) => new Promise((resolve, reject) => {
  const tx = db.transaction(store, 'readwrite')
  for (const r of rows) tx.objectStore(store).put(r)
  tx.oncomplete = resolve; tx.onabort = tx.onerror = () => reject(tx.error)
})
const getAll = (db, store) => new Promise((resolve, reject) => {
  const req = db.transaction(store).objectStore(store).getAll()
  req.onsuccess = () => resolve(req.result); req.onerror = () => reject(req.error)
})

test('共库 IDB：相册/情绪/夜梦/journal 表保留，旧 items 迁 core 后清表', async () => {
  const factory = new IDBFactory()
  const db = await openMemoryDatabase(factory)
  for (const name of ['albums', 'albumAssets', 'emotionStates', 'dreamJobs', 'dreamNotes'])
    assert.ok(db.objectStoreNames.contains(name), name + ' 表保留')
  await putAll(db, 'items', [row('assistant-a', 'a', '茉莉花茶'), row('assistant-b', 'b', '旧歌单', { lifecycle: 'archived' })])
  await putAll(db, 'memoryControls', [{ workspaceId: 'local', userId: 'local', assistantId: 'assistant-a', personaVersion: '1', id: 'destroyed:gone', destroyedAt: '2026-01-01' }])
  const storage = memStorage()
  storage.setItem(LEGACY_MEMORY_KEY, JSON.stringify([row('assistant-a', 'gone', '已销毁的事')]))
  const report = await migrateLegacyMemoryOnce(['assistant-a', 'assistant-b'], { storage, db })
  assert.ok(report)
  assert.deepEqual(readCoreState('assistant-a', storage).records.map(r => r.text), ['茉莉花茶'])
  assert.equal(readCoreState('assistant-b', storage).records[0].state, 'archived')
  assert.deepEqual(await getAll(db, 'items'), [], '迁后旧表清空')
  assert.equal(storage.getItem(LEGACY_MEMORY_KEY), null, '旧散键清掉')
  // 幂等：再跑不翻倍
  await migrateLegacyMemoryOnce(['assistant-a', 'assistant-b'], { storage, db })
  assert.equal(readCoreState('assistant-a', storage).records.length, 1)
  db.close()
})

test('memoryTombstoneOf 只认销毁标记', () => {
  assert.equal(memoryTombstoneOf({ id: 'x' }), null)
  assert.ok(memoryTombstoneOf({ id: 'destroyed:x', assistantId: 'assistant-a', destroyedAt: '2026-01-01' }))
  assert.equal(MEMORY_DATABASE, 'qijian-memory-v1')
})
