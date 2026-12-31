import { afterEach as afterTestPage } from 'node:test'
import { clearRestoreCommittedForTests as simulatePageReload } from '../src/restoreWriteGate.mjs'
afterTestPage(simulatePageReload)
import assert from 'node:assert/strict'
import test from 'node:test'
import {
  createPulseRuntime,readPulse,parsePulseDecision,pulseStateForRestore,configurePulse,
  PULSE_CALL_COOLDOWN_MS,PULSE_STORAGE_PREFIX,
} from '../src/autonomyPulse.mjs'
import {dispatchPulseCall} from '../src/pulseCallDispatch.mjs'
import {ensureRandomWakeCard} from '../src/autonomyLife.mjs'
import {collectBackupLocal,localKeysForRestore,makeBackupEnvelope} from '../src/backups.mjs'
import {executeBackupRestore} from '../src/backupRestore.mjs'

const now=Date.parse('2026-12-06T12:00:00Z'), key=PULSE_STORAGE_PREFIX+'assistant-test', id='assistant-test'
function memory(){
  const rows=new Map()
  return {get length(){return rows.size},key:i=>[...rows.keys()][i],getItem:k=>rows.get(k)??null,
    setItem:(k,v)=>rows.set(k,String(v)),removeItem:k=>rows.delete(k)}
}
function seed(storage,patch={}){
  const {nextAt,...rest}=patch
  storage.setItem(key,JSON.stringify({...readPulse(id,storage),enabled:true,allowMessages:true,allowCalls:true,
    quietStart:'00:00',quietEnd:'00:00',scoredAt:now,drives:{missing:99,sharing:0,curiosity:0,moodSwing:0},...rest}))
  // 随机醒只认卡到期；nextAt 补丁表示卡到期时刻（过期太久不打电话）。
  ensureRandomWakeCard(id,{now:now-3600000,storage,legacyNextAt:nextAt??now-1,legacyEnabled:true,random:()=>0})
  const lifeKey='qijian.autonomyLife.v1.'+encodeURIComponent(id)
  const life=JSON.parse(storage.getItem(lifeKey))
  life.workflows.find(w=>w.id==='random-wake').nextWakeAt=nextAt??now-1
  storage.setItem(lifeKey,JSON.stringify(life))
}
const choice={actions:[{type:'message',text:'不要同轮重复触达'},{type:'call',number:'not-a-number',timeoutMs:450}]}

test('simulated call is opt-in, only offered to strong fresh missing pulses and cannot carry a destination',async()=>{
  for(const patch of [{allowCalls:false},{drives:{missing:89,sharing:0,curiosity:0,moodSwing:0}},{nextAt:now-240_000},{runId:'expired',leaseUntil:now-1},{}]){
    const storage=memory();seed(storage,patch)
    let calls=0
    const runtime=createPulseRuntime({storage,now:()=>now,decide:({eligible})=>{
      assert.equal(eligible.includes('call'),Object.keys(patch).length===0)
      return choice
    },apply:action=>{assert.deepEqual(action,{type:'call'});calls++;return true}})
    try{
      await runtime.tick(id,{timeZone:'UTC'})
      assert.equal(calls,Object.keys(patch).length===0?1:0)
      assert.equal(readPulse(id,storage).counts.call,calls)
    }finally{runtime.stop()}
  }
  assert.deepEqual(parsePulseDecision(choice),[{type:'call'}])
})

test('busy, quiet or unavailable foreground ringer either uses a silent nudge or does nothing',()=>{
  for(const [inputs,out,expected] of [
    [{},true,['ring']],
    [{interrupting:true},'quiet-message',['nudge']],
    [{quiet:true},'quiet-message',['nudge']],
    [{available:false},'quiet-message',['ring','nudge']],
    [{interrupting:true,canFallback:false},false,[]],
  ]){
    const actions=[]
    const result=dispatchPulseCall({quiet:false,interrupting:false,canFallback:true,...inputs,
      ring:()=>{actions.push('ring');return inputs.available!==false},
      nudge:()=>{actions.push('nudge');return true}})
    assert.equal(result,out);assert.deepEqual(actions,expected)
  }
})

test('entering quiet while decision is in flight blocks (Top1 真闸); failed attempts and nudges reserve an independent cooldown',async()=>{
  for(const allowMessages of [true,false]){
    let clock=now;const storage=memory()
    seed(storage,{allowMessages,quietStart:'12:01',quietEnd:'15:00',nextAt:now-1})
    // Start just before the quiet boundary and remain within the model lease.
    let seen=0
    clock+=58_000
    const runtime=createPulseRuntime({storage,now:()=>clock,decide:async({eligible})=>{
      assert(eligible.includes('call'));clock+=2_000;return choice
    },apply:(_action,ctx)=>{
      seen++;assert.fail('免打扰内不应 apply')
    }})
    try{
      assert.equal(await runtime.tick(id,{timeZone:'UTC'}),false)
      const state=readPulse(id,storage)
      assert.equal(seen,0)
      assert.equal(state.counts.call,0)
      assert.equal(state.counts.message,0)
    }finally{runtime.stop()}
  }
})

test('cooldown is backed up, restored lease is inert, and rescheduling does not catch up overdue calls',async()=>{
  const original=memory(), restored=memory()
  seed(original,{callCooldownUntil:now+PULSE_CALL_COOLDOWN_MS,runId:'old-run',leaseUntil:now+4000})
  const backup=makeBackupEnvelope('full',collectBackupLocal(original,'full'))
  await executeBackupRestore({storage:restored,local:localKeysForRestore(backup,'full'),
    applyIndexed:async()=>async()=>{},syncServer:async()=>{}})
  const restoredState=readPulse(id,restored)
  assert.equal(restoredState.allowCalls,true);assert.equal(restoredState.callCooldownUntil,now+PULSE_CALL_COOLDOWN_MS)
  assert.equal(restoredState.runId,'');assert.equal(restoredState.legacyNextAt,0)
  assert.equal(pulseStateForRestore(JSON.stringify({...restoredState,allowCalls:undefined})).allowCalls,false)
  simulatePageReload()
  let decisions=0
  const runtime=createPulseRuntime({storage:restored,now:()=>now,decide:ctx=>{
    decisions++;assert(!ctx.eligible.includes('call'));return choice
  },apply:()=>assert.fail('old call must not replay')})
  try{
    assert.equal(await runtime.tick(id,{timeZone:'UTC'}),false);assert.equal(decisions,0)
    seed(restored,{callCooldownUntil:restoredState.callCooldownUntil})
    assert.equal(await runtime.tick(id,{timeZone:'UTC'}),false);assert.equal(decisions,1)
    assert.equal(readPulse(id,restored).callCooldownUntil,restoredState.callCooldownUntil)
  }finally{runtime.stop()}
  assert.equal(configurePulse(id,{allowCalls:false},restored).allowCalls,false)
})

test('恢复提交待刷新窗口：脉冲配置写入被拒，刷新后恢复', async () => {
  const { markRestoreCommittedAwaitingReload } = await import('../src/restoreWriteGate.mjs')
  const storage = memory(); seed(storage)
  markRestoreCommittedAwaitingReload()
  try {
    configurePulse(id, { allowCalls: false }, storage)
    assert.equal(readPulse(id, storage).allowCalls, true)
  } finally { simulatePageReload() }
  assert.equal(configurePulse(id, { allowCalls: false }, storage).allowCalls, false)
})
