import test from 'node:test'
import assert from 'node:assert/strict'
import {localHandle} from '../src/localBackend.mjs'
import {assistantWorkflowTools,runAssistantWorkflowTool} from '../src/workflowAssistantTools.mjs'
import {readWorkflows} from '../src/workflows.mjs'

test('助手创建只用同一存储，旧数据保持惰性且旧任务接口 410',async()=>{
  const person='assistant-yanweixi'
  const retired='ai-home.local.tasks'
  const original=JSON.stringify([{id:'old',person,status:'scheduled',run_at:'2020-01-01',prompt:'旧数据绝不投递'}])
  const data=new Map([[retired,original]])
  const storage={getItem:key=>data.get(key)??null,setItem:(key,value)=>data.set(key,String(value))}
  const before=globalThis.localStorage
  globalThis.localStorage=storage
  try{
    const names=assistantWorkflowTools.map(row=>row.function.name)
    assert.deepEqual(names,['workflow_list','workflow_create','workflow_manage'])
    assert.throws(()=>runAssistantWorkflowTool('scheduled_task_create',{},person,storage))
    const old=await localHandle('/api/tasks/run',{method:'POST',body:'{}'})
    assert.equal(old.status,410)
    const legacyWake=await localHandle('/api/proactive',{method:'POST',body:JSON.stringify({person,action:'wake',automatic:true})})
    assert.equal((await legacyWake.json()).queued,false)
    assert.equal(data.get(retired),original)
    assert.deepEqual((await (await localHandle('/api/inbox')).json()).messages,[])
    const {workflow}=runAssistantWorkflowTool('workflow_create',{name:'当前提醒',trigger:'interval',hours:1,steps:[{type:'fixed',text:'到点喝水'}]},person,storage)
    const row=readWorkflows(storage)[0]
    assert.equal(row.id,workflow.id)
    assert.equal(data.get(retired),original)
  }finally {
    if(before===undefined)delete globalThis.localStorage
    else globalThis.localStorage=before
  }
})
