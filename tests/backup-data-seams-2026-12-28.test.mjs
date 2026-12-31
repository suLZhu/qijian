import test from 'node:test'
import assert from 'node:assert/strict'
import 'fake-indexeddb/auto'
import {buildBackupPayload} from '../src/backupService.mjs'
import {localHandle, listLocalAttachmentDescriptors} from '../src/localBackend.mjs'
import {acquireRestoreWriteGate, markRestoreCommittedAwaitingReload, clearRestoreCommittedForTests} from '../src/restoreWriteGate.mjs'
import {saveLargeChats,saveGroupChat} from '../src/largeChatStore.mjs'
import {localKeysForRestore} from '../src/backups.mjs'
import {splitFullPayload,mergeCategoryPayloads,categoryHash,buildBundle,parseBundle,categoryOfLocalKey} from '../src/backupPlan.mjs'
import {assetIdsOfMessages,collectReferencedAssetIds} from '../src/attachmentRefs.mjs'
import {scopeAssistantBackup,mergeAssistantChatRestore} from '../src/backupAssistant.mjs'

class Storage {
  constructor(seed={}){this.map=new Map(Object.entries(seed))}
  get length(){return this.map.size}
  key(i){return [...this.map.keys()][i]??null}
  getItem(k){return this.map.get(k)??null}
  setItem(k,v){this.map.set(k,String(v))}
  removeItem(k){this.map.delete(k)}
}
const storage=globalThis.localStorage=new Storage()
const A='assistant-a1xx',B='assistant-b1xx'
const fakeKey='sk-FAKE-ONLY-28-LEGACY-KEY',vectorKey='sk-FAKE-ONLY-28-VECTOR-KEY'
const json=JSON.stringify
const url=id=>'/api/attachments/'+id
const upload=async()=>{const result=await localHandle('/api/attachments',{method:'POST',body:json({mime:'image/png',name:'test.png',data:'AQIDBA=='})});assert.equal(result.status,201);return (await result.json()).id}
const group=(rows)=>({id:'circle:test',memberIds:[A,B],legacyGroupKey:json([A,B]),messages:rows})
test('实际瘦包剥除旧版 per-assistant Key map 和独立向量 Key，待办/技能/通话/语音开关/deny 保留',async()=>{
  const prefs=[
    {person:A,tool:'tool-a',mode:'deny'},
    {person:B,tool:'tool-b',mode:'auto'},
  ]
  const seed=new Storage({
    'ai-home.apiKey':json({[A]:fakeKey}),
    ['ai-home.vectorRecall.'+A]:json({apiKey:vectorKey}),
    'ai-home.conversations':json({[A]:[{id:'c1',messages:[{id:'m1',role:'user',content:fakeKey+' '+vectorKey}]}]}),
    'ai-home.companionCircle.todos.v1':json([{id:'todo1',text:'散步'}]),
    ['ai-home.skills.'+A]:json([{id:'s1',name:'甲',instructions:fakeKey}]),
    ['ai-home.skills.'+B]:json([{id:'s2',name:'乙',instructions:'not-A'}]),
    ['ai-home.phoneCalls.v1.'+A]:json([{id:'call-a'}]),
    ['ai-home.chat.voiceReplies.'+A]:'false',
    'ai-home.local.policies':json(prefs),
  })
  const options={storage:seed,localMode:true,collectAlbum:async()=>({rows:[],assets:[]}),collectMemorySnapshot:async()=>({emotions:[],dreams:{}})}
  for(const kind of ['full','chat']){
    const payload=await buildBackupPayload(kind,[A,B],options)
    const text=json(payload)
    assert.ok(!text.includes(fakeKey)&&!text.includes(vectorKey))
    const out=localKeysForRestore(payload,'chat')
    for(const key of ['ai-home.companionCircle.todos.v1','ai-home.skills.'+A,'ai-home.phoneCalls.v1.'+A,'ai-home.chat.voiceReplies.'+A,'ai-home.local.policies'])
      assert.equal(typeof out[key],'string',key)
    assert.equal(categoryOfLocalKey('ai-home.skills.'+A,true),'chat')
    const scoped=scopeAssistantBackup(payload,'chat',A)
    assert.ok(scoped.data.local['ai-home.skills.'+A])
    assert.ok(!scoped.data.local['ai-home.skills.'+B])
    assert.deepEqual(JSON.parse(scoped.data.local['ai-home.local.policies']),[prefs[0]])
    const restored=mergeAssistantChatRestore(seed,scoped.data.local,A)
    assert.deepEqual(new Set(JSON.parse(restored['ai-home.local.policies']).map(p=>p.person)),new Set([A,B]))
  }
})

