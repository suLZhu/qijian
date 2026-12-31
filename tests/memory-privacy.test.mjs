import test from 'node:test'
import assert from 'node:assert/strict'
import {DatabaseSync} from 'node:sqlite'
import {indexedDB} from 'fake-indexeddb'
import {allowsPrivateRecall,createMemoryRecallContext,hasPrivateMemorySource,isPrivateMemory,memoryPrivacyLevel} from '../src/memoryPrivacy.mjs'
import {blankMemoryState,appendRecord,searchRecords,surfaceRecords,migrateLegacyToCore} from '../src/memoryCore.mjs'
import {initMemoryIndex,rebuildMemoryIndex,searchMemoryIndex} from '../src/memoryIndex.mjs'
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

test('core L3：群聊/未邀请不浮现不检索，迁移不降级',()=>{
  let state=blankMemoryState()
  state=appendRecord(state,{text:marker+' 普通约定',level:'L1'}).state
  state=appendRecord(state,{text:marker+' 私密约定',level:'L3'}).state
  const later=Date.now()+3*3600000
  assert.deepEqual(surfaceRecords(state,{query:marker,allowL3:false,at:later}).surfaced.map(h=>h.text),[marker+' 普通约定'])
  assert.equal(searchRecords(state,{query:marker,allowL3:false}).length,1)
  assert.equal(searchRecords(state,{query:marker,allowL3:true}).length,2)
  const migrated=migrateLegacyToCore({entries:[{...hidden},{...ordinary}]})
  assert.equal(migrated.state.records.find(r=>r.legacyId===hidden.id).level,'L3')
  assert.equal(memoryPrivacyLevel({privacy_level:'L2_personal'}),'L2_personal')
  assert.equal(isPrivateMemory(hidden),true)
  assert.equal(isPrivateMemory(ordinary),false)
})

test('来源跨过私密原话即受限，跨模式备份折叠不丢等级',()=>{
  const chats=[{id:C,messages:[{id:'before'},{id:'secret',privacyLevel:L3},{id:'after'}]}]
  assert(hasPrivateMemorySource({source:{sessionId:C,startMessageId:'before',endMessageId:'after'}},chats))
  assert(hasPrivateMemorySource({sourceConversationId:C},chats))
  assert(!hasPrivateMemorySource({sourceConversationId:C,sourceMessageIds:['after']},chats))
  const local={[LEGACY_MEMORY_KEY]:JSON.stringify([{...hidden}])}
  const result=prepareBackupStorage({data:{storageMode:'server',server:{memory:{[A]:[{...ordinary}]}}}},'memory',local,true)
  const rows=JSON.parse(result.local[LEGACY_MEMORY_KEY])
  assert.equal(rows.find(r=>r.id===hidden.id).privacyLevel,L3)
  assert.equal(result.server.memory,undefined)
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

test('本地旧记忆路由已退役，原话检索跳过标记行',async()=>{
  const data=new Map()
  globalThis.localStorage={getItem:k=>data.get(k)??null,setItem:(k,v)=>data.set(k,v)}
  globalThis.indexedDB=indexedDB
  const req=async(path,method,input)=>{
    const response=await localHandle(path,{method,headers:{'Content-Type':'application/json'},body:input&&JSON.stringify(input)})
    return [response.status,await response.json()]
  }
  const [status]=await req('/api/memory/records','POST',{...hidden})
  assert.equal(status,404)
  data.set('ai-home.conversations',JSON.stringify({[A]:[{id:C,title:'不外带标题',messages:[
    {role:'user',content:'案例原话公有'},
    {role:'user',content:'案例原话隐藏',privacyLevel:L3},
  ]}]}))
  const [,search]=await req('/api/memory/search?person='+A+'&q='+encodeURIComponent('案例原话'),'GET')
  assert.deepEqual(search.results.map(x=>x.content),['案例原话公有'])
  assert.equal(search.results[0].title,'历史会话')
})
