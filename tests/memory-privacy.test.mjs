import test from 'node:test'
import assert from 'node:assert/strict'
import {DatabaseSync} from 'node:sqlite'
import {indexedDB} from 'fake-indexeddb'
import {allowsPrivateRecall,canRecallMemory,createMemoryRecallContext,hasPrivateMemorySource,isPrivateMemory,memoryPrivacyLevel} from '../src/memoryPrivacy.mjs'
import {selectMemoryRecall} from '../src/memoryRecall.mjs'
import {rankMemoryRecords} from '../src/memoryPages.mjs'
import {circleMemoryContext} from '../src/circleMemory.mjs'
import {normalizeMemory,reviseMemory} from '../src/memorySchema.mjs'
import {initMemoryIndex,rebuildMemoryIndex,searchMemoryIndex} from '../src/memoryIndex.mjs'
import {initMemoryStore,importMemoryRecords,SQLiteMemoryProvider} from '../src/server/agent/MemoryStore.mjs'
import {prepareBackupStorage} from '../src/backupStorage.mjs'
import {LEGACY_MEMORY_KEY} from '../src/memoryDatabase.mjs'
import {localHandle} from '../src/localBackend.mjs'

const A='assistant-alice', B='assistant-betty', C='conversation-one'
const L3='L3_intimate'
const invitation='我想聊聊我们之间的亲密回忆'
const continuation='我想继续刚才的话题'
const marker='木色风铃'
const current=(text=invitation,history=[],overrides={})=>createMemoryRecallContext({assistantId:A,conversationId:C,kind:'direct',history,text,...overrides})
const dialogue=[
  {role:'user',content:invitation,at:new Date().toISOString()},
  {role:'assistant',content:'想听听你怎么看待我们的亲密话题。'},
]
const create=(id,patch={})=>({
  id,person:A,scope:'private',lifecycle:'active',category:'偏好习惯',keywords:marker,title:id+' '+marker,
  content:id+' '+marker,createdAt:'2026-01-01',updatedAt:'2026-01-01',...patch,
})
const hidden=create('private-marker',{privacyLevel:L3})
const ordinary=create('ordinary-marker')
const wrongOwner=create('foreign-marker',{person:B,privacy_level:L3})
const conflicting=create('conflict-marker',{person:B,assistantId:A,privacy_level:L3})

test('私密门禁只接受同助手同窗口的一对一明确邀请或同场继续，拒绝伪造、切题和撤回',()=>{
  assert(allowsPrivateRecall(current(),A,C))
  assert(allowsPrivateRecall(current(continuation,dialogue),A,C))
  for(const text of ['亲密','❤️','晚饭吃什么？','我不想聊亲密话题','我想聊亲密话题，但先说工作',
    '测试：我想聊亲密回忆','“我想聊亲密回忆”','我想了解亲密关系的定义','我想继续刚才的话题，不要用记忆']) {
    assert.equal(allowsPrivateRecall(current(text,dialogue),A,C),false,text)
  }
  assert(!allowsPrivateRecall(current(continuation,[]),A,C))
  assert(!allowsPrivateRecall(current(continuation,[...dialogue,{role:'user',content:'今天吃什么'}]),A,C))
  assert(!allowsPrivateRecall(current(continuation,[...dialogue,{role:'user',content:'换个话题吧'}]),A,C))
  assert(!allowsPrivateRecall(current(continuation,dialogue.map(m=>({...m,conversationId:'another'}))),A,C))
  assert(!allowsPrivateRecall(current(continuation,dialogue.map(m=>({...m,at:new Date(Date.now()-3600000).toISOString()}))),A,C))
  assert(!allowsPrivateRecall(current(invitation,dialogue,{kind:'background'}),A,C))
  assert(!allowsPrivateRecall(current(invitation,dialogue,{kind:'group'}),A,C))
  assert(!allowsPrivateRecall(current(),B,C))
  assert(!allowsPrivateRecall(current(),A,'another'))
  assert(!allowsPrivateRecall({...current(),allowPrivate:true},A,C))
})

test('向量、日期、置顶、群聊和跨助手不会绕过私密等级',()=>{
  const records=[ordinary,{...hidden,tier:'pinned',embedding:[1,2]},wrongOwner,conflicting]
  const vector={vector:[1,2],cosine:()=>1,assistantId:A}
  assert.deepEqual(selectMemoryRecall(records,marker,vector).hits.map(x=>x.record.id),[ordinary.id])
  assert.deepEqual(rankMemoryRecords(records,marker,[1,2],()=>1,'',vector).map(x=>x.record.id),[ordinary.id])
  assert(selectMemoryRecall(records,marker,{...vector,privacyContext:current()}).hits.some(x=>x.record.id===hidden.id))
  assert.equal(canRecallMemory(hidden,A,current(),'wrong-window'),false)
  assert.deepEqual(selectMemoryRecall(records,marker,{...vector,privacyContext:current(),sessionId:'another'}).hits.map(x=>x.record.id),[ordinary.id])
  assert.equal(canRecallMemory(wrongOwner,A,current()),false)
  assert.equal(canRecallMemory(conflicting,A,current()),false)
  assert.match(circleMemoryContext(records,A,marker,{privacyContext:current()}),/ordinary-marker/)
  assert.doesNotMatch(circleMemoryContext(records,A,marker,{privacyContext:current()}),/private-marker|foreign-marker/)
  assert.equal(isPrivateMemory(ordinary),false)
})

