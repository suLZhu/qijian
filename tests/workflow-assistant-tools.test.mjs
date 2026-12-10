import test from 'node:test'
import assert from 'node:assert/strict'
import {runAssistantWorkflowTool as call} from '../src/workflowAssistantTools.mjs'
import {readWorkflows,saveWorkflow,tickWorkflows} from '../src/workflows.mjs'

const storage=()=>{const data=new Map();return {getItem:key=>data.get(key)??null,setItem:(key,value)=>data.set(key,value)}}
const build=(extra={})=>({name:'喝水',trigger:'interval',hours:2,steps:[{type:'fixed',text:'记得喝水'}],...extra})
test('助手创建真实新版工作流并按已有调度引擎触发，不跨助手',async()=>{
  const s=storage()
  const {workflow}=call('workflow_create',build({assistantId:'b'}),'a',s)
  assert.equal(readWorkflows(s)[0].assistantId,'a')
  assert.equal(readWorkflows(s)[0].createdBy,'assistant')
  assert.equal(call('workflow_list',{},'b',s).workflows.length,0)
  const seen=[]
  const due=readWorkflows(s)[0].createdAt+2*3600000+1
  const go=()=>tickWorkflows({storage:s,now:due,environment:()=>({timeZone:'Asia/Shanghai'}),execute:(row,step)=>seen.push([row.assistantId,step.type,step.text])})
  await go();await go()
  assert.deepEqual(seen,[['a','fixed','记得喝水']])
  assert.throws(()=>call('workflow_manage',{id:workflow.id,action:'pause'},'b',s),/自己创建/)
  call('workflow_manage',{id:workflow.id,action:'pause'},'a',s)
  assert.equal(readWorkflows(s)[0].enabled,false)
})
test('拒绝过短间隔、重复任务、外部步骤和改动用户的工作流',()=>{
  const s=storage()
  const user=saveWorkflow({assistantId:'a',name:'用户计划',enabled:true,trigger:{type:'manual'},steps:[{type:'memory'}],createdBy:'assistant'},s)
  assert.equal(user.createdBy,undefined,'草稿不能伪造助手所有权')
  assert.throws(()=>call('workflow_manage',{id:user.id,action:'pause'},'a',s),/自己创建/)
  assert.throws(()=>call('workflow_create',build({hours:0}),'a',s),/时长/)
  assert.throws(()=>call('workflow_create',build({steps:[{type:'mcp',text:'试请求'}]}),'a',s),/不支持/)
  call('workflow_create',build(),'a',s)
  assert.throws(()=>call('workflow_create',build(),'a',s),/已有同名/)
})

test('assistant fixed text that actually describes a schedule is stored as AI dialogue guidance',()=>{
  const s=storage()
  const text='每两个小时要去找用户聊天，语气自然亲昵'
  call('workflow_create',build({trigger:'silence',steps:[{type:'fixed',text}]}),'a',s)
  const step=readWorkflows(s)[0].steps[0]
  assert.equal(step.type,'ai')
  assert.equal(step.prompt,text)
  assert.ok(step.recent&&step.context)
})
