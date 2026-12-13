import test from 'node:test'
import assert from 'node:assert/strict'
import {WORKFLOW_STORAGE_KEY,readWorkflows,saveWorkflow,deleteWorkflow,runWorkflow,tickWorkflows} from '../src/workflows.mjs'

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

test('daily uses assistant weekday/time, DST fold only once, skip previous days',async()=>{
  const storage=store(),seen=[]
  workflow(storage,{type:'daily',time:'01:30',days:[0]})
  const t=iso=>tickWorkflows({execute:(row,step,id)=>{seen.push(id)},environment:()=>({timeZone:'America/New_York'}),storage,now:at(iso)})
  assert.equal((await t('2026-11-01T05:29:59Z'))[0].status,'skipped')
  assert.equal((await t('2026-11-01T05:30:00Z'))[0].status,'success')
  assert.equal((await t('2026-11-01T06:30:00Z'))[0].reason,'already-claimed')
  assert.equal((await t('2026-11-02T20:30:00Z'))[0].reason,'not-due')
  assert.deepEqual(seen,['workflow:w:daily:2026-11-01'])
  const spring=store();workflow(spring,{type:'daily',time:'02:30',days:[]})
  const result=await runWorkflow({id:'w',storage:spring,now:at('2026-03-08T07:00:00Z'),timeZone:'America/New_York',execute:()=>{}})
  assert.equal(result.status,'success','missing wall minute runs at the next valid minute')
})

test('interval coalesces missed periods; manual run does not consume timed slot',async()=>{
  const storage=store(),seen=[]
  workflow(storage,{type:'interval',amount:2,unit:'hours'})
  const r=(elapsed,manual)=>runWorkflow({id:'w',manual,storage,now:initial+elapsed*3_600_000,execute:(_,__,id)=>{seen.push(id)}})
  assert.equal((await r(1,false)).reason,'not-due')
  assert.equal((await r(12,true)).status,'success')
  assert.equal((await r(12,false)).status,'success')
  assert.equal((await r(13,false)).reason,'already-claimed')
  assert.equal((await r(14,false)).status,'success')
  assert.equal((await r(12,false)).reason,'already-claimed','clock rollback must not reopen an earlier slot')
  assert.equal(seen.length,3)
})

test('silence is once per user episode and waits for midnight-crossing quiet hours',async()=>{
  const storage=store()
  workflow(storage,{type:'silence',hours:2,quietStart:'22:00',quietEnd:'07:00'})
  const r=(now,lastUserAt)=>runWorkflow({id:'w',storage,timeZone:'Asia/Tokyo',now:at(now),lastUserAt:lastUserAt?at(lastUserAt):undefined,execute:()=>{}})
  const last='2026-01-01T10:00:00Z'
  assert.equal((await r('2026-01-01T13:20:00Z',last)).reason,'not-due')
  assert.equal((await r('2026-01-01T22:00:00Z',last)).status,'success')
  assert.equal((await r('2026-01-01T23:00:00Z',last)).reason,'already-claimed')
  assert.equal((await r('2026-01-02T03:00:00Z','2026-01-02T00:00:00Z')).status,'success')
  assert.equal((await r('2026-01-02T04:00:00Z')).reason,'not-due')
})

test('claim saved first, concurrent run skipped and disable/delete cancels next steps',async()=>{
  for(const mutate of [(s,w)=>saveWorkflow({...w,enabled:false},s),s=>deleteWorkflow('w',s)]){
    const storage=store(),row=workflow(storage,{type:'manual'},{steps:[fixed,{id:'two',type:'memory'}]})
    let first,held,n=0
    const run=runWorkflow({id:'w',manual:true,storage,now:initial,execute:async(w,step,id,index,signal)=>{
      n++;first=signal
      assert.equal(readWorkflows(storage)[0].lastRun.status,'running')
      await new Promise(resolve=>{held=resolve})
    }})
    while(!held)await new Promise(resolve=>setImmediate(resolve))
    assert.equal((await runWorkflow({id:'w',manual:true,storage,execute:()=>assert.fail()})).reason,'running')
    mutate(storage,row)
    assert(first.aborted)
    held()
    assert.equal((await run).status,'failed')
    assert.equal(n,1)
  }
})

