import test from 'node:test'
import assert from 'node:assert/strict'
import 'fake-indexeddb/auto'
import { localHandle } from '../src/localBackend.mjs'
import { memoryTransaction, warmupLocalMemory } from '../src/memoryDatabase.mjs'
import { saveTurnEmotion } from '../src/emotionStore.mjs'
import { DIRECTORY_STATE_KEY, JOURNALED_TABLES, OUTBOX, JOURNAL_META } from '../src/memoryJournal.mjs'
import {
  applyFixedRestore,bindFixedDirectory,checkpointBeforeMemoryUpgrade,findFixedRestore,fixedDirectoryStatus,flushFixedDirectory,saveFixedDirectory,resumeFixedRestore,FIXED_RESTORE_PENDING,
} from '../src/fixedMemoryDirectory.mjs'
import { createFixedSnapshot, parseFixedSnapshot } from '../src/fixedMemoryFormat.mjs'
import { IDBFactory } from 'fake-indexeddb'

const person='assistant-test'
const original={id:'chat',title:'会话',messages:[{id:'original-msg',role:'user',content:'原始线索'}]}
function newStorage() {
  const map=new Map([
    ['ai-home.assistants',JSON.stringify([{id:person,name:'助手',createdAt:'2026-01-01'}])],
    ['ai-home.conversations',JSON.stringify({[person]:[original]})],
    ['ai-home.activeConversationIds',JSON.stringify({[person]:original.id})],
  ])
  return {getItem:key=>map.get(key) ?? null,setItem:(key,value)=>map.set(key,String(value)),removeItem:key=>map.delete(key)}
}
const storage=newStorage()
globalThis.localStorage=storage
function mockDirectory(){
  const files=new Map()
  const status={bound:true,binding:'saf-grant',path:'Documents/Qijian_Memory'}
  let failure=''
  return {files,status:async()=>status,bind:async()=>status,
    list:async(_,path)=>[...new Set([...files.keys()].filter(name=>name.startsWith(path+'/')).map(name=>name.slice(path.length+1).split('/')[0]))],
    read:async(_,path)=>files.get(path) ?? null,
    write:async(_,path,content)=>{
      if (failure && path.includes(failure)) throw Error('权限已撤回')
      if (files.has(path) && files.get(path)!==content) throw Error('已有同名文件')
      files.set(path,content)
    },
    remove:async(_,path)=>files.delete(path),
    fail:pattern=>{failure=pattern},
  }
}
async function call(path,body,method='POST') {
  const response=await localHandle(path,{method,body:JSON.stringify(body)})
  return {status:response.status,...await response.json()}
}
function emptyPayload(){
  return {tables:Object.fromEntries(JOURNALED_TABLES.map(name=>[name,[]])),chat:{assistants:[],conversations:{},activeConversationIds:{}}}
}

test('校验版本、SHA-256、分区与虚构标记',async()=>{
  const payload=emptyPayload()
  const info={appVersion:'test',createdAt:'2026-01-01T00:00:00Z',storageVersion:5,epoch:crypto.randomUUID(),checkpoint:0}
  const snapshot=await createFixedSnapshot(payload,info)
  assert.deepEqual(await parseFixedSnapshot(JSON.stringify(snapshot)),snapshot)
  await assert.rejects(parseFixedSnapshot(JSON.stringify({...snapshot,schemaVersion:99})),/版本/)
  await assert.rejects(parseFixedSnapshot(JSON.stringify({...snapshot,appVersion:'改写'})),/校验/)
  payload.tables.dreamNotes.push({id:'note',workspaceId:'local',userId:'local',assistantId:person,personaVersion:'1',nonFactual:false})
  await assert.rejects(createFixedSnapshot(payload,info),/虚构/)
})

