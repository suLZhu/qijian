import test from 'node:test'
import assert from 'node:assert/strict'
import { indexedDB, IDBKeyRange } from 'fake-indexeddb'
import {openMemoryDatabase, migrateLegacyMemories, listMemoryDatabase, MEMORY_DATABASE, LEGACY_MEMORY_KEY} from '../src/memoryDatabase.mjs'

async function clean() {
  await new Promise((resolve, reject) => { const request=indexedDB.deleteDatabase(MEMORY_DATABASE); request.onsuccess=resolve; request.onerror=()=>reject(request.error) })
}
const storage = rows => ({getItem:key => key === LEGACY_MEMORY_KEY ? rows : null})
const a = {person:'assistant-a',id:'a',title:'茶',content:'茉莉',sourceConversationId:'chat-a',sourceMessageIds:['m1'],lifecycle:'active'}
const b = {person:'assistant-b',id:'b',title:'歌',content:'音乐',lifecycle:'archived'}

test('迁移逐助手对账，旧库不改，重复启动不覆盖新库', async () => {
  await clean()
  const db=await openMemoryDatabase(indexedDB), raw=JSON.stringify([a,b]), old=storage(raw)
  try {
    const result=await migrateLegacyMemories(db,old)
    assert.equal(result.sourceCount,2); assert.equal(result.targetCount,2)
    assert.deepEqual(result.perAssistant,{'assistant-a':1,'assistant-b':1})
    assert.equal(old.getItem(LEGACY_MEMORY_KEY),raw)
    const rows=await listMemoryDatabase(db,'assistant-a',IDBKeyRange)
    assert.equal(rows.length,1); assert.equal(rows[0].sourceConversationId,'chat-a'); assert.deepEqual(rows[0].sourceMessageIds,['m1'])
    assert.equal((await listMemoryDatabase(db,'assistant-b',IDBKeyRange))[0].activityTier,'archived')
    assert.equal((await migrateLegacyMemories(db,old)).alreadyMigrated,true)
    assert.equal((await migrateLegacyMemories(db,storage('{'))).alreadyMigrated,true)
  } finally { db.close(); await clean() }
})

test('损坏与重复编号拒绝迁移，不写完成标记并可在修复后重试', async () => {
  await clean()
  const db=await openMemoryDatabase(indexedDB)
  try {
    await assert.rejects(migrateLegacyMemories(db,storage('{')),/格式损坏/)
    await assert.rejects(migrateLegacyMemories(db,storage(JSON.stringify([a,a]))),/编号重复/)
    assert.deepEqual(await listMemoryDatabase(db,'assistant-a',IDBKeyRange),[])
    assert.equal((await migrateLegacyMemories(db,storage(JSON.stringify([a])))).targetCount,1)
  } finally { db.close(); await clean() }
})

test('新库存在未迁移记录时拒绝覆盖，重复迁移调用不会重复复制', async () => {
  await clean()
  const db=await openMemoryDatabase(indexedDB)
  try {
    await new Promise((resolve,reject)=>{
      const tx=db.transaction('records','readwrite')
      tx.objectStore('records').add(a)
      tx.oncomplete=resolve;tx.onabort=tx.onerror=()=>reject(tx.error)
    })
    await assert.rejects(migrateLegacyMemories(db,storage(JSON.stringify([b]))),/已有数据/)
    assert.equal((await listMemoryDatabase(db,'assistant-a',IDBKeyRange))[0].content,'茉莉')
    assert.deepEqual(await listMemoryDatabase(db,'assistant-b',IDBKeyRange),[])
  } finally { db.close(); await clean() }
  const fresh=await openMemoryDatabase(indexedDB)
  try {
    const results=await Promise.all([migrateLegacyMemories(fresh,storage(JSON.stringify([a]))),migrateLegacyMemories(fresh,storage(JSON.stringify([a])))])
    assert.equal(results.filter(item=>item.alreadyMigrated).length,1)
    assert.equal((await listMemoryDatabase(fresh,'assistant-a',IDBKeyRange)).length,1)
  } finally { fresh.close(); await clean() }
})
