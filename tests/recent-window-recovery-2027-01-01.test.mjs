import test from 'node:test'
import assert from 'node:assert/strict'
import {createHistoryIndex,parseRecallTimeRange,historyEvidenceAllowed} from '../src/historyIndex.mjs'
import {runHistoryPreRetrieval} from '../src/vectorRecall.mjs'
import {surfaceRecords,appendRecord,markSurfacedRecords,blankMemoryState} from '../src/memoryCore.mjs'
import {recentWindowBridge} from '../src/oldChatHooks.mjs'
import {assembleRequestMessages} from '../src/contextAssembly.mjs'
import {guardRequestBudget} from '../src/contextBudget.mjs'
const now=Date.parse('2027-01-01T11:00:00+08:00')
const row=(id,role,content,min,extra={})=>({id,role,content,at:new Date(now-min*60000).toISOString(),...extra})
const pair=[row('u','user','我们来做一枚紫色铃兰书签，编号793416。',35),row('a','assistant','我给你准备一枚紫色铃兰书签，放在书柜第二层。',34)]
const conv=(id,messages,extra={})=>({id,title:id,messages,...extra})
const chats=[conv('old',pair),conv('new',[])]
const blank=blankMemoryState()
test('第一轮换窗本地桥：不依赖向量、正式记忆、网络或新的存储',()=>{
 const bridge=recentWindowBridge(chats,blank,{sessionId:'new',now})
 const req=assembleRequestMessages({system:'角色',dynamicTail:[{content:bridge,priority:65}],user:{role:'user',content:'我回来啦'}})
 assert.match(JSON.stringify(guardRequestBudget(req).messages),/紫色铃兰书签/)
 assert.match(bridge,/793416/);assert.match(bridge,/书柜第二层/)
 assert.ok(bridge.length<650)
 assert.equal(recentWindowBridge(chats,blank,{sessionId:'new',now,history:pair}),'')
 assert.equal(recentWindowBridge([conv('new',pair)],blank,{sessionId:'new',now}),'')
 assert.equal(recentWindowBridge(chats,blank,{sessionId:'new',now:now+3*3600000}),'')
})
test('失败的首次发送不算完成；旧窗口失败、待发、私密、撤回、附件不桥接',()=>{
 const failure=row('f','assistant','（回复未完成，可点继续生成或重新生成。）',1)
 assert.equal(historyEvidenceAllowed(failure),false)
 assert.match(recentWindowBridge(chats,blank,{sessionId:'new',now,history:[row('n','user','我回来啦',2),failure]}),/铃兰/)
 for(const extra of [{privacyLevel:'L3_intimate'},{pending:true},{incomplete:true},{nonFactual:true},{attachments:[{type:'image/png'}]}]){
  assert.equal(recentWindowBridge([conv('old',[pair[0],{...pair[1],...extra}])],blank,{sessionId:'new',now}),'')
 }
 assert.equal(recentWindowBridge([conv('old',pair,{privacyLevel:'L3_intimate'})],blank,{sessionId:'new',now}),'')
 assert.equal(recentWindowBridge(chats,blank,{sessionId:'new',now,excludeIds:new Set(['u'])}),'')
 assert.equal(recentWindowBridge([conv('old',[pair[0],failure])],blank,{sessionId:'new',now}),'')
 const anchored=appendRecord(blank,{id:'oldfact',text:'紫色铃兰书签',anchor:{conversationId:'old',messageId:'u'}}).state
 anchored.records[0].state='retracted'
 assert.equal(recentWindowBridge(chats,anchored,{sessionId:'new',now}),'')
 assert.doesNotMatch(recentWindowBridge(chats,blank,{sessionId:'new',now,dedupeIds:new Set(['u'])}),/793416/)
})
test('没有关键词的近期明确回顾，经原历史预检取到真实原话，不取今天无关时段',async()=>{
 const idx=createHistoryIndex();idx.sync([...chats,conv('noise',[row('old-noise','user','无关遥远历史',200)])])
 for(const text of ['刚才聊了什么？','半小时前我们聊了什么？','继续刚才的话题吧','30分钟前说了什么？']){
  const pre=await runHistoryPreRetrieval({index:idx,text,now,timeZone:'Asia/Shanghai'})
  assert.match(pre.context,/紫色铃兰书签/,text)
  assert.doesNotMatch(pre.context,/无关遥远历史/,text)
 }
 assert.equal(parseRecallTimeRange('我刚才在喝水',now,'Asia/Shanghai'),null)
})
test('静默和冷却仍抑制随口浮现；明确追问可取近期与刚浮现过的事实',()=>{
 const {state}=appendRecord(blank,{id:'fact',text:'紫色铃兰书签',at:now-35*60000})
 assert.equal(surfaceRecords(state,{query:'紫色铃兰书签',at:now}).surfaced.length,0)
 const selected=surfaceRecords(state,{query:'还记得紫色铃兰书签吗？',at:now,recordExposure:false})
 assert.equal(selected.surfaced.length,1)
 assert.deepEqual(selected.state.surfaced,{})
 const next=markSurfacedRecords(state,selected.surfaced,now).state
 assert.equal(next.surfaced.fact,now)
 assert.equal(surfaceRecords(next,{query:'紫色铃兰书签',at:now+3*3600000}).surfaced.length,0)
 assert.equal(surfaceRecords(next,{query:'还记得紫色铃兰书签吗？',at:now+60000}).surfaced.length,1)
})
test('失败不提前记账；成功晚落账保留途中新增、编辑和撤回，不覆盖最新状态',()=>{
 const {state}=appendRecord(blank,{id:'fact',text:'紫色铃兰书签',at:now-3*3600000})
 const chosen=surfaceRecords(state,{query:'紫色铃兰书签',at:now,recordExposure:false})
 assert.equal(chosen.surfaced.length,1)
 assert.deepEqual(chosen.state.surfaced,{})
 assert.equal(surfaceRecords(state,{query:'紫色铃兰书签',at:now+1,recordExposure:false}).surfaced.length,1)
 const latest=appendRecord(state,{id:'other',text:'途中新增事实',at:now}).state
 const result=markSurfacedRecords(latest,chosen.surfaced,now+2)
 assert.equal(result.state.surfaced.fact,now+2);assert.ok(result.state.records.some(r=>r.id==='other'))
 assert.equal(markSurfacedRecords(result.state,chosen.surfaced,now+2).changed,false)
 latest.records.find(r=>r.id==='fact').state='retracted'
 assert.equal(markSurfacedRecords(latest,chosen.surfaced,now+3).changed,false)
})
