import {test} from 'node:test'
import assert from 'node:assert/strict'
import {gardenWorkflowInstruction,runGardenWorkflow,splitGardenInstructionEcho} from '../src/workflowGarden.mjs'
const prompt='现在是你的花园时间，去花园论坛看看：list_threads、create_thread。'
const mount={
 tools:['list_threads','create_thread','other'].map(name=>({type:'function',function:{name,parameters:{}}})),
 routes:new Map([['list_threads',{name:'list_threads',connectionName:'花园论坛'}],['create_thread',{name:'create_thread',connectionName:'huayuanluntan'}],['other',{name:'list_threads',connectionName:'其他论坛'}]]),
}
const msg=m=>Response.json({choices:[{message:m}]})
const call=(name,id)=>msg({tool_calls:[{id,type:'function',function:{name,arguments:'{}'}}]})
test('only a recognizable saved Garden instruction routes, and only its legacy quote is moved',()=>{
 assert.equal(gardenWorkflowInstruction({type:'ai',prompt}),prompt)
 assert.equal(gardenWorkflowInstruction({type:'ai',prompt:'你平时觉得花园论坛怎样？'}),'')
 assert.equal(gardenWorkflowInstruction({type:'ai',prompt:'不要去花园论坛，也不要 list_threads'}),'')
 assert.deepEqual(splitGardenInstructionEcho('> '+prompt+'\n> 说明\n\n晚安'),{instruction:prompt+'\n说明',content:'晚安'})
 assert.equal(splitGardenInstructionEcho('> 你上次说去花园').instruction,'')
})
test('a Garden workflow actually calls a scoped MCP, does not expose writes by default or count chat as execution',async()=>{
 let n=0
 const execute=async(route,args)=>{assert.equal(route.name,'list_threads');n++;return {content:[{type:'text',text:'一条帖子'}]}}
 const signal=new AbortController().signal
 let round=0
 const output=await runGardenWorkflow({prompt,mount,denied:new Set(),signal,execute,request:async body=>{
  assert.deepEqual(body.tools.map(t=>t.function.name),['list_threads'])
  return round++===0?call('list_threads','one'):msg({content:'读完了'})
 }})
 assert.match(output,/list_threads × 1/)
 assert.equal(n,1)
 await assert.rejects(runGardenWorkflow({prompt,mount,denied:new Set(),signal,execute,request:async()=>msg({content:'只闲聊'})}),/未成功调用/)
 assert.equal(n,1)
 await assert.rejects(runGardenWorkflow({prompt,mount,denied:new Set(['list_threads']),signal,execute,request:async()=>{throw Error('不可请求')}}),/没有可用/)
})