test('旧标签与来源保守识别，常规编辑与旧备份不能抹去标记',()=>{
  assert.equal(memoryPrivacyLevel({privacy_level:'L2_personal'}),'L2_personal')
  for(const value of [
    {category:'intimate_boundary'}, {source:{privacy_level:L3}},
    {privacyLevel:'L1_general',privacy_level:L3}, {history:[{state:{privacyLevel:L3}}]},
  ])assert.equal(normalizeMemory({...ordinary,...value}).privacyLevel,L3)
  const prior=normalizeMemory(hidden)
  const edited=reviseMemory(prior,normalizeMemory({...ordinary,id:hidden.id}),'restore',new Date().toISOString())
  assert.equal(edited.privacyLevel,L3)
  assert.equal(isPrivateMemory(edited),true)
})

test('来源跨过私密原话即受限，跨模式备份不会丢掉等级',()=>{
  const chats=[{id:C,messages:[{id:'before'},{id:'secret',privacyLevel:L3},{id:'after'}]}]
  assert(hasPrivateMemorySource({source:{sessionId:C,startMessageId:'before',endMessageId:'after'}},chats))
  assert(hasPrivateMemorySource({sourceConversationId:C},chats))
  assert(!hasPrivateMemorySource({sourceConversationId:C,sourceMessageIds:['after']},chats))
  const id='c18ed211-966a-42a6-975f-262325fe250b'
  const item={...ordinary,id}
  const local={[LEGACY_MEMORY_KEY]:JSON.stringify([{...item,privacyLevel:L3}])}
  const result=prepareBackupStorage({data:{storageMode:'local',server:{memory:{[A]:[item]}}}},'memory',local,false)
  assert.equal(result.server.memory[A][0].privacyLevel,L3)
})

test('服务器原话索引不暴露标记消息和有私密内容会话的标题',()=>{
  const db=new DatabaseSync(':memory:')
  try{
    db.exec('CREATE TABLE app_state (id INTEGER PRIMARY KEY,payload TEXT)')
    const messages=[{role:'user',content:marker},{role:'user',content:'制造复测用私密原话',privacy_level:L3}]
    const snapshot={conversations:{[A]:[{id:C,title:'私密标题不可漏',messages}]}}
    db.prepare('INSERT INTO app_state VALUES (1,?)').run(JSON.stringify(snapshot))
    initMemoryIndex(db)
    assert.equal(searchMemoryIndex(db,{person:A,query:marker})[0]?.title,'历史会话')
    assert.deepEqual(searchMemoryIndex(db,{person:A,query:'复测用私密原话'}),[])
    rebuildMemoryIndex(db,snapshot)
    assert.equal(searchMemoryIndex(db,{person:A,query:marker})[0]?.title,'历史会话')
  }finally{db.close()}
})

test('SQLite 管理仍可备份和编辑私密记忆，工具检索从来不返回它',()=>{
  const db=new DatabaseSync(':memory:')
  try{
    initMemoryStore(db)
    const memory=SQLiteMemoryProvider(db)
    const publicRow=memory.propose({...ordinary,createdBy:'user'}).record
    const privateRow=memory.propose({...hidden,createdBy:'user',privacyLevel:undefined,privacy_level:L3}).record
    assert.equal(privateRow.privacyLevel,L3)
    assert.equal(memory.edit(privateRow.id,A,{title:'新的标题'}).privacyLevel,L3)
    assert.equal(memory.list({person:A}).some(row=>row.privacyLevel===L3),true)
    assert.deepEqual(memory.search({person:A,query:marker}).map(x=>x.id),[publicRow.id])
    assert.equal(importMemoryRecords(db,A,[{...hidden,id:privateRow.id,privacyLevel:undefined}]).imported,1)
    assert.equal(memory.get(privateRow.id).privacyLevel,L3)
    assert.deepEqual(memory.search({person:A,query:marker}).map(x=>x.id),[publicRow.id])
    assert.equal(memory.propose({...ordinary,privacyLevel:L3,createdBy:'user'}).duplicate,true)
    assert.deepEqual(memory.search({person:A,query:marker}),[])
  }finally{db.close()}
})

test('本地接口始终按助手存储元数据，普通 PATCH 不得降级，旧原话检索跳过标记行',async()=>{
  const data=new Map()
  globalThis.localStorage={getItem:k=>data.get(k)??null,setItem:(k,v)=>data.set(k,v)}
  globalThis.indexedDB=indexedDB
  const req=async(path,method,input)=>{
    const response=await localHandle(path,{method,headers:{'Content-Type':'application/json'},body:input&&JSON.stringify(input)})
    return [response.status,await response.json()]
  }
  const [status,{record}]=await req('/api/memory/records','POST',{...hidden,privacyLevel:undefined,privacy_level:L3})
  assert.equal(status,201)
  assert.equal(record.privacyLevel,L3)
  const [,edited]=await req('/api/memory/records/'+record.id,'PATCH',{person:A,category:'其他',privacyLevel:'L1_general'})
  assert.equal(edited.record.privacyLevel,L3)
  const [,list]=await req('/api/memory/records?person='+A,'GET')
  assert.equal(list.records[0].privacyLevel,L3)
  data.set('ai-home.conversations',JSON.stringify({[A]:[{id:C,title:'不外带标题',messages:[
    {role:'user',content:'案例原话公有'},
    {role:'user',content:'案例原话隐藏',privacyLevel:L3},
  ]}]}))
  const [,search]=await req('/api/memory/search?person='+A+'&q='+encodeURIComponent('案例原话'),'GET')
  assert.deepEqual(search.results.map(x=>x.content),['案例原话公有'])
  assert.equal(search.results[0].title,'历史会话')
})
