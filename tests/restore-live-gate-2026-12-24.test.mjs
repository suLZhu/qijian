import test from 'node:test'
import assert from 'node:assert/strict'
import 'fake-indexeddb/auto'
import { acquireRestoreWriteGate, beginRestoreJournal, clearRestoreJournal, markRestoreCommittedAwaitingReload, clearRestoreCommittedForTests, assertNoLeftoverRestoreJournal, RESTORE_JOURNAL_KEY } from '../src/restoreWriteGate.mjs'
import { writeChatNote, CHAT_NOTEBOOK_KEY } from '../src/chatNotebook.mjs'
import { startGeneration, ACTIVE_GENERATION_KEY } from '../src/generationRecovery.mjs'
import { createChatDraftStore, CHAT_DRAFTS_KEY } from '../src/chatDrafts.mjs'
import { saveNotificationPrefs, NOTIFICATION_PREFS_KEY } from '../src/notificationPreferences.mjs'
import { writeAutoSnapshotState, AUTO_SNAPSHOT_STATE_KEY } from '../src/autoSnapshot.mjs'
import { memoryTablesFingerprint } from '../src/backupService.mjs'
const mem=()=>{const m=new Map();return {getItem:k=>m.get(k)??null,setItem:(k,v)=>m.set(k,String(v)),removeItem:k=>m.delete(k)}}
test('当前恢复自己的 journal 并非残留：记事本/草稿/生成/通知/快照不得拼代，恢复自身 bypass 仍可用',()=>{
 const s=mem(),draft=createChatDraftStore(s),release=acquireRestoreWriteGate(),id=beginRestoreJournal(s)
 try {
  assert.throws(()=>writeChatNote(s,{text:'旧页面的便签'},()=> 'n'),e=>e.code==='RESTORE_WRITE_GATE')
  draft.set('a','旧页文字');assert.equal(s.getItem(CHAT_DRAFTS_KEY),null)
  assert.equal(startGeneration(s,{messageId:'old'}),false)
  saveNotificationPrefs({enabled:false},s);assert.equal(s.getItem(NOTIFICATION_PREFS_KEY),null)
  assert.equal(writeAutoSnapshotState(s,{test:true}),false)
  assert.equal(s.getItem(AUTO_SNAPSHOT_STATE_KEY),null)
  assert.equal(s.getItem(ACTIVE_GENERATION_KEY),null)
  assert.doesNotThrow(()=>assertNoLeftoverRestoreJournal(s,'恢复自身',{restoreBypass:true}))
 }finally{clearRestoreJournal(s,id,{completed:true});release()}
 assert.equal(s.getItem(RESTORE_JOURNAL_KEY),null)
 assert.equal(writeChatNote(s,{text:'新便签'},()=> 'n').length,1)
})
test('恢复成功释放活跃闸到刷新之间，旧页面写者仍不得覆盖新状态',()=>{
 const s=mem(),draft=createChatDraftStore(s)
 s.setItem(CHAT_NOTEBOOK_KEY,JSON.stringify([{id:'new',text:'恢复的新便签'}]))
 s.setItem(CHAT_DRAFTS_KEY,JSON.stringify({a:'恢复的新草稿'}))
 markRestoreCommittedAwaitingReload()
 try{
  assert.throws(()=>writeChatNote(s,{text:'旧便签'},()=> 'old'),e=>e.code==='RESTORE_COMMITTED_AWAITING_RELOAD')
  draft.set('a','旧草稿');assert.equal(JSON.parse(s.getItem(CHAT_DRAFTS_KEY)).a,'恢复的新草稿')
  assert.equal(startGeneration(s,{messageId:'old'}),false)
  assert.equal(writeAutoSnapshotState(s,{test:true}),false)
  assert.equal(JSON.parse(s.getItem(CHAT_NOTEBOOK_KEY))[0].id,'new')
 }finally{clearRestoreCommittedForTests()}
})
test('真实 IndexedDB 游标跨表必须在同一事务中：写入排队后指纹只能是旧代或新代，不能混代',async()=>{
 const db=await new Promise((resolve,reject)=>{const req=indexedDB.open('atomic-fingerprint-test',1);req.onupgradeneeded=()=>{req.result.createObjectStore('items',{keyPath:'id'});req.result.createObjectStore('userProfiles',{keyPath:'id'})};req.onsuccess=()=>resolve(req.result);req.onerror=()=>reject(req.error)})
 const update=label=>new Promise((resolve,reject)=>{const tx=db.transaction(['items','userProfiles'],'readwrite');tx.objectStore('items').put({id:'i',title:label,content:label});tx.objectStore('userProfiles').put({id:'p',status:label});tx.oncomplete=resolve;tx.onabort=()=>reject(tx.error)})
 try{
  await update('old');const old=await memoryTablesFingerprint(db)
  const pending=memoryTablesFingerprint(db),write=update('new')
  const observed=await pending;await write;const newer=await memoryTablesFingerprint(db)
  assert.notEqual(old,newer);assert.equal(observed,old,'首次读取已排在写之前，必须全旧，不能混入新表')
 }finally{db.close()}
})

test('本地工具策略端点读写真数组，拒绝策略跨重读保留，损坏或不可读不回退成自动授权',async()=>{
 const {localHandle}=await import('../src/localBackend.mjs')
 const s=mem(),old=globalThis.localStorage;globalThis.localStorage=s
 try{
  const save=(person,tool,mode)=>localHandle('/api/agent/policies',{method:'PUT',body:JSON.stringify({person,tool,mode})})
  const read=person=>localHandle('/api/agent/policies?person='+person,{method:'GET'})
  assert.equal((await save('a','fixture_tool','deny')).status,200)
  assert.equal((await save('b','fixture_tool','ask')).status,200)
  assert.deepEqual(await (await read('a')).json(),{policies:[{tool:'fixture_tool',mode:'deny'}]})
  assert.deepEqual(await (await read('b')).json(),{policies:[{tool:'fixture_tool',mode:'ask'}]})
  const key='ai-home.local.policies';s.setItem(key,'[{"person":"a","tool":"fixture_tool","mode":"invalid"}]')
  assert.equal((await read('a')).ok,false)
  assert.equal((await save('a','fixture_tool','auto')).ok,false)
  assert.match(s.getItem(key),/invalid/)
 }finally{globalThis.localStorage=old}
})
test('旧快照与旧镜像无版本戳：不同助手的记忆同时保住，同一助手即时镜像优先，settingsOnly不隐藏未入镜像的值',async()=>{
 const {readLocalState,warmupIdbState,stripMirroredHeavyFields,__resetIdbStateForTests}=await import('../src/idbStateStore.mjs')
 const s=mem(),old=globalThis.localStorage;globalThis.localStorage=s
 Object.defineProperties(s,{length:{get(){return keys.length}},key:{value:i=>keys[i]??null}})
 const keys=['ai-home.local.state','ai-home.memory']
 s.setItem(keys[0],JSON.stringify({version:2,memory:{a:'快照甲',b:'快照乙'}}));s.setItem(keys[1],JSON.stringify({a:'即时甲',c:'镜像丙'}))
 try{
  __resetIdbStateForTests();await warmupIdbState(s)
  const state=(await readLocalState(s)).state
  assert.deepEqual(state.memory,{a:'即时甲',b:'快照乙',c:'镜像丙'})
  assert.deepEqual(stripMirroredHeavyFields(state,s).memory,state.memory)
 }finally{__resetIdbStateForTests();globalThis.localStorage=old}
})