test('SAF 授权降级、快照和事务增量日志可恢复原话与助手隔离',async()=>{
  const bridge=mockDirectory()
  assert.deepEqual(await fixedDirectoryStatus({bridge:null,storage}),{available:false,bound:false})
  assert.equal((await bindFixedDirectory({bridge})).bound,true)
  assert.equal((await fixedDirectoryStatus({bridge,storage})).active,false)
  await saveFixedDirectory({bridge,storage,manual:true})
  const item=await call('/api/memory/records',{person,title:'测试',content:'已写入主库',sourceConversationId:'chat',sourceMessageIds:['original-msg']})
  assert.equal(item.status,201)
  await saveTurnEmotion({assistantId:person,sessionId:'chat',assistantMessageId:'answer',turnOrder:1,
    state:{primaryEmotion:'偏爱',emotionIntensity:2,innerPhrase:'记住啦'}})
  bridge.fail('events-')
  assert.equal(await flushFixedDirectory({bridge,storage}),0)
  assert.equal((await memoryTransaction(person)).length,1)
  bridge.fail('')
  assert.equal(await flushFixedDirectory({bridge,storage}),2)
  const logFiles=[...bridge.files.keys()].filter(path=>path.endsWith('.jsonl'))
  assert.equal(logFiles.length,1)
  assert.match(logFiles[0],/^logs\/assistant-[a-f0-9]{32}\/events-/)
  const candidate=await findFixedRestore({bridge})
  assert.equal(candidate.payload.tables.items[0].content,'已写入主库')
  assert.equal(candidate.payload.tables.emotionStates[0].state.primaryEmotion,'偏爱')
  assert.equal(candidate.payload.chat.conversations[person][0].messages[0].content,'原始线索')
  await call('/api/memory/records',{person,title:'未导出',content:'恢复前私有数据'})
  await applyFixedRestore(candidate,{bridge,storage,verify:()=>true})
  assert.deepEqual((await memoryTransaction(person)).map(row=>row.title),['测试'])
  assert.equal(storage.getItem(FIXED_RESTORE_PENDING),null)
  assert.equal((await fixedDirectoryStatus({bridge,storage})).needsBaseline,true)
  await saveFixedDirectory({bridge,storage})
  assert.equal((await fixedDirectoryStatus({bridge,storage})).needsBaseline,false)
})

test('磁盘轮换最多七份并保留独立验证与升级槽，失效文件拒绝覆盖',async()=>{
  const bridge=mockDirectory()
  storage.removeItem(DIRECTORY_STATE_KEY)
  for (let i=0;i<9;i++) await saveFixedDirectory({bridge,storage,manual:true})
  await saveFixedDirectory({bridge,storage,preUpgrade:true})
  const backups=await bridge.list('saf-grant','backups')
  assert.equal(backups.filter(name=>name.startsWith('rolling-')).length,7)
  assert.equal(backups.filter(name=>name.startsWith('last_verified-')).length,1)
  assert.equal(backups.filter(name=>name.startsWith('pre_upgrade-')).length,1)
  const candidate=await findFixedRestore({bridge})
  const view=await memoryTransaction(person)
  for (const file of bridge.files.keys()) bridge.files.set(file,'损坏')
  await assert.rejects(applyFixedRestore(candidate,{bridge,storage}),/没有可恢复/)
  assert.deepEqual(await memoryTransaction(person),view)
})

test('提交记录存在而日志段丢失时拒绝回放，重启可完成中断的聊天恢复',async()=>{
  const bridge=mockDirectory()
  storage.removeItem(DIRECTORY_STATE_KEY)
  await saveFixedDirectory({bridge,storage,manual:true})
  await call('/api/memory/records',{person,title:'末尾',content:'日志缺页'})
  await flushFixedDirectory({bridge,storage})
  for (const key of bridge.files.keys()) if (key.endsWith('.jsonl')) bridge.files.delete(key)
  await assert.rejects(findFixedRestore({bridge}),/日志缺失/)
  const db=await warmupLocalMemory()
  await new Promise(resolve=>{
    const tx=db.transaction(JOURNAL_META,'readwrite')
    tx.objectStore(JOURNAL_META).put({committed:true,chat:{assistants:JSON.parse(storage.getItem('ai-home.assistants')),conversations:{[person]:[original]},activeConversationIds:{[person]:'chat'}}},'pending-chat-restore')
    tx.oncomplete=resolve
  })
  storage.setItem(FIXED_RESTORE_PENDING,'1')
  storage.setItem('ai-home.conversations','{}')
  assert.equal(await resumeFixedRestore(storage,db),true)
  assert.equal(JSON.parse(storage.getItem('ai-home.conversations'))[person][0].id,'chat')
  assert.equal(storage.getItem(FIXED_RESTORE_PENDING),null)
})

