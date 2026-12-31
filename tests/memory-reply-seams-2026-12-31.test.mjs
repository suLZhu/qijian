import test from 'node:test'
import assert from 'node:assert/strict'
import 'fake-indexeddb/auto'
import {blankMemoryState,runMemoryTool,searchRecords,appendRecord,unresolvedOp,addNote} from '../src/memoryCore.mjs'
import {readCoreState,saveCoreState,readCoreForModel} from '../src/memoryCoreStore.mjs'
import {detachConversationSource,propagateDestroy} from '../src/destroyPropagation.mjs'
import {createHistoryIndex,searchMemoryChat} from '../src/historyIndex.mjs'
import {historyWorkerCommand} from '../src/historyWorker.mjs'
import {messageVectorItems,syncVectorIndex} from '../src/vectorRecall.mjs'
class Storage{m=new Map();get length(){return this.m.size}key(i){return [...this.m.keys()][i]}getItem(k){return this.m.get(k)??null}setItem(k,v){this.m.set(k,String(v))}removeItem(k){this.m.delete(k)}}
test('私密工具写入强制 L3；普通工具不能篡改或返回 L3 原文',()=>{
 const s=blankMemoryState(),ctx={by:'a',allowL3:true,privateTurn:true,anchor:{conversationId:'c',messageId:'p'}}
 const w=runMemoryTool(s,'memory_append',{text:'紫水晶柜子试验码 916435',level:'L1'},ctx)
 assert.equal(w.state.records[0].level,'L3')
 assert.deepEqual(searchRecords(w.state,{query:'紫水晶柜子试验码',allowL3:false}),[])
 assert.equal(runMemoryTool(w.state,'memory_correct',{id:w.result.id},{allowL3:false}).result.saved,false)
 assert.equal(runMemoryTool(w.state,'memory_cleanup',{id:w.result.id},{allowL3:false}).result.saved,false)
 assert.equal(runMemoryTool(w.state,'memory_supersede',{id:w.result.id,text:'改写'},{allowL3:false}).result.saved,false)
 const u=unresolvedOp(w.state,{action:'add',text:'白鲸私密事项9071',level:'L3'})
 const close=runMemoryTool(u.state,'memory_unresolved',{action:'close',id:u.item.id},{allowL3:false})
 assert.equal(close.result.saved,false);assert.equal(close.state.unresolved[0].status,'open')
 assert.ok(!JSON.stringify(close.result).includes('9071'))
 const n=addNote(u.state,{text:'仅自己可见便条',level:'L3'})
 assert.equal(runMemoryTool(n.state,'memory_append',{noteId:n.note.id,text:'越权回答'},{allowL3:false}).result.saved,false)
 const newUnresolved=runMemoryTool(s,'memory_unresolved',{action:'add',text:'私密任务'},ctx)
 assert.equal(newUnresolved.state.unresolved[0].level,'L3')
 const newThread=runMemoryTool(s,'memory_thread_close',{text:'暗号'},ctx)
 assert.equal(newThread.state.threads[0].level,'L3')
})
test('存量普通级私密来源记忆在模型读取前升级，普通原话不升级',()=>{
 const storage=new Storage(),A='probe'
 let s=appendRecord(blankMemoryState(),{id:'old',text:'旧漏标私密测试词',anchor:{conversationId:'c',messageId:'p'}}).state
 s=appendRecord(s,{id:'public',text:'正常资料',anchor:{conversationId:'c',messageId:'q'}}).state
 saveCoreState(A,s,storage)
 const conv=[{id:'c',messages:[{id:'p',privacyLevel:'L3_intimate'},{id:'q'}]}]
 const actual=readCoreForModel(A,conv,storage)
 assert.equal(actual.records.find(r=>r.id==='old').level,'L3')
 assert.equal(actual.records.find(r=>r.id==='public').level,'L1')
 assert.equal(readCoreState(A,storage).records.find(r=>r.id==='old').level,'L3')
})
test('异步拆原话期间新记忆不会被旧快照丢失；向量读取失败如实回报',async()=>{
 const storage=new Storage();globalThis.localStorage=storage
 const A='probe-a',src='deleted-window'
 saveCoreState(A,appendRecord(blankMemoryState(),{id:'old',text:'待拆锚的事实',anchor:{sessionId:src,messageId:'oldmsg'}}).state,storage)
 let unblock
 const blocked=new Promise(r=>unblock=r)
 const deleting=detachConversationSource(A,src,{storage,people:[A],vectorStoreImpl:{getAll:async()=>{await blocked;return[]},deleteKeys:async()=>{}}})
 saveCoreState(A,appendRecord(readCoreState(A,storage),{id:'new',text:'删除原话期间新写入的记忆'}).state,storage)
 unblock();await deleting
 assert.deepEqual(readCoreState(A,storage).records.map(r=>r.id),['old','new'])
 assert.equal(readCoreState(A,storage).records[0].anchor,null)
 const doomed=appendRecord(readCoreState(A,storage),{id:'doomed',text:'研究样本销毁标记一二三四五'}).state
 saveCoreState(A,doomed,storage)
 const result=await propagateDestroy(A,doomed.records.find(r=>r.id==='doomed'),{storage,people:[A],vectorStoreImpl:{getAll:async()=>{throw Error('模拟向量库读取失败')},deleteKeys:async()=>{throw Error('不可达')}}})
 assert.ok(result.failures.some(r=>r.includes('模拟向量库读取失败')))
})
test('自动预检、显式查询、向量都排除待发/半截/系统提示；排除 ID 也不能通过锚点读取',()=>{
 const now=Date.now(),at=new Date(now-86400000).toISOString(),s=blankMemoryState()
 const rows=[{id:'pending',role:'user',at,content:'紫杉试验码 114466',pending:true},{id:'partial',role:'assistant',at,content:'紫杉试验码 885599',streaming:true},{id:'notice',role:'assistant',at,content:'紫杉试验码 442233',contextNote:'接口提示'},{id:'real',role:'user',at,content:'紫杉试验码 793416'}]
 const scope='probe',call=(op,args)=>historyWorkerCommand({scope,op,...args})
 call('begin',{keys:['k']});call('meta',{key:'k',meta:{id:'c',title:'探针'},length:rows.length});call('patch',{key:'k',rows:rows.map((r,i)=>[i,r])})
 const prep=call('prepare',{cores:[s],text:'紫杉试验码 793416',recent:[],options:{now},refs:[]})
 const explicit=call('explicit',{cores:[s],query:{query:'紫杉试验码'},options:{now}})
 assert.deepEqual(prep.keyword.hits.map(h=>h.id),['real'])
 assert.deepEqual(explicit.hits.map(h=>h.id),['real'])
 assert.deepEqual(messageVectorItems({person:'a',conversations:[{id:'c',messages:rows}],model:'x'}).map(h=>h.refId),['real'])
 assert.equal(searchMemoryChat(createHistoryIndex(),[{id:'c',messages:rows}],[s],{conversationId:'c',messageId:'real'},{excludeIds:new Set(['real'])}).ok,false)
})
test('权威同步同一次 getAll 返回实际保留的向量行',async()=>{
 let reads=0
 const store={getAll:async()=>{reads++;return [{key:'hot',kind:'message',person:'a',refId:'h',model:'m'},{key:'gone',kind:'message',person:'a',refId:'g',model:'m'}]},deleteKeys:async keys=>assert.deepEqual(keys,['gone'])}
 const result=await syncVectorIndex({person:'a',desired:[{key:'hot',kind:'message',person:'a',refId:'h',model:'m',text:'hot'}],kinds:['message'],store,authoritative:true,includeRows:true})
 assert.equal(reads,1);assert.deepEqual(result.rows.map(x=>x.key),['hot'])
})
test('语义候选先过滤时间和未发送 ID，再取前八，昨天的候选不会被今天挤掉',async()=>{
 const {runHistoryPreRetrieval}=await import('../src/vectorRecall.mjs')
 const now=Date.parse('2026-12-31T13:30:00Z'),today='2026-12-31T09:00:00Z',yesterday='2026-12-30T09:00:00Z'
 const rows=[...Array.from({length:10},(_,i)=>({id:'today'+i,role:'user',content:'新资料'+i,at:today})),{id:'y',role:'user',content:'蓝鲸样本已收录',at:yesterday}]
 const index=createHistoryIndex();index.sync([{id:'c',messages:rows}])
 const vectorRows=rows.map(row=>({key:row.id,kind:'message',model:'m',refId:row.id,sessionId:'c',at:row.at,role:row.role,vector:row.id==='y'?[0.8,0.6]:[1,0]}))
 const result=await runHistoryPreRetrieval({index,text:'昨天记得那个吗？',now,timeZone:'Asia/Shanghai',queryVector:[1,0],messageRows:vectorRows,model:'m'})
 assert.ok(result.hits.some(x=>x.id==='y'&&x.lanes.includes('semantic')))
 assert.ok(result.hits.every(x=>x.id==='y'))
})
