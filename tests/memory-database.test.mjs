import { normalizeMemory } from '../src/memorySchema.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import { indexedDB, IDBKeyRange } from 'fake-indexeddb'
import {openMemoryDatabase, migrateLegacyMemories, listMemoryDatabase, memoryTransaction, MEMORY_DATABASE, LEGACY_MEMORY_KEY} from '../src/memoryDatabase.mjs'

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
      const tx=db.transaction('items','readwrite')
      tx.objectStore('items').add(normalizeMemory(a))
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

async function seedPreviousDatabase(rows) {
  await new Promise((resolve,reject)=>{
    const request = indexedDB.open(MEMORY_DATABASE,1)
    request.onupgradeneeded = () => {
      const records = request.result.createObjectStore('records',{keyPath:['person','id']})
      records.createIndex('person','person')
      for (const row of rows) records.add(row)
      request.result.createObjectStore('metadata').put({sourceCount:rows.length,targetCount:rows.length},'legacy-migration-v1')
    }
    request.onsuccess = () => { request.result.close(); resolve() }
    request.onerror = () => reject(request.error)
  })
}

test('上一版 IndexedDB 升级逐助手对账并保留只读来源，已有新写入时重开也不重复迁移', async () => {
  await clean()
  await seedPreviousDatabase([a,{...b,id:a.id}])
  const db = await openMemoryDatabase(indexedDB)
  try {
    const report = await new Promise(resolve=>{
      const read = db.transaction('metadata').objectStore('metadata').get('items-migration-v1')
      read.onsuccess = () => resolve(read.result)
    })
    assert.equal(report.sourceCount,2)
    assert.equal(report.targetCount,2)
    assert.deepEqual(report.perAssistant,{'assistant-a':1,'assistant-b':1})
    const item = (await listMemoryDatabase(db,a.person))[0]
    assert.deepEqual([item.schemaVersion,item.workspaceId,item.userId,item.assistantId,item.personaVersion],[1,'local','local',a.person,'1'])
    assert.deepEqual(item.source,{sessionId:'chat-a',startMessageId:'m1',endMessageId:'m1',occurredAt:undefined})
    const old = await new Promise(resolve=>{
      const read = db.transaction('records').objectStore('records').getAll()
      read.onsuccess = () => resolve(read.result)
    })
    assert.deepEqual(old,[a,{...b,id:a.id}])
    assert.equal((await migrateLegacyMemories(db,storage(JSON.stringify([b])))).alreadyMigrated,true)
  } finally { db.close(); await clean() }
})

test('旧 IndexedDB 升级遇到无法识别的版本时整体回滚', async () => {
  await clean()
  await seedPreviousDatabase([a,{...b,schemaVersion:9}])
  await assert.rejects(openMemoryDatabase(indexedDB))
  const reopened = await new Promise((resolve,reject)=>{
    const request=indexedDB.open(MEMORY_DATABASE)
    request.onsuccess=()=>resolve(request.result)
    request.onerror=()=>reject(request.error)
  })
  try {
    assert.equal(reopened.version,1)
    assert.equal(reopened.objectStoreNames.contains('items'),false)
    const rows = await new Promise(resolve=>{
      const request=reopened.transaction('records').objectStore('records').count()
      request.onsuccess=()=>resolve(request.result)
    })
    assert.equal(rows,2)
  } finally { reopened.close(); await clean() }
})

test('同一记忆编号在工作区、用户、助手、人格版本间分别隔离', async () => {
  await clean()
  const db = await openMemoryDatabase(indexedDB)
  const base = normalizeMemory(a)
  const rows = [
    base, {...base,workspaceId:'other-workspace'}, {...base,userId:'other-user'},
    {...base,assistantId:'other-assistant',person:'other-assistant'}, {...base,personaVersion:'2'},
  ]
  try {
    await memoryTransaction(undefined, (_,store)=>rows.forEach(row=>store.add(row)),db)
    for (const row of rows) {
      assert.deepEqual(await memoryTransaction(row.assistantId,undefined,db,row),[row])
    }
  } finally { db.close(); await clean() }
})

test('大量旧 IndexedDB 记录按游标复制并逐助手对账，重开后数量保持一致',async()=>{
  await clean()
  const rows=Array.from({length:2400},(_,index)=>({
    ...(index%2 ? a : b),id:'migration-volume-'+index,
    content:'原始记录'.repeat(200),embedding:Array.from({length:96},(_,dimension)=>index+dimension),
  }))
  await seedPreviousDatabase(rows)
  const first=await openMemoryDatabase(indexedDB)
  try {
    assert.equal((await listMemoryDatabase(first,a.person)).length,1200)
    assert.equal((await listMemoryDatabase(first,b.person)).length,1200)
    const audit=await new Promise(resolve=>{
      const request=first.transaction('metadata').objectStore('metadata').get('items-migration-v1')
      request.onsuccess=()=>resolve(request.result)
    })
    assert.deepEqual([audit.sourceCount,audit.targetCount],[2400,2400])
  } finally {first.close()}
  const reopened=await openMemoryDatabase(indexedDB)
  try { assert.equal((await memoryTransaction(undefined,undefined,reopened)).length,2400) }
  finally {reopened.close();await clean()}
})