test('升级门在打开新版前保存旧库，原库版本保持不变',async()=>{
  const bridge=mockDirectory()
  const indexed=new IDBFactory()
  await new Promise((resolve,reject)=>{
    const request=indexed.open('qijian-memory-v1',4)
    request.onupgradeneeded=()=>request.result.createObjectStore('items',{keyPath:'id'})
    request.onsuccess=()=>{request.result.close();resolve()}
    request.onerror=()=>reject(request.error)
  })
  storage.setItem(DIRECTORY_STATE_KEY,JSON.stringify({binding:'saf-grant',epoch:crypto.randomUUID()}))
  await checkpointBeforeMemoryUpgrade({bridge,storage,indexed})
  const key=[...bridge.files.keys()].find(name=>name.startsWith('backups/pre_upgrade-'))
  assert.equal((await parseFixedSnapshot(bridge.files.get(key))).storageVersion,4)
  const db=await warmupLocalMemory()
  const tx=db.transaction(OUTBOX)
  assert.ok(tx.objectStore(OUTBOX))
})

test('恢复前聊天写入失败时，保留当前私有库和恢复标记都保持一致',async()=>{
  const bridge=mockDirectory()
  storage.removeItem(DIRECTORY_STATE_KEY)
  await saveFixedDirectory({bridge,storage,manual:true})
  const candidate=await findFixedRestore({bridge})
  await call('/api/memory/records',{person,title:'仍在设备',content:'恢复失败不应覆盖'})
  const before=await memoryTransaction(person)
  const old=storage.getItem('ai-home.conversations')
  let fail=true
  const restricted={...storage,setItem(key,value){
    if (fail && key==='ai-home.conversations') { fail=false; throw Error('quota') }
    storage.setItem(key,value)
  }}
  await assert.rejects(applyFixedRestore(candidate,{bridge,storage:restricted}),/空间不足/)
  assert.equal(storage.getItem('ai-home.conversations'),old)
  assert.equal(storage.getItem(FIXED_RESTORE_PENDING),null)
  assert.deepEqual(await memoryTransaction(person),before)
  await flushFixedDirectory({bridge,storage})
})

test('快照后的新原文、改名和会话删除可回放，恢复不覆盖其他四维分区',async()=>{
  const bridge=mockDirectory()
  storage.removeItem(DIRECTORY_STATE_KEY)
  storage.setItem('ai-home.conversations',JSON.stringify({[person]:[original]}))
  await saveFixedDirectory({bridge,storage,manual:true})
  const newSession={id:'new-chat',title:'新会话',messages:[{id:'new-msg',role:'user',content:'快照后原话'}]}
  storage.setItem('ai-home.conversations',JSON.stringify({[person]:[newSession]}))
  storage.setItem('ai-home.activeConversationIds',JSON.stringify({[person]:'new-chat'}))
  const item=await call('/api/memory/records',{person,title:'新证据',content:'随增量恢复',sourceConversationId:'new-chat',sourceMessageIds:['new-msg']})
  assert.equal(item.status,201)
  assert.equal(await flushFixedDirectory({bridge,storage}),4)
  const candidate=await findFixedRestore({bridge})
  assert.deepEqual(candidate.payload.chat.conversations[person],[newSession])
  assert.equal(candidate.payload.tables.items.find(row=>row.id===item.record.id).source.startMessageId,'new-msg')
  const db=await warmupLocalMemory()
  // A separately owned record predates this binding and must not be cleared by a local-persona restore.
  await new Promise((resolve,reject)=>{
    const tx=db.transaction('items','readwrite')
    tx.objectStore('items').add({...item.record,workspaceId:'another-workspace',userId:'another-user',personaVersion:'2'})
    tx.oncomplete=resolve
    tx.onabort=()=>reject(tx.error)
  })
  await applyFixedRestore(candidate,{bridge,storage})
  assert.deepEqual(JSON.parse(storage.getItem('ai-home.conversations'))[person],[newSession])
  assert.equal((await memoryTransaction(person,undefined,db,{workspaceId:'another-workspace',userId:'another-user',personaVersion:'2'}))[0].id,item.record.id)
})

