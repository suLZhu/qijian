import test from 'node:test'
import assert from 'node:assert/strict'
import {WORKFLOW_STORAGE_KEY,saveWorkflow} from '../src/workflows.mjs'

const store=()=>{const data=new Map();return {getItem:k=>data.get(k)??null,setItem:(k,v)=>data.set(k,String(v))}}
const at=value=>Date.parse(value)
const initial=at('2026-01-01T00:00:00Z')
const fixed={id:'one',type:'fixed',text:'到点了',notify:true}
const workflow=(storage,trigger,options={})=>saveWorkflow({id:'w',assistantId:'a',name:'示例',enabled:true,trigger,steps:[fixed],...options},storage,options.createdAt??initial)

test('validation, local preservation and immutable assistant ownership',()=>{
  const storage=store()
  assert.throws(()=>workflow(storage,{type:'daily',time:'7:99',days:[]}))
  assert.throws(()=>workflow(storage,{type:'silence',hours:3,quietStart:'22:00',quietEnd:''}))
  assert.throws(()=>workflow(storage,{type:'interval',amount:0,unit:'minutes'}))
  assert.throws(()=>workflow(storage,{type:'manual'},{steps:[fixed,fixed]}))
  assert.throws(()=>workflow(storage,{type:'manual'},{steps:[{id:'x',type:'ai',prompt:'试试',model:{vendorId:'only'}}]}))
  assert.throws(()=>workflow(storage,{type:'manual'},{steps:[{id:'x',type:'prompt',prompt:'文字',output:'background',widgetId:'../another-owner'}]}))
  const widget=workflow(storage,{type:'manual'},{steps:[{id:'x',type:'prompt',prompt:'文字',output:'background',widgetId:'existing-widget'}]})
  assert.equal(widget.steps[0].widgetId,'existing-widget')
  const row=workflow(storage,{type:'daily',time:'09:00',days:[6,1,6]},{lastRun:{status:'success',at:123}})
  assert.deepEqual(row.trigger.days,[1,6])
  assert.equal(row.lastRun,undefined)
  assert.throws(()=>workflow(storage,{type:'manual'},{assistantId:'b'}))
  storage.setItem(WORKFLOW_STORAGE_KEY,'bad')
  assert.throws(()=>workflow(storage,{type:'manual'}))
  assert.equal(storage.getItem(WORKFLOW_STORAGE_KEY),'bad')
})

test('恢复旧备份清洗认领且不重开已执行时隙',async()=>{
  const {workflowsForRestore}=await import('../src/workflows.mjs')
  const backup=JSON.stringify([{id:'w1',assistantId:'a',name:'晨报',enabled:true,trigger:{type:'daily',time:'08:00',days:[]},steps:[{id:'s',type:'fixed',text:'早'}],_claim:'workflow:w1:daily:2026-12-12',_automaticSlots:{daily:'daily:2026-12-12'},lastRun:{at:1,status:'running'}}])
  const current=JSON.stringify([{id:'w1',_automaticSlots:{daily:'daily:2026-12-13'}}])
  const [row]=workflowsForRestore(backup,current)
  assert.equal(row._claim,undefined)
  assert.equal(row._automaticSlots.daily,'daily:2026-12-13')
  assert.equal(row.lastRun.status,'failed')
})
