import {test} from 'node:test'
import assert from 'node:assert/strict'
import {webcrypto} from 'node:crypto'
import {acceptsWorkflowReply,groupWorkflowTraces,workflowToolEvidence} from '../src/workflowHandoff.mjs'
import {readWorkflows,runWorkflow,saveWorkflow} from '../src/workflows.mjs'
globalThis.crypto??=webcrypto
const row=(run,n,more={})=>({id:'workflow-output:'+run+':'+n,taskRunId:run+':'+n,role:'assistant',taskDetails:'instruction',...more})
test('same run groups steps and acknowledgement, but not another occurrence',()=>{
 const first=row('workflow:task:manual:one',0,{workflowFolded:true})
 const ordinary={id:'ordinary',role:'user'}
 const second=row('workflow:task:manual:one',1,{workflowFolded:true})
 const note=row('workflow:task:manual:one','handoff')
 const nextRun=row('workflow:task:manual:two',0,{workflowFolded:true})
 const {byHead,hidden}=groupWorkflowTraces([first,ordinary,second,note,nextRun])
 assert.deepEqual(byHead.get(first),[first,second,note])
 assert.deepEqual(byHead.get(nextRun),[nextRun])
 assert.deepEqual([...hidden],[second,note])
 assert.equal(hidden.has(ordinary),false)
 assert.equal(acceptsWorkflowReply('我回帖了。','只读到了一篇帖子。'),false)
 assert.equal(acceptsWorkflowReply('我读到正文啦。','帖子正文'),true)
 assert.equal(acceptsWorkflowReply('[]','帖子正文'),false)
})
test('same-run receipts reach next step; failed assistant handoff does not retry tools',async()=>{
 const persist=new Map(),storage={getItem:k=>persist.get(k)||null,setItem:(k,v)=>persist.set(k,v)}
 saveWorkflow({id:'f',assistantId:'assistant-test',name:'同一次',enabled:true,createdAt:0,
  trigger:{type:'interval',amount:1,unit:'minutes'},
  steps:[{id:'read',type:'mcp',prompt:'去花园',tools:[]},{id:'note',type:'prompt',prompt:'记下来',output:'folded'}]},storage,0)
 let toolCalls=0,finalized=0
 const opts={id:'f',storage,now:61000,execute(_flow,_step,_run,index,_signal,previous){
  if(!index){toolCalls++;return {kind:'chat',toolEvidence:true,output:'找到了一篇新帖'}}
  assert.equal(workflowToolEvidence(previous),'找到了一篇新帖')
  return {kind:'chat',output:'记录完成'}
 },finalize(_flow,_run,steps){
  finalized++;assert.equal(workflowToolEvidence(steps),'找到了一篇新帖');throw Error('连接失败')
 }}
 assert.equal((await runWorkflow(opts)).status,'success')
 assert.match(readWorkflows(storage)[0].lastRun.detail,/助手没有回话，未重跑工具/)
 assert.equal((await runWorkflow(opts)).status,'skipped')
 assert.equal(toolCalls,1)
 assert.equal(finalized,1)
})

test('the three-stage task stores only one prompt and cannot self-authorize tools',()=>{
 const persist=new Map(),storage={getItem:k=>persist.get(k)||null,setItem:(k,v)=>persist.set(k,v)}
 const base={id:'staged',assistantId:'assistant-test',name:'只写一次',enabled:true,trigger:{type:'manual'}}
 const steps=[{id:'what',type:'task',prompt:'去花园论坛逛逛'},{id:'call',type:'tools',tools:[],prompt:'这段不能进配置'},{id:'say',type:'report',prompt:'这段也不能进配置'}]
 assert.throws(()=>saveWorkflow({...base,steps},storage,0,'assistant'),/不能为自己授予/)
 assert.throws(()=>saveWorkflow({...base,steps:[steps[0],steps[2],steps[1]]},storage,0),/依次是/)
 const flow=saveWorkflow({...base,steps},storage,0)
 assert.deepEqual(flow.steps.map(step=>step.prompt),['去花园论坛逛逛',undefined,undefined])
})
