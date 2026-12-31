import assert from 'node:assert/strict'
import test from 'node:test'
import {createPulseRuntime,configurePulse,readPulse,PULSE_STORAGE_PREFIX} from '../src/autonomyPulse.mjs'
import {collectBackupLocal,localKeysForRestore,makeBackupEnvelope} from '../src/backups.mjs'
import {sentinelEvent,readLife,nextWakeAt,LIFE_STORAGE_PREFIX} from '../src/autonomyLife.mjs'
import {createHistoryIndex} from '../src/historyIndex.mjs'
import {readCircleConversation,labelledPrivateConversations} from '../src/circleHistory.mjs'
import {CIRCLE_CHAT_KEY} from '../src/circleHistory.mjs'

const MIN=60_000
const noon=Date.parse('2026-12-05T12:00:00Z'),env={timeZone:'UTC'}
const store=(entries={})=>{
const data=new Map(Object.entries(entries))
return {get length(){return data.size},key:i=>[...data.keys()][i]??null,
getItem:k=>data.get(k)??null,setItem:(k,v)=>data.set(k,String(v)),removeItem:k=>data.delete(k)}
}
function ready(storage){
configurePulse('A',{enabled:true,allowMessages:true},storage)
const p=readPulse('A',storage)
storage.setItem(PULSE_STORAGE_PREFIX+'A',JSON.stringify({...p,nextAt:noon,scoredAt:noon,
drives:{missing:100,sharing:100,curiosity:100,moodSwing:0}}))
}

test('P0-1 hidden 到期任务 background 放行，普通脉冲仍拦',async()=>{
const prev=globalThis.document
globalThis.document={hidden:true,addEventListener(){},removeEventListener(){}}
try{
let decided=0,applied=0
const storage=store();ready(storage)
const r=createPulseRuntime({storage,now:()=>noon,random:()=>0,
decide:()=>{decided++;return {actions:[{type:'message',text:'后台到点了'}]}},
apply:()=>{applied++;return true}})
assert.equal(await r.tick('A',env),false,'普通脉冲 hidden 不跑')
assert.equal(decided,0)
assert.equal(await r.tick('A',env,{force:true,background:true}),true,'到期任务 hidden 照跑')
assert.equal(decided,1);assert.equal(applied,1)
r.stop()
}finally{globalThis.document=prev}
})

test('P0-3 整体备份收自主生活等 qijian 白名单键，凭证与未知键不收',()=>{
const life='qijian.autonomyLife.v1.assistant-yanweixi'
const source=store({
[life]:'{"routines":[]}',
'qijian.notification.preferences.v1':'{}',
'qijian.phone-desktop.order.v1':'[]',
'qijian.pig-claw.caught.v1':'[]',
'qijian.quick-actions.position':'{}',
'qijian.gmail.mcp.v1':'secret','qijian.notion.mcp.v1':'secret','qijian.oauth-attempt.v1':'secret',
'qijian.phone-desktop.audience.v1:["a","b"]':'grant','qijian.phone-desktop.audience.v1:x':'bad','qijian.random':'never',
'qijian.autonomyLife.v1.%':'{}','qijian.autonomyLife.v1.':'{}',
'ai-home.companionCircle.chat.v1.["a","b"]':'[{"id":"m1","text":"fixture"}]',
})
const full=collectBackupLocal(source,'full')
// 2026-12-30 设置小件进瘦包：通知开关随包（关掉的不因换机变松），
// 凭证/授权/未知键仍不收。
for(const k of [life,'qijian.phone-desktop.order.v1','qijian.notification.preferences.v1',
'qijian.pig-claw.caught.v1','ai-home.companionCircle.chat.v1.["a","b"]'])
assert.ok(k in full,k+' 应进整体备份')
for(const k of ['qijian.quick-actions.position','qijian.gmail.mcp.v1','qijian.notion.mcp.v1','qijian.oauth-attempt.v1',
'qijian.phone-desktop.audience.v1:x','qijian.random','qijian.autonomyLife.v1.%','qijian.autonomyLife.v1.'])
assert.ok(!(k in full),k+' 不得进备份')
assert.deepEqual(localKeysForRestore(makeBackupEnvelope('full',full),'full'),full)
// 聊天记录分类含群聊
const chat=collectBackupLocal(source,'chat')
assert.deepEqual(Object.keys(chat).sort(),['ai-home.companionCircle.chat.v1.["a","b"]','qijian.notification.preferences.v1'].sort())
})

test('P0-4 哨兵 check-due 推进退避，非查岗残留时间戳清零',()=>{
const storage=store()
storage.setItem(LIFE_STORAGE_PREFIX+'A',JSON.stringify({...readLife('A',storage),checkpoint:{goal:'查岗',state:'',stopCondition:'',wakeAt:noon+MIN,reason:'查岗',setAt:noon,pausedMs:0,failures:0}}))
// watching 到期推进 +5 分钟（模型失败前已推进，不再 15 秒循环）
const life=readLife('A',storage)
storage.setItem('qijian.autonomyLife.v1.A',JSON.stringify({...life,
sentinel:{...life.sentinel,state:'watching',nextCheckAt:noon-1000}}))
sentinelEvent('A',{type:'check-due'},noon,storage)
assert.equal(readLife('A',storage).sentinel.nextCheckAt,noon+5*MIN)
// daily 残留过去时间戳清零，nextWakeAt 不再返回过去
const life2=readLife('A',storage)
storage.setItem('qijian.autonomyLife.v1.A',JSON.stringify({...life2,checkpoint:null,routines:[],
sentinel:{...life2.sentinel,state:'daily',nextCheckAt:noon-1000}}))
sentinelEvent('A',{type:'check-due'},noon,storage)
assert.equal(readLife('A',storage).sentinel.nextCheckAt,0)
assert.equal(nextWakeAt('A',storage),0)
})

