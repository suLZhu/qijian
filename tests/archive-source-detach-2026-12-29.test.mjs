import test from 'node:test'
import assert from 'node:assert/strict'
import {appendRecord,blankMemoryState,mergeCoreStates,detachCoreConversationSource} from '../src/memoryCore.mjs'
import {readCoreState,saveCoreState} from '../src/memoryCoreStore.mjs'
import {detachConversationSource} from '../src/destroyPropagation.mjs'
const mkStore=()=>{const data=new Map();return {get length(){return data.size},key:i=>[...data.keys()][i]??null,getItem:k=>data.get(k)??null,setItem:(k,v)=>data.set(k,String(v)),removeItem:k=>data.delete(k)}}
const add=(id,sessionId,at=1000)=>appendRecord(blankMemoryState(),{id,text:'独立记忆'+id,anchor:{sessionId,messageId:'source-'+id,quote:'应拆开的聊天原文'+id},at}).state
test('真删窗口拆原话而非独立记忆，旧备份不会落回已拆开的引语',()=>{
 const old=add('record','deleted')
 const {state,changed}=detachCoreConversationSource(old,'deleted',{at:2000})
 assert.equal(changed,1);assert.equal(state.records[0].anchor,null)
 assert.equal(state.records[0].text,old.records[0].text)
 for(const [a,b] of [[old,state],[state,old]])assert.equal(mergeCoreStates(a,b).records[0].anchor,null)
 const reanchor=appendRecord(state,{id:'record',text:'独立记忆record',anchor:{sessionId:'new',messageId:'fresh'},at:3000}).state
 assert.equal(mergeCoreStates(old,reanchor).records[0].anchor.conversationId,'new')
})
test('实际core写入和向量清理，仅同源记录解绑，另一会话保持',async()=>{
 const storage=mkStore()
 saveCoreState('a',add('a','deleted'),storage)
 saveCoreState('b',add('b','deleted'),storage)
 saveCoreState('c',add('c','other'),storage)
 const deleted=[]
 const vectors={getAll:async p=>[{key:p+'-old',kind:'message',sessionId:'deleted'},{key:p+'-mem',kind:'memory',sessionId:'deleted'},{key:p+'-new',kind:'message',sessionId:'other'}],deleteKeys:async keys=>deleted.push(...keys)}
 const out=await detachConversationSource('a','deleted',{storage,people:['a','c'],vectorStoreImpl:vectors})
 assert.deepEqual(new Set(out.changed),new Set(['a','b']))
 assert.equal(readCoreState('a',storage).records[0].anchor,null)
 assert.equal(readCoreState('b',storage).records[0].anchor,null)
 assert.equal(readCoreState('c',storage).records[0].anchor.conversationId,'other')
 assert.deepEqual(new Set(deleted),new Set(['a-old','b-old','c-old']))
})
