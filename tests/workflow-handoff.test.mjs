import {test} from 'node:test'
import assert from 'node:assert/strict'
import {groupWorkflowTraces,splitGardenInstructionEcho} from '../src/workflowHandoff.mjs'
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
})
test('历史花园回声只作展示拆分，死函数整删',async()=>{
 const split=splitGardenInstructionEcho('【工作流指令】去逛逛\n\n我回来了')
 assert.ok(split.content.includes('我回来了'))
 const mod=await import('../src/workflowHandoff.mjs')
 for(const name of ['workflowToolEvidence','workflowEvidenceMessage','acceptsWorkflowReply'])
   assert.equal(name in mod,false,name+' 应已整删')
})