test('P0-5 历史索引未变短路、改文仍更新、删除仍移除',()=>{
const idx=createHistoryIndex()
const conv={id:'c1',title:'t',messages:[
{id:'m1',role:'user',at:'2026-12-01T00:00:00Z',content:'周六去江边喝热可可'},
{id:'m2',role:'assistant',at:'2026-12-01T00:01:00Z',content:'好，我请你'},
]}
assert.equal(idx.sync([conv]).added,2)
assert.equal(idx.sync([conv]).added,0,'未变不重建')
const edited={...conv,messages:[{...conv.messages[0],content:'周日去山顶看日出'},conv.messages[1]]}
assert.equal(idx.sync([edited]).added,1,'改文重建一条')
assert.ok(idx.search('山顶日出').length)
assert.equal(idx.sync([{...edited,messages:[edited.messages[1]]}]).removed,1)
})

test('P0-5/6 群聊合成会话与标记副本缓存复用、原文变即重建',()=>{
const assistants=[{id:'a',name:'晏未晞'},{id:'b',name:'言朔'}]
const key=CIRCLE_CHAT_KEY+'.'+JSON.stringify(['a','b'])
const storage=store({[key]:JSON.stringify([{id:'m1',at:'',authorId:null,authorName:'顾惟',text:'群里约好'}])})
const first=readCircleConversation(assistants,storage)
assert.equal(readCircleConversation(assistants,storage),first,'原文未变复用同一对象')
storage.setItem(key,JSON.stringify([{id:'m2',at:'',authorId:'a',authorName:'晏未晞',text:'新消息'}]))
const second=readCircleConversation(assistants,storage)
assert.notEqual(second,first);assert.match(second.messages[0].content,/新消息/)
const conv={id:'c1',title:'私聊',messages:[{id:'m1',role:'user',content:'秘密约定'}]}
const labelled=labelledPrivateConversations([conv],assistants[0])
assert.equal(labelledPrivateConversations([conv],assistants[0])[0],labelled[0],'会话未变复用标记副本')
assert.match(labelled[0].messages[0].content,/秘密约定/)
})

import {lifeStateForRestore} from '../src/autonomyLife.mjs'
import {scopeAssistantBackup} from '../src/backupAssistant.mjs'

test('P0-3 life 恢复净化：过期闹钟清、查岗回日常、日常不补跑',()=>{
  const now=new Date(2026,11,15,14,0,0).getTime()
  const life=lifeStateForRestore(JSON.stringify({
    checkpoint:{goal:'旧闹钟',wakeAt:now-1000,reason:'过期'},
    sentinel:{state:'watching',nextCheckAt:now-1000,checks:2},
    routines:[{id:'r1',name:'逛论坛',instruction:'去论坛',time:'10:00',days:[],lastFiredDay:'2026-12-14',retryAt:now+1000}],
    drives:{care:50,jealousy:10,control:20},
  }),now)
  assert.equal(life.checkpoint,null)
  assert.equal(life.sentinel.state,'daily');assert.equal(life.sentinel.nextCheckAt,0)
  assert.equal(life.routines[0].retryAt,0);assert.equal(life.routines[0].lastFiredDay,'2026-12-15')
  assert.equal(life.routines[0].instruction,'去论坛','配置保留')
  assert.equal(life.drives.care,50)
  const future=lifeStateForRestore(JSON.stringify({checkpoint:{goal:'明天',wakeAt:now+86400000}}),now)
  assert.ok(future.checkpoint,'未来闹钟保留')
  assert.throws(()=>lifeStateForRestore('[]',now),/格式无效/)
  assert.throws(()=>lifeStateForRestore('{bad',now),/格式无效/)
})

test('P0-6 聊天分类按助手带群聊与图片附件，不串号',()=>{
  const A='assistant-yanweixi',B='assistant-yanshuo',C='assistant-other1'
  const circleKey='ai-home.companionCircle.chat.v1.'+JSON.stringify([A,B].sort())
  const otherKey='ai-home.companionCircle.chat.v1.'+JSON.stringify([B,C].sort())
  const img='123e4567-e89b-12d3-a456-426614174000'
  const payload={app:'qijian',kind:'full',version:1,exportedAt:'2026-12-15T00:00:00Z',data:{local:{
    'ai-home.conversations':JSON.stringify({[A]:[{id:'c1',messages:[]}]}),
    'ai-home.messages':JSON.stringify({[A]:[]}),
    'ai-home.activeConversationIds':JSON.stringify({[A]:'c1'}),
    [circleKey]:JSON.stringify([{id:'m1',at:'',authorId:null,authorName:'顾惟',text:'群里',imageId:img}]),
    [otherKey]:JSON.stringify([{id:'m2',at:'',authorId:null,authorName:'顾惟',text:'别的群'}]),
  },server:{},indexed:{attachments:[{id:img},{id:'123e4567-e89b-12d3-a456-426614174001'}]}}}
  const scoped=scopeAssistantBackup(payload,'chat',A,{exporting:true})
  assert.ok(circleKey in scoped.data.local,'含 A 的群带上')
  assert.ok(!(otherKey in scoped.data.local),'不含 A 的群不带')
  assert.deepEqual(scoped.data.indexed.attachments.map(r=>r.id),[img],'群聊图片附件随行')
})
