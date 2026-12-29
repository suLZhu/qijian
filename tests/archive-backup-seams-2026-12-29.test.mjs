import test from 'node:test'
import assert from 'node:assert/strict'
import 'fake-indexeddb/auto'
import {saveLargeChats,saveGroupChat,freezeDueChatHistory,currentLargeChats,currentGroupChat,readCompleteLargeChats,readCompleteGroupChat,CHAT_CONVERSATIONS,CHAT_ACTIVE,CHAT_MESSAGES} from '../src/largeChatStore.mjs'
import {buildBackupPayload} from '../src/backupService.mjs'
import {executeBackupRestore} from '../src/backupRestore.mjs'
import {scopeAssistantBackup} from '../src/backupAssistant.mjs'
import {localHandle} from '../src/localBackend.mjs'
import {clearRestoreCommittedForTests} from '../src/restoreWriteGate.mjs'

class Storage {
  constructor(){this.map=new Map()}
  get length(){return this.map.size}
  key(i){return [...this.map.keys()][i]??null}
  getItem(k){return this.map.get(k)??null}
  setItem(k,v){this.map.set(k,String(v))}
  removeItem(k){this.map.delete(k)}
}
const storage=globalThis.localStorage=new Storage()
const A='assistant-fixture-a',B='assistant-fixture-b',day=86400000
const now=Date.now(),coldAt=new Date(now-35*day).toISOString(),hotAt=new Date(now-day).toISOString()
const msg=(id,content,at,asset)=>({id,role:'user',at,content,...(asset?{attachments:[{assetId:asset,type:'image/png',preview:'/api/attachments/'+asset}]}:{})})
const conv=(id,messages)=>({id,title:id,updatedAt:messages.at(-1)?.at||hotAt,messages})
const upload=async()=>{const r=await localHandle('/api/attachments',{method:'POST',body:JSON.stringify({mime:'image/png',name:'archive.png',data:'AQIDBA=='})});assert.equal(r.status,201);return (await r.json()).id}
const owners={ [A]:'a', [B]:'b' }
const json=JSON.stringify
const backupOptions={localMode:true,collectAlbum:async()=>({rows:[],assets:[]}),collectMemorySnapshot:async()=>({emotions:[],dreams:{}})}
const restore=async(local,extra={})=>{
 const result=await executeBackupRestore({storage,local,useIndexedChats:true,markPending:false,applyIndexed:async()=>async()=>{},syncServer:async()=>{},...extra})
 clearRestoreCommittedForTests()
 return result
}
test('7天聊天包贯穿真实备份、群聊、附件保留、合并恢复及回滚',async()=>{
 const id=await upload(), groupImage=await upload()
 const oldA=msg('a-old','冷包锁柜口令793416',coldAt,id)
 const hotA=msg('a-recent','近期对话',hotAt)
 const oldB=msg('b-old','另一助手旧原文',coldAt)
 const hotB=msg('b-recent','另一助手近期',hotAt)
 const source={[A]:[conv('a',[oldA,hotA])],[B]:[conv('b',[oldB,hotB])]}
 const group={id:'circle:'+json([A,B]),memberIds:[A,B],legacyGroupKey:json([A,B]),messages:[
   {id:'g-old',authorId:null,text:'群聊旧图',at:coldAt,imageId:groupImage},
   {id:'g-new',authorId:A,text:'群聊近期',at:hotAt},
 ]}
 await saveLargeChats(source,owners,{complete:true})
 await saveGroupChat(group,{complete:true})
 await freezeDueChatHistory(currentLargeChats().conversations)
 assert.ok(!currentLargeChats().conversations[A][0].messages.some(x=>x.id==='a-old'),'旧消息不得出现在热投影')
 assert.ok(!currentGroupChat().messages.some(x=>x.id==='g-old'),'旧群聊不得出现在热投影')
 // 对完整旧 GET 契约与本地历史兼容查找进行真实请求，无模型和网络。
 const state=await (await localHandle('/api/state',{method:'GET'})).json()
 assert.deepEqual(state.state.conversations,source)
 const backup=await buildBackupPayload('full',[A,B],backupOptions)
 assert.deepEqual(JSON.parse(backup.data.local[CHAT_CONVERSATIONS]),source)
 assert.deepEqual(JSON.parse(backup.data.local['ai-home.companionCircle.chat.v1.'+group.legacyGroupKey]),group.messages)
 assert.deepEqual(new Set(backup.data.indexed.attachments.map(a=>a.id)),new Set([id,groupImage]))
 for(const asset of [id,groupImage]){
   const response=await localHandle('/api/attachments/'+asset,{method:'DELETE'})
   assert.equal(response.status,200)
   assert.equal((await response.json()).retained,true,'冷包附件不能误删')
 }
 // 本机新增一条消息，恢复旧包不得擦除新消息或另一助手的冷包。
 const extra=msg('a-later','新对话',new Date(now-1000).toISOString())
 await saveLargeChats({...currentLargeChats().conversations,[A]:[conv('a',[hotA,extra])]},owners)
 const groupExtra={id:'g-later',authorId:B,text:'群聊新消息',at:extra.at}
 await saveGroupChat({...currentGroupChat(),messages:[...currentGroupChat().messages,groupExtra]})
 await restore(backup.data.local)
 const merged=await readCompleteLargeChats(),mergedG=await readCompleteGroupChat()
 assert.deepEqual(merged.conversations[A][0].messages.map(m=>m.id),['a-old','a-recent','a-later'])
 assert.deepEqual(merged.conversations[B],source[B])
 assert.deepEqual(mergedG.messages.map(m=>m.id),['g-old','g-new','g-later'])
 // 按助手恢复后另一个助手的冷原文照旧；模拟同步出错必须全量回滚。
 const scoped=scopeAssistantBackup(backup,'chat',A)
 await assert.rejects(restore(scoped.data.local,{chatAssistant:A,syncServer:async()=>{throw Error('fixture rollback')}}),/fixture rollback/)
 const after=await readCompleteLargeChats()
 assert.deepEqual(after.conversations,merged.conversations)
 assert.deepEqual((await readCompleteGroupChat()).messages,mergedG.messages)
})

