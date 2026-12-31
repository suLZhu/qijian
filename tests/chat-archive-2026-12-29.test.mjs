import test from 'node:test'
import assert from 'node:assert/strict'
import 'fake-indexeddb/auto'
import {createChatChunkStorage,CHAT_HOT_DAYS} from '../src/chatChunkStorage.mjs'
import {historyQueryTokens} from '../src/historyIndex.mjs'
const openDb=()=>new Promise((resolve,reject)=>{const q=indexedDB.open('archive-test',1);q.onupgradeneeded=()=>q.result.createObjectStore('snapshots');q.onsuccess=()=>resolve(q.result);q.onerror=()=>reject(q.error)})
const db=await openDb(),store=createChatChunkStorage(async()=>db)
const now=Date.parse('2026-12-29T08:00:00Z'),cutoff=now-CHAT_HOT_DAYS*86400000
const msg=(id,at,content=id)=>({id,at:new Date(at).toISOString(),role:'user',content})
const cold=Array.from({length:130},(_,i)=>msg('old'+i,cutoff-20000+i,i===20?'历史锁柜口令 ４８２９１':'旧聊天'))
cold[21].privacyLevel='L3_intimate'
const hot=[msg('edge',cutoff),msg('new',now)]
const row=(generation,messages)=>({version:2,generation,conversations:{a:[{id:'conversation',title:'测试',messages}],b:[{id:'other',messages:[msg('secret',cutoff-1,'不同助手 48291')]}]},activeConversationIds:{a:'conversation'}})
test('7天冻结只在空闲迁移执行、双代同源保留原文、后续滚动不重写已有冷段',async()=>{
 const first=row(1,[...cold,...hot])
 await store.write('current',first)
 assert.deepEqual(await store.decode('current',await store.raw('current'),{hotOnly:true}),first)
 const second=await store.write('previous',row(2,[...cold,...hot]),'current',first,{freeze:true,now})
 assert.deepEqual(second.conversations.a[0].messages,hot)
 const manifest=await store.raw('previous')
 assert.equal(manifest.version,4)
 assert.deepEqual(await store.decode('previous',manifest,{hotOnly:true}),second)
 assert.deepEqual((await store.complete('previous')).conversations.a[0].messages,[...cold,...hot])
 assert.equal(store.coldCount('previous','a','conversation'),130)
 assert.equal(store.hasFrozenPrivateSource('previous','a','conversation',['old21']),true)
 assert.equal(store.hasFrozenPrivateSource('previous','a','conversation',['old20']),false)
 assert.equal(store.hasFrozenPrivateSource('previous','a','conversation',['old20','old22']),true)
 assert.equal(store.hasFrozenPrivateSource('previous','a','conversation',['old20','new']),true)
 assert.deepEqual((await store.readFrozen('previous','a','conversation',{start:60,count:40})).rows,cold.slice(60,100))
 assert.equal((await store.readFrozen('previous','a','conversation',{messageId:'old20',count:40})).rows[20].id,'old20')
 const result=await store.candidates('previous',{owners:['a'],terms:historyQueryTokens('48291')})
 assert.equal(result.length,1);assert.ok(result[0].messages.some(m=>m.id==='old20'));assert.ok(!result[0].messages.some(m=>m.id==='secret'))
 const before=store.coldVersion('previous',['a'])
 const third=await store.write('current',row(3,[...hot,msg('latest',now+1)]),'previous',second)
 assert.equal(third.conversations.a[0].messages.length,3)
 assert.deepEqual(store.coldVersion('current',['a']),before,'ordinary dual-slot append keeps cold logical revision')
 const fourth=await store.write('previous',row(4,[...third.conversations.a[0].messages]),'current',third,{freeze:true,now:now+1})
 assert.deepEqual(fourth.conversations.a[0].messages.map(m=>m.id),['new','latest'])
 const nextManifest=store.manifest('previous')
 assert.notDeepEqual(store.coldVersion('previous',['a']),before,'new cold segment invalidates verified query rows')
 assert.deepEqual(nextManifest.streams[0].refs.filter(r=>r.cold).slice(0,3).map(r=>r.segment),manifest.streams[0].refs.filter(r=>r.cold).map(r=>r.segment))
 assert.deepEqual((await store.complete('previous')).conversations.a[0].messages.map(m=>m.id),[...cold,...hot,msg('latest',now+1)].map(m=>m.id))
 // On process restart both manifests describe their shared immutable
 // segments. An ordinary append must not clone any already present cold
 // payload to verify unchanged revisions (count(key) checks existence).
 const reopened=createChatChunkStorage(async()=>db)
 const latest=await reopened.raw('previous');await reopened.raw('current')
 const warm=await reopened.decode('previous',latest,{hotOnly:true})
 let coldReads=0
 const originalGet=IDBObjectStore.prototype.get
 IDBObjectStore.prototype.get=function(key){if(String(key).includes('archive'))coldReads++;return originalGet.call(this,key)}
 try{
   // A newly frozen edge segment isn't in the prior slot: only that segment
   // is read and copied (no existing 130-row cold payloads).
   await reopened.write('current',{...warm,generation:5,conversations:{...warm.conversations,a:[{...warm.conversations.a[0],messages:[...warm.conversations.a[0].messages,msg('more',now+2)]}]}},'previous',warm)
 }finally{IDBObjectStore.prototype.get=originalGet}
 assert.equal(coldReads,2,'only the newly frozen edge is read/copy/verified')
 const restart=createChatChunkStorage(async()=>db)
 const last=await restart.decode('current',await restart.raw('current'),{hotOnly:true});await restart.raw('previous')
 coldReads=0
 IDBObjectStore.prototype.get=function(key){if(String(key).includes('archive'))coldReads++;return originalGet.call(this,key)}
 try{await restart.write('previous',{...last,generation:6,conversations:{...last.conversations,a:[{...last.conversations.a[0],messages:[...last.conversations.a[0].messages,msg('next',now+3)]}]}},'current',last)}
 finally{IDBObjectStore.prototype.get=originalGet}
 assert.equal(coldReads,0,'normal append after restart must not read any committed matching cold payload')

 // Explicit full replacement must delete obsolete frozen raw bytes.
 await reopened.write('current',row(6,[msg('only',now)]),'previous',fourth,{complete:true})
 const current=await reopened.decode('current',await reopened.raw('current'))
 assert.deepEqual(current.conversations.a[0].messages,[msg('only',now)])
 assert.deepEqual(reopened.coldVersion('current',['a']),[],'full replacement invalidates removed cold evidence')
 // Previous independent generation remains recoverable, or corruption is
 // reported as failure; never promote a heat-only slice as a complete backup.
 const ref=nextManifest.streams[0].refs[0]
 await new Promise((resolve,reject)=>{const tx=db.transaction('snapshots','readwrite');tx.objectStore('snapshots').delete(ref.key);tx.oncomplete=resolve;tx.onabort=reject})
 await assert.rejects(store.complete('previous'),/分片缺失/)
})
