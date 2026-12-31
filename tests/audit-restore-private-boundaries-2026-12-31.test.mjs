import {test} from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {resolveTurnPrivacy,createMemoryRecallContext,allowsPrivateRecall} from '../src/memoryPrivacy.mjs'
import {makePending,setPending,savePendingSends,loadPendingSends,pendingQueue,reconcilePendingAfterRestore} from '../src/pendingSend.mjs'
import {executeBackupRestore} from '../src/backupRestore.mjs'
import {clearRestoreCommittedForTests} from '../src/restoreWriteGate.mjs'
import {conversationTextWithVoice} from '../src/assistantVoiceDelivery.mjs'

const assistantId='yan',conversationId='c1',now=Date.now(),sessionStartedAt=now-1000
const yes='我想和你聊聊亲密话题，也想回忆栖间。'
const no='不要聊亲密了，先说工作。'
const opts={assistantId,conversationId,foregroundDirect:true,userAuthored:true,sessionStartedAt,now}
const item=(text,extra={})=>makePending(text,[],{assistantId,conversationId,now:now-100,...extra})
const direct=item(yes,{intentSource:'direct',privacyIntent:'L3_intimate'})
const deny=(batch,extra={})=>resolveTurnPrivacy({...opts,batch,...extra})
const row=(item,extra={})=>({id:item.bubbleId,role:'user',content:item.text,at:new Date(now).toISOString(),attachments:[],...extra})

test('当前前台直接邀请可召回；后台/旧队列/失败确认/恢复仅保护不授权',()=>{
  assert.deepEqual(deny([direct]),{protectedTurn:true,allowRecall:true})
  for(const [batch,extra] of [
    [[direct],{foregroundDirect:false}],
    [[{...direct,createdAt:sessionStartedAt-1}],{}],
    [[{...direct,createdAt:now-31*60_000}],{sessionStartedAt:now-32*60_000}],
    [[{...direct,status:'needs_review'}],{}],
    [[{...direct,intentSource:'restore-review'}],{}],
    [[{...direct,intentSource:undefined}],{}],
  ]) assert.deepEqual(deny(batch,extra),{protectedTurn:true,allowRecall:false})
})

test('同批明确拒绝优先（不受合并文本截断影响）；非直接用户来源不自动授予召回',()=>{
  const refusal=item(no,{intentSource:'direct'})
  assert.deepEqual(deny([direct,refusal]),{protectedTurn:true,allowRecall:false})
  assert.deepEqual(deny([direct,item('普通闲聊'.repeat(500),{intentSource:'direct'}),refusal]),{protectedTurn:true,allowRecall:false})
  for(const intentSource of ['quick-reply','mini-chat','voice','restore-review']){
    const indirect=item(yes,{intentSource})
    assert.deepEqual(deny([indirect]),{protectedTurn:true,allowRecall:false})
    assert.deepEqual(deny([direct,indirect]),{protectedTurn:true,allowRecall:false})
  }
  const long= yes+'普通内容'.repeat(500)+no
  assert.equal(allowsPrivateRecall(createMemoryRecallContext({...opts,text:long,kind:'direct'}),assistantId,conversationId),false)
  assert.deepEqual(resolveTurnPrivacy({...opts,userAuthored:false,text:yes}),{protectedTurn:false,allowRecall:false})
})

test('私密标记/引用只用于保护；普通直接消息仍然普通',()=>{
  assert.deepEqual(resolveTurnPrivacy({...opts,text:'你好',protectedIntent:true}),{protectedTurn:true,allowRecall:false})
  assert.deepEqual(deny([item('今天吃饭了吗',{intentSource:'direct'})]),{protectedTurn:false,allowRecall:false})
})

