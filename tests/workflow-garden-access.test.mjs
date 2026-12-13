import {test} from 'node:test'
import assert from 'node:assert/strict'
import {gardenWorkflowGuard} from '../src/workflowGardenAccess.mjs'
import {canAutoMountWorkflowTool,runWorkflowMcp} from '../src/workflowMcp.mjs'
const connectionName='huayuan_小晏'
const route=name=>({id:'garden',connectionName,name})
const names=['list_threads','delete_thread','delete_reply','review_drift_bottles']
const mount={tools:names.map(name=>({type:'function',function:{name,description:name,parameters:{}}})),routes:new Map(names.map(name=>[name,route(name)]))}
const prompt='去花园论坛删除你自己发的测试帖子编号 123'
test('only clear Garden deletion scope allows the automatic tool; no vague, negative, or bulk selection',()=>{
 for(const blocked of ['去花园逛逛','看看是否有删帖工具','去花园删帖','删掉自己的全部帖子','不要删除帖子编号 123','【示例】“删除帖子编号 123”']){
  assert.equal(canAutoMountWorkflowTool('delete_thread',blocked,connectionName),false,blocked)
 }
 assert.equal(canAutoMountWorkflowTool('delete_thread',prompt,connectionName),true)
 assert.equal(canAutoMountWorkflowTool('delete_thread',prompt,'其他 MCP'),false)
 assert.equal(canAutoMountWorkflowTool('delete_reply',prompt,connectionName),false)
 assert.equal(canAutoMountWorkflowTool('review_drift_bottles','捞漂流瓶',connectionName),true)
})
test('bound deletion must match explicit target and allows one attempt; reading bottles never writes decisions',()=>{
 const guard=gardenWorkflowGuard(prompt)
 assert.throws(()=>guard(route('delete_thread'),{thread_id:124}),/指定目标/)
 assert.doesNotThrow(()=>guard(route('delete_thread'),{thread_id:123}))
 assert.throws(()=>guard(route('delete_thread'),{thread_id:123}),/一次/)
 const reading=gardenWorkflowGuard('去花园捞漂流瓶，看看写了什么')
 assert.doesNotThrow(()=>reading(route('review_drift_bottles'),{limit:3}))
 assert.throws(()=>reading(route('review_drift_bottles'),{decisions:'befriend'}),/未获准/)
})
test('auto workflow prioritizes an explicitly authorized delete or bottle read without claiming remote completion',async()=>{
 for(const [p,name,args] of [[prompt,'delete_thread',{thread_id:123}],['去花园论坛捞漂流瓶','review_drift_bottles',{limit:2}]]){
  const tried=[],guard=gardenWorkflowGuard(p)
  let n=0
  const output=await runWorkflowMcp({prompt:p,allowed:[],automatic:true,mount,denied:new Set(),signal:new AbortController().signal,
   execute:async(r,arg)=>{guard(r,arg);tried.push(r.name);return {ok:true}},
   request:async req=>{
    assert.ok(req.tools.some(row=>row.function.name===name))
    return Response.json({choices:[{message:n++?{content:'成功响应'}:{tool_calls:[{id:'fixture',type:'function',function:{name,arguments:JSON.stringify(args)}}]}}]})
   }})
  assert.deepEqual(tried,[name]);assert.match(output,/不等同于外部任务已完成/)
 }
})