test('真实附件接口：活跃恢复/提交待刷新禁止新增删除；只删明确无引用的物理字节',async()=>{
  const id=await upload(),orphan=await upload()
  const release=acquireRestoreWriteGate()
  try {
    const post=await localHandle('/api/attachments',{method:'POST',body:json({mime:'image/png',data:'AQID'})})
    assert.ok(!post.ok);assert.ok(!((await localHandle(url(id),{method:'DELETE'})).ok))
  } finally {release()}
  markRestoreCommittedAwaitingReload()
  try{assert.ok(!(await localHandle(url(id),{method:'DELETE'})).ok)}
  finally{clearRestoreCommittedForTests()}
  assert.equal((await listLocalAttachmentDescriptors()).length,2)
  await saveLargeChats({[A]:[{id:'c',messages:[{id:'p',role:'user',attachments:[{type:'image/png',preview:url(id)}]}]}]},{[A]:'c'})
  await saveGroupChat(group([{id:'g',text:'图',imageId:id}]))
  const before=await buildBackupPayload('full',[A,B],{localMode:true})
  assert.deepEqual(before.data.indexed.attachments.map(x=>x.id),[id])
  // Removing private source still leaves the old group imageId reference.
  await saveLargeChats({[A]:[]},{})
  let deleted=await (await localHandle(url(id),{method:'DELETE'})).json()
  assert.equal(deleted.deleted,0);assert.equal(deleted.retained,true)
  await saveGroupChat(group([]))
  deleted=await (await localHandle(url(id),{method:'DELETE'})).json()
  assert.equal(deleted.deleted,1)
  assert.equal((await localHandle(url(id))).status,404)
  assert.equal((await localHandle(url(orphan))).status,200,'不主动删历史孤儿')
})

test('引用扫描保留版本中的旧 URL 与群聊 legacy 字段；widget 非物理附件',()=>{
  const id='12345678-1234-1234-1234-123456789abc',other='12345678-1234-1234-1234-123456789def'
  const row={id:'m',versions:[{attachments:[{preview:url(id),type:'image/png'}]}]}
  assert.deepEqual([...assetIdsOfMessages([row])],[id])
  const refs=collectReferencedAssetIds({messages:{a:[row]},groupMessages:[{id:'m',stickerId:other}],excludeMessageIds:['m']})
  assert.deepEqual([...refs],[other])
})

test('瘦束索引按真实分类引用切分，共享物理文件只计一次，只有聊天图变化不触发记忆增量',async()=>{
  const photo='a'.repeat(64),memory='b'.repeat(64),newPhoto='c'.repeat(64)
  const idx=hash=>({hash,name:hash+'.png',size:3})
  const data={app:'qijian',kind:'full',version:1,data:{
    slim:1,local:{'ai-home.conversations':'{}','ai-home.memoryCore.assistant-a1xx':'{"records":[]}'},
    indexed:{attachments:[{id:'x',pool:photo}]},
    albums:{assets:[{id:'y',pool:memory}]},
    mediaIndex:[idx(photo),idx(memory)]
  }}
  const split=splitFullPayload(data)
  assert.deepEqual(split.chat.data.mediaIndex,[idx(photo)])
  assert.deepEqual(split.memory.data.mediaIndex,[idx(memory)])
  const merged=mergeCategoryPayloads([split.chat,split.memory])
  assert.deepEqual(merged.data.mediaIndex,[idx(photo),idx(memory)])
  assert.equal(parseBundle(await buildBundle({mode:'weekly',categories:split,slim:true})).mediaCount,2)
  data.data.indexed.attachments.push({id:'z',pool:newPhoto});data.data.mediaIndex.push(idx(newPhoto))
  const later=splitFullPayload(data)
  assert.equal(await categoryHash(split.memory),await categoryHash(later.memory))
  assert.notEqual(await categoryHash(split.chat),await categoryHash(later.chat))
})