class Storage{
  map=new Map()
  get length(){return this.map.size}
  key(i){return [...this.map.keys()][i]??null}
  getItem(k){return this.map.get(k)??null}
  setItem(k,v){this.map.set(k,String(v))}
  removeItem(k){this.map.delete(k)}
}
const quote=(text)=>({conversationId,messageId:'quoted',text,authorName:'甲'})
test('真恢复执行器：同 ID 被编辑过，恢复以气泡正文/附件/引用为权威，不从旧队列偷带新值',async()=>{
  const storage=new Storage()
  const edited={...direct,text:'备份后编辑的新内容',attachments:[{type:'image/png',name:'new.png',assetId:'new-only'}],quote:quote('新引用')}
  savePendingSends(storage,setPending({},edited))
  const restored=row(edited,{content:'旧备份里显示的原话',attachments:[{type:'image/png',name:'old.png',assetId:'old-only'}],quote:quote('旧引用')})
  await executeBackupRestore({storage,mode:'replace',slim:true,restoreScope:'full',
    local:{'ai-home.conversations':JSON.stringify({[assistantId]:[{id:conversationId,title:'t',messages:[restored]}]})},
    applyIndexed:async()=>async()=>{},syncServer:async()=>{}})
  try{
    const pending=pendingQueue(loadPendingSends(storage),assistantId,conversationId)[0]
    assert.equal(pending.text,restored.content)
    assert.deepEqual(pending.attachments.map(a=>a.assetId),['old-only'])
    assert.deepEqual(pending.quote,restored.quote)
    assert.equal(pending.privacyIntent,undefined)
    assert.equal(pending.intentSource,'restore-review')
    assert.equal(pending.status,'needs_review')
    assert.equal(deny([pending]).allowRecall,false)
  }finally{clearRestoreCommittedForTests()}
})

test('恢复 L3 原气泡仍隔离；没有引用的备份不得复活队列旧引用；语音条使用恢复的附件转写',()=>{
  const voice={...direct,text:'新转写',quote:quote('错误旧引用'),attachments:[{type:'audio/wav',assetId:'new-audio',voiceTranscript:'新转写'}]}
  const bubble=row(voice,{content:'',privacyLevel:'L3_intimate',attachments:[{type:'audio/wav',assetId:'old-audio',voiceTranscript:'原转写'}]})
  const result=reconcilePendingAfterRestore(setPending({},voice),{strict:true,conversations:{[assistantId]:[{id:conversationId,messages:[bubble]}]}})
  const [restored]=pendingQueue(result.store,assistantId,conversationId)
  assert.equal(restored.text,'')
  assert.equal(restored.quote,undefined)
  assert.equal(restored.privacyIntent,'L3_intimate')
  assert.equal(restored.intentSource,'restore-review')
  assert.equal(conversationTextWithVoice({role:'user',content:restored.text,attachments:restored.attachments}),'原转写')
  assert.equal(deny([restored]).allowRecall,false)
})

test('恢复对账拒绝非用户气泡；merge 尚未显示的本机待发保留但不再授权',()=>{
  const store=setPending({},direct)
  const conv={id:conversationId,messages:[row(direct,{role:'assistant'})]}
  assert.equal(reconcilePendingAfterRestore(store,{strict:true,conversations:{[assistantId]:[conv]}}).dropped,1)
  const result=reconcilePendingAfterRestore(store,{conversations:{[assistantId]:[{...conv,messages:[]}]}})
  const [pending]=pendingQueue(result.store,assistantId,conversationId)
  assert.equal(pending.text,yes)
  assert.equal(pending.intentSource,'restore-review')
  assert.equal(pending.status,'needs_review')
  assert.equal(deny([pending]).allowRecall,false)
})

test('实际组装和执行只使用当回合许可，保护态不开放工具',()=>{
  const app=readFileSync(new URL('../src/App.tsx',import.meta.url),'utf8')
  assert.match(app,/privateRecallAllowed\?history:history\.filter/)
  assert.match(app,/excludeL3Anchors:!privateRecallAllowed/)
  assert.doesNotMatch(app,/allowL3:privateTurn/)
  assert.match(app,/privateTurn && privateRecallAllowed && options\.agent/)
  assert.match(app,/privateRecallAllowed&&!currentMemoryScope\(\)/)
  assert.match(app,/privateTurn&&memoryTool&&\(!privateRecallAllowed\|\|!currentMemoryScope\(\)\)/)
})
