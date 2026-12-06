import assert from 'node:assert/strict'
import test from 'node:test'
import {
  createPulseRuntime,readPulse,configurePulse,relievePulse,scorePulse,parsePulseDecision,pulseRemaining,
  PULSE_STORAGE_PREFIX,PULSE_CAPS,PULSE_THRESHOLD,
} from '../src/autonomyPulse.mjs'

const MIN=60_000,HOUR=60*MIN
const noon=Date.parse('2026-12-05T12:00:00Z'),env={timeZone:'UTC'}
const store=()=>{
  const entries=new Map()
  return {getItem:k=>entries.get(k)||null,setItem:(k,v)=>entries.set(k,String(v))}
}
function seed(storage,id,patch){
  storage.setItem(PULSE_STORAGE_PREFIX+encodeURIComponent(id),JSON.stringify({...readPulse(id,storage),...patch}))
}
function ready(storage,moment=noon){
  configurePulse('A',{enabled:true},storage)
  seed(storage,'A',{nextAt:moment,scoredAt:moment})
}
const surge=(storage,drives)=>seed(storage,'A',{drives:{...readPulse('A',storage).drives,...drives}})

test('disabled assistants are isolated; opt-in schedules a random daytime heartbeat without calling model',async()=>{
  const storage=store(), times=[0,1]
  const r=createPulseRuntime({storage,now:()=>noon,random:()=>times.shift(),decide:()=>assert.fail('LLM'),apply:()=>assert.fail('effect')})
  await r.tick('A',env)
  assert.equal(readPulse('A',storage).nextAt,0)
  configurePulse('A',{enabled:true},storage)
  await r.tick('A',env)
  const state=readPulse('A',storage)
  assert.equal(state.nextAt,noon+35*MIN)
  assert.equal(state.windowStart,noon+35*MIN)
  assert.equal(state.windowEnd,noon+110*MIN)
  assert.equal(state.allowMessages,false)
  configurePulse('B',{enabled:true},storage)
  await r.tick('B',env)
  assert.equal(readPulse('B',storage).nextAt,noon+110*MIN)
  assert.equal(readPulse('A',storage).nextAt,noon+35*MIN)
  assert.equal(PULSE_THRESHOLD,80)
  r.stop()
})

test('quiet range crosses midnight in configured time zone and never calls model',async()=>{
  const storage=store(), morning=Date.parse('2026-12-05T18:00:00Z') // 02:00 Shanghai
  ready(storage,morning)
  surge(storage,{missing:100,sharing:100})
  const r=createPulseRuntime({storage,now:()=>morning,random:()=>0.5,decide:()=>assert.fail('quiet LLM'),apply:()=>assert.fail('effect')})
  assert.equal(await r.tick('A',{timeZone:'Asia/Shanghai'}),false)
  const p=readPulse('A',storage)
  assert.equal(p.trace[0].kind,'quiet')
  assert.equal(p.nextAt,morning+180*MIN)
  assert.deepEqual([p.windowStart,p.windowEnd],[morning+120*MIN,morning+240*MIN])
  assert.equal(p.drives.missing,100)
  assert.deepEqual(p.counts,{status:0,moment:0,game:0,message:0,call:0})
  r.stop()
})

test('scoring grows from local inputs, deduplicates activations and clamps late wakeups',()=>{
  const inputs={...env,lastInteractionAt:noon-8*HOUR,emotion:{primary:'雀跃',intensity:5,updatedAt:noon-MIN},
    unresolvedCount:2,dreamAt:noon-2*MIN,lockAt:noon-3*MIN}
  const initial={...readPulse('A',store()),scoredAt:noon-HOUR}
  const first=scorePulse(initial,inputs,noon)
  assert(first.drives.missing>10)
  assert.equal(first.drives.sharing,41)
  assert(first.drives.curiosity>=35)
  assert(first.drives.moodSwing>0)
  const later=scorePulse(first,inputs,noon+HOUR)
  assert.equal(later.drives.sharing,42)
  assert(later.drives.curiosity-first.drives.curiosity<6)
  assert(later.drives.moodSwing-first.drives.moodSwing<4)
  assert(later.drives.missing>first.drives.missing)
  const long=scorePulse(initial,inputs,noon+30*24*HOUR)
  assert(long.drives.missing<80)
  assert(long.drives.sharing<10)
})

