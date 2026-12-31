import test from 'node:test'
import assert from 'node:assert/strict'
import 'fake-indexeddb/auto'
import {saveLargeChats,saveGroupChat,currentLargeChats,currentGroupChat,CHAT_CONVERSATIONS,GROUP_CHAT_KEY_PREFIX} from '../src/largeChatStore.mjs'
import {executeBackupRestore} from '../src/backupRestore.mjs'
import {cheapBackupFingerprint,buildBackupPayload} from '../src/backupService.mjs'
import {restoreJournalStatus,clearRestoreCommittedForTests} from '../src/restoreWriteGate.mjs'
import {makeBackupEnvelope} from '../src/backups.mjs'
import {attachBackupManifest} from '../src/backupManifest.mjs'
import {buildBundle,splitFullPayload,verifyCompleteBackupFile,runBackupPlan} from '../src/backupPlan.mjs'
import {readLocalStateSync} from '../src/idbStateStore.mjs'
const m=new Map()
const storage=globalThis.localStorage={get length(){return m.size},key:i=>[...m.keys()][i]??null,getItem:k=>m.get(k)??null,setItem:(k,v)=>m.set(k,String(v)),removeItem:k=>m.delete(k)}
const c=(id,ids)=>({id,title:id,messages:ids.map(id=>({role:'user',content:id,id})),updatedAt:'2026-12-27T00:00:00Z'})
const gid='["a","b"]',g=ids=>({id:'circle:'+gid,legacyGroupKey:gid,memberIds:['a','b'],messages:ids.map(id=>({id,text:id,at:'2026-12-27T00:00:00Z'}))})
const groupKey=GROUP_CHAT_KEY_PREFIX+gid
const restore=local=>executeBackupRestore({storage,local,mode:'merge',restoreScope:'partial',useIndexedChats:true,applyIndexed:async()=>async()=>{},syncServer:async()=>{}})
test('群聊专库单独新增后每日计划不再误判 unchanged，完整备份涵盖群聊',async()=>{
 await saveLargeChats({a:[c('old',['m1','m2']),c('new',['m3'])],b:[c('b',['b1'])]},{a:'new',b:'b'})
 await saveGroupChat(g(['g1']))
 await buildBackupPayload('full',['a','b'],{localMode:true})
 const first=await cheapBackupFingerprint()
 await saveGroupChat(g(['g1','g2']))
 assert.notEqual(await cheapBackupFingerprint(),first)
 const files=new Map(), t=Date.parse('2026-12-26T03:00:00Z')
 const pool={list:()=>[],ensureNomedia:()=>({ok:true}),save:()=>({ok:true}),read:()=>({ok:false})}
 const deps={people:['a','b'],storage,available:()=>true,list:()=>[...files].map(([name,content])=>({name,size:content.length,modifiedAt:t})),save:(name,content)=>{files.set(name,content);return {ok:true,name}},read:name=>({ok:files.has(name),content:files.get(name)}),remove:name=>files.delete(name),build:(kind,p)=>buildBackupPayload(kind,p,{localMode:true}),fingerprint:()=>cheapBackupFingerprint(),pool}
 assert.equal((await runBackupPlan({...deps,now:t})).mode,'weekly')
 await saveGroupChat(g(['g1','g2','g3']))
 const result=await runBackupPlan({...deps,now:t+864e5})
 assert.equal(result.mode,'daily');assert.ok(result.saved.length);assert.ok(result.categories.includes('chat'))
})
test('并集恢复保留两助手、新会话、新消息、群聊；同 ID 保留当前编辑',async()=>{
 await restore({[CHAT_CONVERSATIONS]:JSON.stringify({a:[c('old',['m1','old-only'])]}),[groupKey]:JSON.stringify(g(['g1','g-old']).messages)})
 const chats=currentLargeChats().conversations
 assert.deepEqual(chats.b.map(c=>c.id),['b'])
 assert.ok(chats.a.some(c=>c.id==='new'))
 assert.deepEqual(new Set(chats.a.find(c=>c.id==='old').messages.map(m=>m.id)),new Set(['m1','m2','old-only']))
 assert.deepEqual(new Set(currentGroupChat().messages.map(m=>m.id)),new Set(['g1','g2','g3','g-old']))
 clearRestoreCommittedForTests()
})
test('私聊落盘后群聊失败：私聊回滚，原群聊和标记均正确',async()=>{
 const before=JSON.stringify(currentLargeChats().conversations),group=JSON.stringify(currentGroupChat().messages)
 const original=IDBObjectStore.prototype.put
 IDBObjectStore.prototype.put=function(value,key){
  if(typeof key==='string'&&(key.startsWith('group.')||key.startsWith('chat-chunk:group.'))&&value?.messages?.some(m=>m.id==='injected'))throw Error('synthetic group write failure')
  return original.call(this,value,key)
 }
 try{
   await assert.rejects(restore({[CHAT_CONVERSATIONS]:JSON.stringify({a:[c('incoming',['m'])]}),[groupKey]:JSON.stringify(g(['injected']).messages)}),/synthetic group write failure/)
   assert.equal(JSON.stringify(currentLargeChats().conversations),before)
   assert.equal(JSON.stringify(currentGroupChat().messages),group)
   assert.equal(restoreJournalStatus(storage).present,false)
 }finally{IDBObjectStore.prototype.put=original}
})
test('旧每日增量整行恢复只更新提供的快照字段',async()=>{
 const key='ai-home.local.state'
 storage.setItem(key,JSON.stringify({assistants:[{id:'a',name:'Current'}],themePrefs:{current:'Flower'},worldEntries:[{id:'book'}],modelProfiles:[{id:'model'}]}))
 await restore({[key]:JSON.stringify({worldEntries:[{id:'past-book'}]})})
 const state=readLocalStateSync(storage)
 assert.deepEqual(state.assistants,[{id:'a',name:'Current'}])
 assert.deepEqual(state.themePrefs,{current:'Flower'})
 assert.deepEqual(state.modelProfiles,[{id:'model'}])
 assert.deepEqual(state.worldEntries,[{id:'past-book'}])
 clearRestoreCommittedForTests()
})
test('空整体、坏聊天不允许标为已验证完整点，即使哈希正确',async()=>{
 const name='栖间-整体-空.json'
 const empty=await attachBackupManifest(makeBackupEnvelope('full',{}))
 assert.notEqual(await verifyCompleteBackupFile(name,()=>({ok:true,content:JSON.stringify(empty)})),'verified')
 const bad=await buildBundle({mode:'weekly',categories:splitFullPayload(makeBackupEnvelope('full',{[CHAT_CONVERSATIONS]:JSON.stringify({a:[null]})}))})
 assert.notEqual(await verifyCompleteBackupFile(name,()=>({ok:true,content:bad})),'verified')
})
test('回滚本身失败则保留 journal，禁止把混合代当正常数据',async()=>{
 const original=IDBObjectStore.prototype.put
 let groupFailed=false
 IDBObjectStore.prototype.put=function(value,key){
  if(typeof key==='string'&&(key.startsWith('group.')||key.startsWith('chat-chunk:group.'))&&value?.messages?.some(m=>m.id==='inject-failure')){groupFailed=true;throw Error('synthetic group write failure')}
  if(groupFailed&&(key==='current'||key==='previous'))throw Error('synthetic rollback failure')
  return original.call(this,value,key)
 }
 try{
  await assert.rejects(restore({[CHAT_CONVERSATIONS]:JSON.stringify({a:[c('incoming2',['m'])]}),[groupKey]:JSON.stringify(g(['inject-failure']).messages)}),/回滚不完整/)
  assert.equal(restoreJournalStatus(storage).leftover,true)
 }finally{IDBObjectStore.prototype.put=original}
})
