import test from 'node:test'
import assert from 'node:assert/strict'
import 'fake-indexeddb/auto'
import { warmupLocalMemory } from '../src/memoryDatabase.mjs'
import { readCoreState } from '../src/memoryCoreStore.mjs'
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

test('快照恢复：聊天与情绪回来，旧 items 改道 core 且销毁不复活',async()=>{
  const bridge=mockDirectory()
  assert.deepEqual(await fixedDirectoryStatus({bridge:null,storage}),{available:false,bound:false})
  assert.equal((await bindFixedDirectory({bridge})).bound,true)
  await saveTurnEmotion({assistantId:person,sessionId:'chat',assistantMessageId:'answer',turnOrder:1,
    state:{primaryEmotion:'偏爱',emotionIntensity:2,innerPhrase:'记住啦'}})
  await saveFixedDirectory({bridge,storage,manual:true})
  const candidate=await findFixedRestore({bridge})
  assert.equal(candidate.payload.tables.emotionStates[0].state.primaryEmotion,'偏爱')
  assert.equal(candidate.payload.chat.conversations[person][0].messages[0].content,'原始线索')
  assert.deepEqual(candidate.payload.tables.items||[],[],'新快照旧记忆表为空')
  await applyFixedRestore(candidate,{bridge,storage,verify:()=>true})
  assert.equal(storage.getItem(FIXED_RESTORE_PENDING),null)

  // 旧固定目录快照：items + memoryControls 销毁标记
  const legacy=emptyPayload()
  legacy.chat={assistants:[{id:person,name:'助手',createdAt:'2026-01-01'}],conversations:{[person]:[original]},activeConversationIds:{[person]:'chat'}}
  const scope={workspaceId:'local',userId:'local',assistantId:person,personaVersion:'1'}
  legacy.tables.items=[
    {...scope,person,id:'keep',title:'旧事',content:'旧事内容',lifecycle:'active',privacyLevel:'L3_intimate'},
    {...scope,person,id:'gone',title:'销毁',content:'已销毁内容',lifecycle:'active'},
  ]
  legacy.tables.memoryControls=[{...scope,id:'destroyed:gone',memoryId:'gone',destroyedAt:'2026-01-02'}]
  const snapshot=await createFixedSnapshot(legacy,{appVersion:'test',createdAt:new Date().toISOString(),storageVersion:5,epoch:crypto.randomUUID(),checkpoint:0})
  const bridge2=mockDirectory()
  bridge2.files.set('backups/rolling-20260101000000000-'+crypto.randomUUID()+'.json',JSON.stringify(snapshot))
  const oldCandidate=await findFixedRestore({bridge:bridge2})
  await applyFixedRestore(oldCandidate,{bridge:bridge2,storage,verify:()=>true})
  const core=readCoreState(person,storage)
  assert.deepEqual(core.records.map(r=>r.legacyId),['keep'])
  assert.equal(core.records[0].level,'L3')
  assert.ok(core.tombstones.some(t=>t.legacyId==='gone'))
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
  for (const file of bridge.files.keys()) bridge.files.set(file,'损坏')
  await assert.rejects(applyFixedRestore(candidate,{bridge,storage}),/没有可恢复/)
})

test('重启可完成中断的聊天恢复',async()=>{
  const bridge=mockDirectory()
  storage.removeItem(DIRECTORY_STATE_KEY)
  await saveFixedDirectory({bridge,storage,manual:true})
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
