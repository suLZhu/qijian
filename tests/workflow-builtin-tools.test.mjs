import test from 'node:test'
import assert from 'node:assert/strict'
import {createHistoryIndex} from '../src/historyIndex.mjs'
import {workflowBuiltinToolDefs,createWorkflowBuiltinExecutor,isWorkflowBuiltinTool} from '../src/workflowBuiltinTools.mjs'
import {runWorkflowMcp} from '../src/workflowMcp.mjs'
import {workflowToolEvidence} from '../src/workflowHandoff.mjs'

const convs=[{id:'c1',title:'常聊',messages:[
{id:'m1',role:'user',at:'2026-12-13T09:00:00+08:00',content:'周六去江边拍胶片，热可可我买'},
{id:'m2',role:'assistant',at:'2026-12-13T09:01:00+08:00',content:'好，我带相机'},
]}]
function setup(){
const index=createHistoryIndex();index.sync(convs)
const execute=createWorkflowBuiltinExecutor({index,defaultCity:'哈尔滨',
webSearch:async q=>({results:[{title:'新闻标题',url:'https://x',snippet:'摘要内容'}]}),
weather:async city=>''+city+'，气温 -12 °C，降水 0 mm。'})
return {index,execute}
}

test('内置工具定义齐全：记忆三工具+联网搜索/读网页+天气',()=>{
assert.deepEqual(workflowBuiltinToolDefs.map(t=>t.function.name),
['search_history','read_context','search_by_time','web_search','web_read','get_weather'])
assert.ok(isWorkflowBuiltinTool('get_weather'))
})

test('内置执行器：天气/搜索/翻旧话都带事实摘要',async()=>{
const {execute}=setup()
const w=await execute('get_weather',{})
assert.match(w.summary,/哈尔滨.*-12/)
const s=await execute('web_search',{query:'今天新闻'})
assert.match(s.summary,/新闻标题/)
const h=await execute('search_history',{query:'江边胶片'})
assert.match(h.summary,/热可可我买/)
const none=await execute('search_history',{query:'火星样本'})
assert.match(none.summary,/没有命中.*不等于没发生/)
})

test('三步第二步无 MCP 也能调内置工具，事实进回执供第三步回话',async()=>{
const {execute}=setup()
const seen=[]
let round=0
const request=async body=>{
seen.push(body)
round++
const msg=round===1
?{tool_calls:[{id:'call1',type:'function',function:{name:'get_weather',arguments:'{}'}}]}
:{content:'查完了'}
return {ok:true,status:200,json:async()=>({choices:[{message:msg}]})}
}
const output=await runWorkflowMcp({
prompt:'查一下今天天气，提醒我穿多少',allowed:[],automatic:true,requireAssistant:true,
mount:{routes:new Map(),tools:[]},denied:new Set(),request,
execute:async()=>{throw Error('不应走 MCP')},
builtin:{tools:workflowBuiltinToolDefs,execute},
context:'现在是 2026/12/13 18:30，这是到点触发的工作流任务。',
signal:new AbortController().signal,roundLimit:5,
})
// 第一步提示词进助手请求（user 角色）+ 触发时间上下文
const first=seen[0].messages
assert.ok(first.some(m=>m.role==='user'&&m.content.includes('查一下今天天气')))
assert.ok(first.some(m=>m.content.includes('到点触发')))
// 内置工具挂载
assert.ok(seen[0].tools.some(t=>t.function.name==='get_weather'))
assert.ok(seen[0].tools.some(t=>t.function.name==='search_history'))
// 回执含天气事实，第三步证据可读
assert.match(output,/哈尔滨.*-12/)
const evidence=workflowToolEvidence([{status:'success',toolEvidence:true,output}])
assert.match(evidence,/-12/)
})