test('做梦完成的画像、候选记忆、任务、梦记落日志，快照失败后能补跑校验',async()=>{
  const bridge=mockDirectory()
  storage.removeItem(DIRECTORY_STATE_KEY)
  await saveFixedDirectory({bridge,storage,manual:true})
  const {runDreamJob}=await import('../src/dreamRunner.mjs')
  const {maintainFixedDirectory,scheduleFixedCheckpoint}=await import('../src/fixedMemoryDirectory.mjs')
  const conversations=JSON.parse(storage.getItem('ai-home.conversations'))[person]
  const result=await runDreamJob({person,conversations,manual:true,request:async(body,slot,trigger)=>Response.json(
    trigger.includes('文学') ? {monologue:'我走过长廊。屋里还有灯。',summary:'整理'} : {consolidations:[],
      traits:[{subject:'user',kind:'preference',statement:'保留原文',evidenceMessageIds:['new-msg']}],
      summaries:[{title:'梦后摘要',summary:'来自真实原文',evidenceMessageIds:['new-msg']}]}
  )})
  assert.equal(result.status,'success')
  bridge.fail('snapshots/')
  await assert.rejects(scheduleFixedCheckpoint({bridge,storage}),/权限/)
  bridge.fail('')
  assert.ok(await maintainFixedDirectory({bridge,storage}))
  const all=[...bridge.files.entries()].filter(([path])=>path.endsWith('.jsonl')).flatMap(([,content])=>content.trim().split('\n').slice(1).map(line=>JSON.parse(line).table))
  for (const table of ['items','userProfiles','dreamJobs','dreamNotes']) assert.ok(all.includes(table),table)
  const capture=await findFixedRestore({bridge})
  assert.ok(capture.payload.tables.dreamNotes.some(note=>note.nonFactual))
  assert.ok(capture.payload.tables.userProfiles.some(trait=>trait.evidenceMessageIds.includes('new-msg')))
})

test('固定目录从独立原件恢复相册，损坏原件拒绝改写私有库',async()=>{
  const {addAlbumPhoto,albumAsset,albumPath,listAlbum}=await import('../src/albumStore.mjs')
  const {openMemoryDatabase}=await import('../src/memoryDatabase.mjs')
  const bridge=mockDirectory(),binaries=new Map()
  bridge.hasBinary=async(_,path)=>binaries.has(path)
  bridge.writeBinary=async(_,path,data)=>binaries.set(path,data)
  bridge.readBinary=async(_,path)=>binaries.get(path)
  storage.removeItem(DIRECTORY_STATE_KEY)
  await saveFixedDirectory({bridge,storage,manual:true})
  const originalImage=new Blob([new Uint8Array([137,80,78,71,13,10,26,10,1])],{type:'image/png'})
  const row=await addAlbumPhoto(person,originalImage,{note:'测试相册'})
  assert.equal(await flushFixedDirectory({bridge,storage}),1)
  const path=await albumPath(row),encoded=binaries.get(path)
  const candidate=await findFixedRestore({bridge})
  assert.equal(candidate.payload.tables.albums.find(entry=>entry.id===row.id).note,'测试相册')
  const db=await openMemoryDatabase(new IDBFactory())
  const cleanStorage=newStorage()
  try{
    binaries.set(path,btoa('bad'))
    await assert.rejects(applyFixedRestore(candidate,{bridge,storage:cleanStorage,db}),/校验/)
    assert.deepEqual(await listAlbum(person,db),[])
    binaries.set(path,encoded)
    await applyFixedRestore(candidate,{bridge,storage:cleanStorage,db})
    assert.equal((await listAlbum(person,db))[0].id,row.id)
    assert.deepEqual(await (await albumAsset(row,db)).arrayBuffer(),await originalImage.arrayBuffer())
  }finally{db.close()}
})
