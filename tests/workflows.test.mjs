import test from 'node:test'
import assert from 'node:assert/strict'
import {WORKFLOW_STORAGE_KEY,readWorkflows,workflowsForRestore} from '../src/workflows.mjs'

const store=()=>{const data=new Map();return {getItem:k=>data.get(k)??null,setItem:(k,v)=>data.set(k,String(v))}}

test('旧工作流只作迁移源：可读、坏数据不崩、写入口整删',async()=>{
  const storage=store()
  storage.setItem(WORKFLOW_STORAGE_KEY,JSON.stringify([
    {id:'w',assistantId:'a',name:'示例',enabled:true,trigger:{type:'daily',time:'09:00',days:[1,6]},steps:[{id:'one',type:'fixed',text:'到点了'}],createdAt:1,updatedAt:2},
    {id:'bad'},
    null,
  ]))
  const rows=readWorkflows(storage)
  assert.equal(rows.length,1)
  assert.equal(rows[0].name,'示例')
  storage.setItem(WORKFLOW_STORAGE_KEY,'bad')
  assert.deepEqual(readWorkflows(storage),[])
  assert.equal(storage.getItem(WORKFLOW_STORAGE_KEY),'bad','坏原文不被覆盖')
  const mod=await import('../src/workflows.mjs')
  for(const name of ['saveWorkflow','deleteWorkflow','workflowTriggerSummary','workflowStepsSummary','lastWorkflowWriteError','whenWorkflowWriteSettled'])
    assert.equal(name in mod,false,name+' 应已整删')
})

test('恢复旧备份清洗认领且不重开已执行时隙',()=>{
  const backup=JSON.stringify([{id:'w1',assistantId:'a',name:'晨报',enabled:true,trigger:{type:'daily',time:'08:00',days:[]},steps:[{id:'s',type:'fixed',text:'早'}],_claim:'workflow:w1:daily:2026-12-12',_automaticSlots:{daily:'daily:2026-12-12'},lastRun:{at:1,status:'running'}}])
  const current=JSON.stringify([{id:'w1',_automaticSlots:{daily:'daily:2026-12-13'}}])
  const [row]=workflowsForRestore(backup,current)
  assert.equal(row._claim,undefined)
  assert.equal(row._automaticSlots.daily,'daily:2026-12-13')
  assert.equal(row.lastRun.status,'failed')
})
