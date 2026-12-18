import assert from 'node:assert/strict'
import test from 'node:test'
import {
  createPulseRuntime,readPulse,configurePulse,relievePulse,scorePulse,parsePulseDecision,pulseActivityCounts,pulseMessageTooSoon,pulseQuietUntil,
  PULSE_STORAGE_PREFIX,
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
  r.stop()
})

test('quiet range crosses midnight in configured time zone and never calls model',async()=>{
  const storage=store(), morning=Date.parse('2026-12-05T18:00:00Z') // 02:00 Shanghai
  ready(storage,morning)
  configurePulse('A',{quietStart:'23:00',quietEnd:'08:00'},storage)
  seed(storage,'A',{nextAt:morning,scoredAt:morning})
  surge(storage,{missing:100,sharing:100})
  const r=createPulseRuntime({storage,now:()=>morning,random:()=>0.5,decide:()=>assert.fail('quiet LLM'),apply:()=>assert.fail('effect')})
  assert.equal(await r.tick('A',{timeZone:'Asia/Shanghai'}),false)
  const p=readPulse('A',storage)
  assert.equal(p.trace[0].kind,'quiet')
  assert.equal(p.nextAt,morning+180*MIN)
  assert.deepEqual([p.windowStart,p.windowEnd],[morning+120*MIN,morning+240*MIN])
  assert.equal(p.drives.missing,100)
  assert.deepEqual(p.counts,{status:0,game:0,message:0,call:0})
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

test('a zero-drive wake can send, even with old cooldown and after an earlier message today',async()=>{
  const storage=store();let now=noon,called=0,applied=0
  ready(storage);configurePulse('A',{allowMessages:true},storage)
  seed(storage,'A',{cooldownUntil:noon+3*HOUR,day:'2026-12-05',counts:{status:4,moment:2,game:1,message:1,call:0}})
  const r=createPulseRuntime({storage,now:()=>now,random:()=>0,decide:ctx=>{
    ++called
    assert(ctx.drives[ctx.dominant]<80)
    assert.deepEqual(ctx.eligible,['status','game','message'])
    now+=5_000
    return {actions:[{type:'message',text:'突然想起上次那个梗'}]}
  },apply:()=>{++applied;return true}})
  assert.equal(await r.tick('A',env),true)
  assert.equal(called,1);assert.equal(applied,1)
  const p=readPulse('A',storage)
  assert.equal(p.trace[0].kind,'action')
  assert.equal(p.counts.message,2)
  assert.equal(p.nextAt,now+35*MIN)
  assert(!JSON.stringify(p.trace).includes('上次那个梗'))
  r.stop()
})

test('completed chat lowers drives, cancels the old decision and pushes next wake out',async()=>{
  const storage=store(),t=noon+MIN;ready(storage,t)
  surge(storage,{missing:98,sharing:86,curiosity:81})
  const p=relievePulse('A',{id:'msg1',now:noon,random:()=>0},storage)
  assert.deepEqual(p.drives,{missing:48,sharing:41,curiosity:81,moodSwing:0})
  assert.equal('cooldownUntil' in p,false,'死字段已删')
  assert.equal(p.nextAt,noon+35*MIN,'聊完推迟下一次随机唤醒至少35分钟')
  assert.deepEqual(relievePulse('A',{id:'msg1',now:t},storage),p)
  const r=createPulseRuntime({storage,now:()=>t,random:()=>0,decide:()=>({actions:[]}),apply:()=>assert.fail('effect')})
  assert.equal(await r.tick('A',env),false)
  assert.equal(readPulse('A',storage).trace[0].kind,'relief','nextAt已推迟，未到期不唤醒')
  r.stop()
})

test('legacy built-in quiet window is not a user preference; an explicitly saved window still applies',()=>{
  const storage=store()
  seed(storage,'A',{quietStart:'23:00',quietEnd:'08:00'})
  assert.equal(readPulse('A',storage).quietEnd,'00:00')
  configurePulse('A',{quietStart:'23:00',quietEnd:'08:00'},storage)
  assert.equal(readPulse('A',storage).quietEnd,'08:00')
})

test('decision parser permits only eligible structured actions and strips injected fields and controls',()=>{
  const r=parsePulseDecision('```json\n{"actions":[{"type":"status","label":"窗边","thought":"静静听雨","memoryUpdate":"fabricate"},{"type":"message","text":"do not send"},{"type":"moment","text":"听雨","visibility":"external"},{"type":"game","text":"来两局"}]}\n```',['status','game'])
  assert.deepEqual(r,[{type:'status',label:'窗边',thought:'静静听雨'},{type:'game',text:'来两局'}])
  assert.deepEqual(parsePulseDecision({actions:[{type:'game',text:'abc\x00\u202Edef'},{type:'game',text:'duplicate'}]},['game']),[{type:'game',text:'abc def'}])
  assert.deepEqual(parsePulseDecision('malformed'),[])
  assert.deepEqual(parsePulseDecision('x'.repeat(5000)),[])
})

test('message permission is still enforced; activity counts have no ordinary daily cap',async()=>{
  const storage=store();ready(storage)
  seed(storage,'A',{day:'2026-12-05',counts:{status:4,moment:2,game:1,message:3,call:0}})
  let current=noon,decisions=0
  const r=createPulseRuntime({storage,now:()=>current,random:()=>0,decide:({eligible})=>{
    ++decisions
    assert.equal(eligible.includes('message'),decisions>1)
    return {actions:[{type:'message',text:'想跟你说件小事。'}]}
  },apply:()=>true})
  assert.equal(await r.tick('A',env),false)
  configurePulse('A',{allowMessages:true},storage)
  current+=35*MIN
  assert.equal(await r.tick('A',env),true)
  assert.equal(decisions,2)
  assert.equal(pulseActivityCounts(readPulse('A',storage),'UTC',current).message,4)
  assert.deepEqual(pulseActivityCounts(readPulse('A',storage),'UTC',current+24*HOUR),{status:0,game:0,message:0,call:0})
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

test('proactive messages carry no mood label',()=>{
  const parse=(type,mood)=>parsePulseDecision({actions:[{type,text:'想到件小事',mood}]})
  assert.deepEqual(parse('message','关心'),[{type:'message',text:'想到件小事'}])
  assert.deepEqual(parse('game','关心'),[{type:'game',text:'想到件小事'}])
})
test('message hard gate: under 30 minutes since last user message is too soon',()=>{
  assert.equal(pulseMessageTooSoon(noon,noon+29*MIN),true)
  assert.equal(pulseMessageTooSoon(noon,noon+30*MIN),false)
  assert.equal(pulseMessageTooSoon(0,noon),false)
})
test('pulseQuietUntil returns quiet end or 0',()=>{
  const storage=store();configurePulse('A',{enabled:true,quietStart:'23:00',quietEnd:'08:00'},storage)
  const state=readPulse('A',storage)
  assert.equal(pulseQuietUntil(state,Date.parse('2026-12-05T12:00:00Z'),'UTC'),0)
  assert.equal(pulseQuietUntil(state,Date.parse('2026-12-05T23:30:00Z'),'UTC'),
    Date.parse('2026-12-05T23:30:00Z')+8.5*HOUR)
})