test('sub-threshold tick saves scores and trace without token calls; threshold is inclusive',async()=>{
  const storage=store();let now=noon,called=0,applied=0
  ready(storage);surge(storage,{sharing:79})
  const r=createPulseRuntime({storage,now:()=>now,random:()=>0,decide:ctx=>{
    ++called;assert.equal(ctx.dominant,'sharing')
    now+=5_000
    assert.deepEqual(ctx.eligible,['status','moment','game'])
    return {actions:[{type:'status',label:'片刻',thought:'刚好想起那束光'}]}
  },apply:()=>{++applied}})
  assert.equal(await r.tick('A',env),false)
  assert.equal(called,0)
  assert.equal(readPulse('A',storage).trace[0].kind,'scored')
  now+=35*MIN
  seed(storage,'A',{scoredAt:now});surge(storage,{sharing:80})
  assert.equal(await r.tick('A',env),true)
  assert.equal(called,1);assert.equal(applied,1)
  const p=readPulse('A',storage)
  assert.equal(p.drives.sharing,15)
  assert.equal(p.trace[0].kind,'action')
  assert.equal(p.counts.status,1)
  assert.equal(p.nextAt,now+35*MIN)
  assert(!JSON.stringify(p.trace).includes('刚好想起'))
  r.stop()
})

test('completed chat applies one bounded pressure drop and cooldown, independently of repeated callback',async()=>{
  const storage=store(),t=noon+MIN;ready(storage,t)
  surge(storage,{missing:98,sharing:86,curiosity:81})
  const p=relievePulse('A',{id:'msg1',now:noon},storage)
  assert.deepEqual(p.drives,{missing:48,sharing:41,curiosity:81,moodSwing:0})
  assert.equal(p.cooldownUntil,noon+45*MIN)
  assert.deepEqual(relievePulse('A',{id:'msg1',now:t},storage),p)
  const r=createPulseRuntime({storage,now:()=>t,random:()=>0,decide:()=>assert.fail('cooldown should block all model calls'),apply:()=>assert.fail('effect')})
  assert.equal(await r.tick('A',env),false)
  assert.equal(readPulse('A',storage).trace[0].kind,'scored')
  r.stop()
})

test('decision parser permits only eligible structured actions and strips injected fields and controls',()=>{
  const r=parsePulseDecision('```json\n{"actions":[{"type":"status","label":"窗边","thought":"静静听雨","memoryUpdate":"fabricate"},{"type":"message","text":"do not send"},{"type":"moment","text":"听雨","visibility":"external"},{"type":"game","text":"来两局"}]}\n```',['status','moment','game'])
  assert.deepEqual(r,[{type:'status',label:'窗边',thought:'静静听雨'},{type:'game',text:'来两局'}])
  assert.deepEqual(parsePulseDecision({actions:[{type:'game',text:'abc\x00\u202Edef'},{type:'game',text:'duplicate'}]},['game']),[{type:'game',text:'abc def'}])
  assert.deepEqual(parsePulseDecision('malformed'),[])
  assert.deepEqual(parsePulseDecision('x'.repeat(5000)),[])
})

test('daily caps are per type and reset by assistant local date, with separate message permission',async()=>{
  const storage=store();ready(storage);surge(storage,{missing:PULSE_THRESHOLD})
  seed(storage,'A',{day:'2026-12-05',counts:{status:4,moment:2,game:1,message:0}})
  let current=noon,decisions=0
  const r=createPulseRuntime({storage,now:()=>current,random:()=>0,decide:({eligible})=>{
    ++decisions;assert.deepEqual(eligible,['message'])
    return {actions:[{type:'message',text:'在忙吗？想跟你说件小事。'}]}
  },apply:()=>true})
  assert.equal(await r.tick('A',env),false)
  assert.equal(decisions,0)
  configurePulse('A',{allowMessages:true},storage)
  current+=35*MIN
  assert.equal(await r.tick('A',env),true)
  assert.equal(decisions,1)
  assert.equal(readPulse('A',storage).counts.message,1)
  assert.equal(pulseRemaining(readPulse('A',storage),'UTC',current).message,0)
  assert.deepEqual(pulseRemaining(readPulse('A',storage),'UTC',current+24*HOUR),PULSE_CAPS)
  r.stop()
})

