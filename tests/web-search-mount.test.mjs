import {test} from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {createChatToolMountPlan,TOOL_BRIDGE_NAMES} from '../src/chatToolMountPlan.mjs'
import {runCircleToolTurn} from '../src/circleTools.mjs'
import {LIFE_WORKFLOW_PERMISSION} from '../src/autonomyLife.mjs'

const def=name=>({type:'function',function:{name,description:name,parameters:{type:'object'}}})
const names=tools=>tools.map(x=>x.function.name)
// 私聊与群聊共用同一挂载计划（App.tsx 两处都走 createChatToolMountPlan）。
const tools=['search_history','web_search','open_web_page','life_workflow_list','life_workflow_create','life_workflow_update','life_workflow_delete','followup_prefs','set_alarm','qijian_capabilities'].map(def)

test('纯闲聊只留极简核心；命中意图或助手 lookup 自开才挂联网/工作流',()=>{
  assert.deepEqual(names(createChatToolMountPlan(tools,{text:'晚安'}).schemas()),
    ['set_alarm','qijian_capabilities',...TOOL_BRIDGE_NAMES],'纯闲聊核心含 set_alarm（补一等挂载）')
  const web=names(createChatToolMountPlan(tools,{text:'帮我联网查一下最新消息'}).schemas())
  assert(web.includes('web_search')&&web.includes('open_web_page'),web.join(','))
  const flow=names(createChatToolMountPlan(tools,{text:'帮我定个每天提醒我的工作流'}).schemas())
  assert(flow.includes('life_workflow_create'),flow.join(','))
  const plan=createChatToolMountPlan(tools,{text:'最近有什么好玩的'})
  const found=plan.lookup('联网搜索')
  assert(found.loaded.some(row=>row.name==='web_search'),JSON.stringify(found))
  assert(!names(plan.schemas()).includes('web_search'))
})

test('夹具调用链：意图命中首轮直接调用 web_search 并拿到结果',async()=>{
  const plan=createChatToolMountPlan(tools,{text:'帮我联网查一下最近有什么好玩的'})
  const seen=[],executed=[]
  const call=(name,id,args)=>({id,function:{name,arguments:JSON.stringify(args)}})
  const steps=[[call('web_search','s1',{query:'最近 好玩'})],[]]
  const answer=await runCircleToolTurn({messages:[],tools,plan,roundLimit:5,
    request:async body=>{const n=seen.length;seen.push(names(body.tools||[]))
      return Response.json({choices:[{message:{content:n===1?'搜到了':null,tool_calls:steps[n]}}]})},
    execute:async(name,args)=>{executed.push([name,args]);return {ok:true,results:[{title:'示例',url:'https://example.com'}]}},
  })
  assert.equal(answer.text,'搜到了')
  assert(seen[0].includes('web_search'),'首轮请求就应带 web_search')
  assert.deepEqual(executed,[['web_search',{query:'最近 好玩'}]])
})

test('提示词明确告诉助手能联网（私聊/群聊/工作流自由活动）',()=>{
  const app=readFileSync(new URL('../src/App.tsx',import.meta.url),'utf8')
  assert.match(app,/联网：你有 web_search 联网搜索、web_read 自主读网页正文/)
  assert.match(app,/不要说自己没有联网功能/)
  assert.match(app,/按本轮实际挂载的工具使用联网搜索、网页阅读/)
  assert.doesNotMatch(app,/外部工具只有用户明确要求时才能提议调用/)
  assert.match(LIFE_WORKFLOW_PERMISSION,/联网搜索/)
  assert.doesNotMatch(LIFE_WORKFLOW_PERMISSION,/哨兵/)
})