test('interrupted automatic run is never replayed in its claimed slot',async()=>{
  const storage=store()
  workflow(storage,{type:'daily',time:'08:00',days:[]})
  const wall='2026-01-01T08:00:00Z',slot='daily:2026-01-01'
  const raw=JSON.parse(storage.getItem(WORKFLOW_STORAGE_KEY))
  Object.assign(raw[0],{lastRun:{at:at(wall),status:'running'},_claim:'workflow:w:'+slot,_automaticSlots:{daily:slot}})
  storage.setItem(WORKFLOW_STORAGE_KEY,JSON.stringify(raw))
  const result=await runWorkflow({id:'w',storage,now:at('2026-01-01T09:00:00Z'),timeZone:'UTC',execute:()=>assert.fail()})
  assert.equal(result.reason,'already-claimed')
  assert.equal(readWorkflows(storage)[0].lastRun.status,'failed')
})

test('disabled workflow can be tried once intentionally and re-enable starts a fresh interval',async()=>{
  const storage=store(), trigger={type:'interval',amount:1,unit:'minutes'}
  const disabled=workflow(storage,trigger,{enabled:false})
  const execute=()=>{}
  assert.equal((await runWorkflow({id:'w',manual:true,storage,now:initial+1000,execute})).status,'success')
  assert.equal((await runWorkflow({id:'w',storage,now:initial+120000,execute})).reason,'disabled')
  saveWorkflow({...disabled,enabled:true},storage,initial+120000)
  assert.equal((await runWorkflow({id:'w',storage,now:initial+120001,execute})).reason,'not-due')
  assert.equal((await runWorkflow({id:'w',storage,now:initial+180000,execute})).status,'success')
})


test('运行详情按步骤保存输出、去向与失败边界，编辑不会重写旧指令',async()=>{
 const storage=store()
 const steps=[
  {id:'p',type:'prompt',prompt:'一条后台指令',output:'background'},
  {id:'a',type:'ai',prompt:'一条主动问候'},
  {id:'last',type:'memory'},
 ]
 const saved=workflow(storage,{type:'manual'},{steps})
 const run=await runWorkflow({id:saved.id,storage,manual:true,now:initial+1000,
  execute:async(_flow,step)=>{
   if(step.id==='p') return {kind:'background',detail:'后台已保存',output:'后台内容'}
   if(step.id==='a') throw Error('模拟失败')
  }})
 assert.equal(run.status,'failed')
 const {lastRun}=readWorkflows(storage)[0]
 assert.equal(lastRun.stepResults[0].output,'后台内容')
 assert.equal(lastRun.stepResults[1].detail,'模拟失败')
 assert.equal(lastRun.stepResults[2].status,'skipped')
 saveWorkflow({...saved,steps:[{...steps[0],prompt:'后来改了'},...steps.slice(1)]},storage,initial+2000)
 assert.equal(readWorkflows(storage)[0].lastRun.stepResults[0].instruction,'一条后台指令')
 const sent=await runWorkflow({id:saved.id,storage,manual:true,now:initial+3000,
  execute:async(_,step)=>step.id==='a'?{kind:'chat',output:'实际发出的正文',conversationId:'conv',conversationTitle:'指定会话',deliveryId:'outbox-id'}:'完成'})
 assert.equal(sent.status,'success')
 const result=readWorkflows(storage)[0].lastRun.stepResults[1]
 assert.equal(result.conversationId,'conv')
 assert.equal(result.deliveryId,'outbox-id')
 assert.equal(result.output,'实际发出的正文')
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