test('concurrent tick and later disable/chat relief invalidate in-flight model output',async()=>{
  for(const invalidate of ['disable','relieve']){
    const storage=store();ready(storage);surge(storage,{missing:98})
    let resolves,started
    const began=new Promise(resolve=>{started=resolve})
    const r=createPulseRuntime({storage,now:()=>noon,random:()=>0,decide:()=>new Promise(resolve=>{resolves=resolve;started()}),
      apply:()=>assert.fail('stale output applied')})
    const result=r.tick('A',env)
    await began
    assert.equal(await r.tick('A',env),false)
    const other=createPulseRuntime({storage,now:()=>noon,random:()=>0,decide:()=>assert.fail('duplicate claim'),apply:()=>assert.fail('effect')})
    assert.equal(await other.tick('A',env),false)
    if(invalidate==='disable')configurePulse('A',{enabled:false},storage)
    else relievePulse('A',{id:'my-reply',now:noon},storage)
    resolves({actions:[{type:'status',label:'窗边',thought:'静静听雨'}]})
    assert.equal(await result,false)
    assert.equal(readPulse('A',storage).counts.status,0)
    other.stop();r.stop()
  }
})

test('failed writes are fail closed, and explicitly declined actions release quota',async()=>{
  const memory=store(), broken={getItem:memory.getItem,setItem:()=>{throw Error('quota')}}
  ready(memory);surge(memory,{missing:98})
  const a=createPulseRuntime({storage:broken,now:()=>noon,random:()=>0,decide:()=>assert.fail('LLM without claim'),apply:()=>true})
  assert.equal(await a.tick('A',env),false);a.stop()
  const b=createPulseRuntime({storage:memory,now:()=>noon,random:()=>0,decide:()=>({actions:[{type:'status',label:'窗边',thought:'听雨'}]}),apply:()=>false})
  assert.equal(await b.tick('A',env),false)
  assert.equal(readPulse('A',memory).counts.status,0)
  assert.equal(readPulse('A',memory).trace[0].kind,'silent')
  assert.equal(readPulse('A',memory).drives.missing,98)
  b.stop()
})

test('an explicit abstention remains distinct from invalid output or a transport failure',async()=>{
  const scenarios=new Map([
    [()=>({actions:[]}), 'silent'],
    [()=>'```json\n{"actions":[]}\n```', 'silent'],
    [()=>({actions:[{type:'write-memory'}]}), 'failed'],
    [()=>'{bad', 'failed'],
    [()=>{throw Error('network')}, 'failed'],
  ])
  for(const [decide,expected] of scenarios){
    const storage=store();ready(storage);surge(storage,{missing:98})
    const r=createPulseRuntime({storage,now:()=>noon,random:()=>0,decide,apply:()=>assert.fail('unexpected action')})
    assert.equal(await r.tick('A',env),false)
    assert.equal(readPulse('A',storage).trace[0].kind,expected)
    r.stop()
  }
})

test('a visibility change cancels in-flight decisions even if the page returns before the model resolves',async()=>{
  const before=globalThis.document
  const doc=Object.assign(new EventTarget(),{hidden:false})
  globalThis.document=doc
  try{
    const storage=store();ready(storage);surge(storage,{missing:98})
    let began,respond
    const started=new Promise(resolve=>{began=resolve})
    const r=createPulseRuntime({storage,now:()=>noon,random:()=>0,decide:()=>new Promise(resolve=>{respond=resolve;began()}),
      apply:()=>assert.fail('hidden decision action applied')})
    const tick=r.tick('A',env)
    await started
    doc.hidden=true
    doc.dispatchEvent(new Event('visibilitychange'))
    doc.hidden=false
    respond({actions:[{type:'status',label:'窗边',thought:'静静听雨'}]})
    assert.equal(await tick,false)
    assert.equal(readPulse('A',storage).trace[0].kind,'silent')
    assert.equal(readPulse('A',storage).counts.status,0)
    r.stop()
  }finally{
    if(before===undefined)delete globalThis.document
    else globalThis.document=before
  }
})
