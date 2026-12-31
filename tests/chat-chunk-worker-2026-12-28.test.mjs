import test from 'node:test'
import assert from 'node:assert/strict'
import 'fake-indexeddb/auto'
import {createChatChunkStorage} from '../src/chatChunkStorage.mjs'
import {historyWorkerCommand as command} from '../src/historyWorker.mjs'
import {createHistoryIndex,historyPreflight,searchMemoryChat} from '../src/historyIndex.mjs'
import {runHistoryPreRetrieval} from '../src/vectorRecall.mjs'
import {blankMemoryState,appendRecord} from '../src/memoryCore.mjs'
import {syncMediaPool,inspectPoolReferences} from '../src/backupPool.mjs'
import {sha256HexBytes} from '../src/backupSlim.mjs'

const openDb=()=>new Promise((resolve,reject)=>{
 const q=indexedDB.open('chunk-test',1)
 q.onupgradeneeded=()=>q.result.createObjectStore('snapshots')
 q.onsuccess=()=>resolve(q.result);q.onerror=()=>reject(q.error)
})
const db=await openDb()
const raw=(mode,key,value)=>new Promise((resolve,reject)=>{
 const tx=db.transaction('snapshots',mode==='get'?'readonly':'readwrite'),store=tx.objectStore('snapshots')
 const req=mode==='get'?store.get(key):mode==='delete'?store.delete(key):store.put(value,key)
 tx.oncomplete=()=>resolve(req.result);tx.onabort=()=>reject(tx.error)
})
const rows=Array.from({length:400},(_,i)=>({id:'m'+i,role:i%2?'assistant':'user',content:'旧聊天'+i,versions:[{content:'历史版本'+i}]}))
const snap=(generation,messages=rows)=>({version:2,generation,conversations:{a:[{id:'c',title:'会话',messages}],b:[]},activeConversationIds:{a:'c'}})
test('双代迁移分片、真正增量写入、异常原子回滚、单代损坏不连坐另一代',async()=>{
 const store=createChatChunkStorage(async()=>db)
 await raw('put','current',snap(1))
 const legacy=await store.decode('current',await store.raw('current'))
 assert.deepEqual(legacy,snap(1))
 const next=snap(2,[...legacy.conversations.a[0].messages,{id:'m400',role:'user',content:'新话'}])
 await store.write('previous',next,'current',legacy)
 assert.deepEqual(await raw('get','current'),snap(1),'第一次迁移保留完整旧代')
 assert.deepEqual(await store.decode('previous',await store.raw('previous')),next)
 const third=snap(3,[...next.conversations.a[0].messages,{id:'m401',role:'user',content:'再说'}])
 await store.write('current',third,'previous',next)
 const fourth=snap(4,[...third.conversations.a[0].messages,{id:'m402',role:'assistant',content:'收到'}])
 let chunkWrites=0
 const original=IDBObjectStore.prototype.put
 IDBObjectStore.prototype.put=function(v,k){if(typeof k==='string'&&k.startsWith('chat-chunk:'))chunkWrites++;return original.call(this,v,k)}
 try{await store.write('previous',fourth,'current',third)}finally{IDBObjectStore.prototype.put=original}
 assert.equal(chunkWrites,1,'只写尾部分片，不碰前面的完整聊天')
 assert.deepEqual(await store.decode('previous',await store.raw('previous')),fourth)
 assert.deepEqual(await store.decode('current',await store.raw('current')),third)
 const fifth=snap(5,[...fourth.conversations.a[0].messages,{id:'m403',role:'user',content:'不能丢'}])
 // Corrupt *manifest commit* after changed chunks queued; old chunks must roll back too.
 IDBObjectStore.prototype.put=function(v,k){if(k==='current')throw Error('disk full');return original.call(this,v,k)}
 try{await assert.rejects(store.write('current',fifth,'previous',fourth),/disk full/)}
 finally{IDBObjectStore.prototype.put=original}
 assert.deepEqual(await store.decode('current',await store.raw('current')),third)
 const currentManifest=await raw('get','current')
 const previousManifest=await raw('get','previous')
 assert.notEqual(currentManifest.streams[0].refs[0].key,previousManifest.streams[0].refs[0].key,'双代物理独立')
 await raw('delete',previousManifest.streams[0].refs[0].key)
 await assert.rejects(store.decode('previous',await store.raw('previous')),/分片缺失/)
 assert.deepEqual(await store.decode('current',await store.raw('current')),third)
 await store.remove('previous')
 assert.equal(await raw('get','previous'),undefined)
 for(const ref of previousManifest.streams[0].refs)assert.equal(await raw('get',ref.key),undefined)
})
function seedScope(scope,convs){
 command({scope,op:'begin',keys:convs.map(c=>c.id)})
 for(const c of convs){
  const {messages,...meta}=c
  command({scope,op:'meta',key:c.id,meta,length:messages.length})
  command({scope,op:'patch',key:c.id,rows:messages.map((m,i)=>[i,m])})
 }
}
test('同一历史算法在独立索引作用域中保持数字、日期、删除、隐私与语义复核一致',async()=>{
 const at='2026-12-27T02:00:00.000Z', today='2026-12-28T02:00:00.000Z'
 const c={id:'old',title:'旧话',messages:[
  {id:'good',role:'user',content:'昨天的编号 ４８２９１',at},
  {id:'near',role:'user',content:'相近编号 482910',at},
  {id:'today',role:'user',content:'今天的编号 48291',at:today},
  {id:'secret',role:'user',content:'秘密编号 48291',at,workerPrivate:true,privacyLevel:'L3_intimate'},
 ]}
 const scope='worker-test',cores=[blankMemoryState()],text='昨天说的48291是什么', options={now:Date.parse(today),timeZone:'Asia/Shanghai',excludeIds:new Set()}
 seedScope(scope,[c])
 const index=createHistoryIndex();index.sync([c],{allow:(_,m)=>!m.workerPrivate})
 const prepared=command({scope,op:'prepare',cores,text,recent:[],options,refs:[{sessionId:'old',refId:'good'},{sessionId:'old',refId:'secret'}]})
 assert.deepEqual(prepared.keyword,historyPreflight(index,text,[],{...options,budget:100000}))
 assert.equal(prepared.current[0].id,'good');assert.equal(prepared.current[1],null)
 const adapter={prepare:(text,recent,options,refs)=>command({scope,op:'prepare',cores,text,recent,options,refs})}
 const result=await runHistoryPreRetrieval({index:adapter,text,now:options.now,timeZone:options.timeZone})
 assert.ok(result.hits.some(row=>row.id==='good'));assert.ok(!result.hits.some(row=>['near','today','secret'].includes(row.id)))
 // Explicit source read uses existing tool implementation and strict privacy.
 const query={source:'chat',conversationId:'old',messageId:'good'}
 assert.deepEqual(command({scope,op:'explicit',cores,query,options}),searchMemoryChat(createHistoryIndex(),[c],cores,query,options))
 seedScope(scope,[{...c,messages:c.messages.filter(m=>m.id!=='good')}])
 const after=command({scope,op:'prepare',cores,text,recent:[],options,refs:[{sessionId:'old',refId:'good'}]})
 assert.equal(after.current[0],null);assert.ok(!after.keyword.hits.some(row=>row.id==='good'))
 seedScope('other-scope',[{id:'other',messages:[{id:'x',role:'user',content:'完全独立',at}]}])
 assert.equal(command({scope:'other-scope',op:'prepare',cores,text,recent:[],options,refs:[{sessionId:'old',refId:'good'}]}).current[0],null)
})
test('用户搜索不丢群聊、引用和助手归属；原生哈希验真不搬原图',async()=>{
 const at='2026-12-27T02:00:00.000Z'
 seedScope('ui',[{id:'p',workerOwner:'a',messages:[{id:'p1',role:'user',content:'用户的话',quote:{text:'猫咪'},at}]},
 {id:'g',workerGroup:true,messages:[{id:'g1',authorId:'a',authorName:'甲',text:'猫咪',at}]}])
 const found=command({scope:'ui',op:'ui-search',input:{assistants:[{id:'a',name:'甲'}],groupConversationId:'g',query:'猫咪'}})
 assert.equal(found.total,2);assert.equal(found.hits.find(x=>x.kind==='private').assistantId,'a')
 const bytes=new Uint8Array([1,2,3,4]),hash=await sha256HexBytes(bytes)
 const name=hash+'.png'
 let reads=0,checks=0
 const pool={list:()=>[{name,size:4}],save:()=>{throw Error('不应该重写')},read:()=>{reads++;throw Error('不应该搬字节')},verify:async(n,h)=>{checks++;assert.equal(n,name);assert.equal(h,hash);return{ok:true,match:true}}}
 const result=await syncMediaPool([{id:'asset',hash,size:4,mime:'image/png'}],pool)
 assert.equal(result.skipped,1);assert.equal(reads,0);assert.equal(checks,1)
})
