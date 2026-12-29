import test from 'node:test'
import assert from 'node:assert/strict'
import 'fake-indexeddb/auto'
import {CHAT_STORE_MARKER,CHAT_CONVERSATIONS,CHAT_MESSAGES,CHAT_ACTIVE,applyLargeChatRestore,currentLargeChats,readChatStorage,reserveChatMarker,saveLargeChats} from '../src/largeChatStore.mjs'
import {localHandle} from '../src/localBackend.mjs'
import {buildBackupPayload} from '../src/backupService.mjs'
import {executeBackupRestore} from '../src/backupRestore.mjs'
import {scopeAssistantBackup} from '../src/backupAssistant.mjs'
import {makeBackupEnvelope} from '../src/backups.mjs'

const A='assistant-yanweixi',B='assistant-yanshuo'
const chat=(id,content)=>({id,title:id,messages:[{role:'user',content,id:'message-'+id}],updatedAt:'2026-12-10T00:00:00Z'})
const a=[chat('long','史'.repeat(650_000))], b=[chat('b','原历史')]
test('promote only chat, keep raw backup portable, and roll back a scoped restore',async()=>{
  const entries=new Map([[CHAT_CONVERSATIONS,JSON.stringify({[A]:[chat('old','旧消息')],[B]:b})],[CHAT_ACTIVE,JSON.stringify({[B]:'b'})],
    ['ai-home.local.state',JSON.stringify({conversations:{[B]:b},messages:{[B]:b[0].messages},modelProfiles:['unchanged']})]])
  let failMarker=false
  globalThis.localStorage={
    get length(){return entries.size},key:i=>[...entries.keys()][i]??null,getItem:key=>entries.get(key)??null,
    removeItem:key=>entries.delete(key),setItem(key,value){if(key===CHAT_STORE_MARKER&&failMarker)throw new DOMException('quota','QuotaExceededError');entries.set(key,value)},
  }
  reserveChatMarker()
  failMarker=true
  await assert.rejects(saveLargeChats({[A]:a,[B]:b},{[A]:'long',[B]:'b'}),/quota/)
  assert.equal(entries.get(CHAT_STORE_MARKER),'legacy0')
  assert.equal(JSON.parse(entries.get(CHAT_CONVERSATIONS))[A][0].id,'old')
  failMarker=false
  await saveLargeChats({[A]:a,[B]:b},{[A]:'long',[B]:'b'})
  assert.ok(!entries.has(CHAT_CONVERSATIONS)&&!entries.has(CHAT_ACTIVE)&&!entries.has(CHAT_MESSAGES))
  assert.deepEqual(JSON.parse(entries.get('ai-home.local.state')),{modelProfiles:['unchanged']})
  const got=await localHandle('/api/state',{method:'GET'})
  assert.equal(got.status,200)
  const snapshot=(await got.json()).state
  assert.deepEqual(snapshot.messages[B],b[0].messages)
  assert.deepEqual(snapshot.conversations,{[A]:a,[B]:b})
  assert.deepEqual(JSON.parse(readChatStorage(CHAT_CONVERSATIONS))[A],a)
  const r=await localHandle('/api/state',{method:'PUT',body:JSON.stringify({state:{...snapshot,theme:'new'}})})
  assert.equal(r.status,200)
  {const raw=JSON.parse(entries.get('ai-home.local.state'));delete raw.__qijianGeneration;assert.deepEqual(raw,{theme:'new',modelProfiles:['unchanged']},'快照PUT保留轻字段且不重复保存原文')}
  const backup=await buildBackupPayload('full',[A,B],{localMode:true,collectMemorySnapshot:async()=>({memories:[]}),collectIndexed:async()=>({})})
  assert.deepEqual(JSON.parse(backup.data.local[CHAT_CONVERSATIONS]),{[A]:a,[B]:b})
  assert.ok(!Object.hasOwn(backup.data.local,CHAT_STORE_MARKER))
  const desired=makeBackupEnvelope('chat',{[CHAT_CONVERSATIONS]:JSON.stringify({[A]:[chat('new','恢复后的消息')]})})
  const prepared=scopeAssistantBackup(desired,'chat',A)
  await assert.rejects(executeBackupRestore({storage:localStorage,local:prepared.data.local,chatAssistant:A,useIndexedChats:true,
    markPending:true,applyIndexed:async()=>async()=>{},syncServer:async()=>{throw Error('fixture external failure')}}),/external/)
  assert.deepEqual(currentLargeChats().conversations,{[A]:a,[B]:b})
  assert.ok(!entries.has('ai-home.restorePending'))
  const next=await applyLargeChatRestore(localStorage,{[CHAT_CONVERSATIONS]:JSON.stringify({[A]:[chat('new','替换后')]})},true)
  assert.deepEqual(next.values,{})
  assert.equal(currentLargeChats().conversations[A][0].id,'new')
  await next.rollback()
  assert.deepEqual(currentLargeChats().conversations,{[A]:a,[B]:b})
})