test('已提交冷分片损坏时备份与附件物理删除失败，不拿热区冒充完整数据',async()=>{
 const asset=await upload()
 const old=msg('protected-old','旧冷原文',coldAt,asset)
 await saveLargeChats({[A]:[conv('a',[old,msg('protected-hot','近期',hotAt)])],[B]:[]},{[A]:'a'},{complete:true})
 await freezeDueChatHistory(currentLargeChats().conversations)
 const db=await new Promise((resolve,reject)=>{const q=indexedDB.open('qijian-local-chats',1);q.onsuccess=()=>resolve(q.result);q.onerror=()=>reject(q.error)})
 const latest=await new Promise((resolve,reject)=>{
  const tx=db.transaction('snapshots','readonly'),table=tx.objectStore('snapshots')
  const current=table.get('current'),previous=table.get('previous')
  tx.oncomplete=()=>resolve([current.result,previous.result].filter(Boolean).sort((a,b)=>b.generation-a.generation)[0])
  tx.onabort=()=>reject(tx.error)
 })
 const ref=latest.streams.flatMap(s=>s.refs).find(r=>r.cold&&r.ids.includes(old.id))
 assert.ok(ref,'fixture must remove an actual frozen segment')
 await new Promise((resolve,reject)=>{
  const tx=db.transaction('snapshots','readwrite');tx.objectStore('snapshots').delete(ref.key)
  tx.oncomplete=resolve;tx.onabort=()=>reject(tx.error)
 })
 db.close()
 await assert.rejects(()=>buildBackupPayload('full',[A,B],backupOptions),/分片|损坏|读取|冻结/)
 const deleted=await localHandle('/api/attachments/'+asset,{method:'DELETE'})
 assert.ok(!deleted.ok,'读取损坏后不能删除附件')
 assert.equal((await localHandle('/api/attachments/'+asset)).status,200)
})
