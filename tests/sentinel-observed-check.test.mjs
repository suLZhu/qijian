import {test} from 'node:test'
import assert from 'node:assert/strict'
import {createAutonomousLockRuntime} from '../src/autonomousAppLock.mjs'
import {readLife,sentinelEvent,sentinelDue} from '../src/autonomyLife.mjs'
const id='assistant-yanweixi', start=1765152000000, minute=60000
function fixture({decision='{"action":"remind","message":"早点休息。"}',statePatch={},gatePatch={},afterRequest}={}){
  const bag=new Map(),storage={getItem:k=>bag.get(k)||null,setItem:(k,v)=>bag.set(k,v)}
  let now=start,state={assistantId:id,owners:[id],enabled:true,hasPin:true,accessibility:true,usageAccess:true,interactive:true,eligible:false,pkg:'private-unselected',label:'未授权私人应用',packages:['approved'],lockedUntil:0,...statePatch}
  const requests=[],published=[],applied=[]
  sentinelEvent(id,{type:'goodnight'},now,storage)
  const runtime=createAutonomousLockRuntime({
    clock:()=>now,storage:()=>storage,readState:async()=>state,lastUserAt:()=>start,
    sentinelWatching:()=>['watching','chaining'].includes(readLife(id,storage).sentinel.state)?id:false,
    sentinelCheckDue:()=>sentinelDue(id,now,storage),
    autonomyGate:()=>({allowed:true,messagesAllowed:true,...gatePatch}),
    onTickState:s=>{if(sentinelDue(id,now,storage)&&gatePatch.allowed!==false){const observed=typeof s?.interactive==='boolean';const r=sentinelEvent(id,{type:'check-due',observed},now,storage);return r.saved&&observed?[id]:[]}},
    requestDecision:async(a,ctx)=>{requests.push(ctx);afterRequest?.({storage,now,setState:v=>{state=v}});return decision},
    publish:async(a,d)=>published.push(d),apply:async d=>{applied.push(d);return true},
  })
  return {runtime,storage,requests,published,applied,advance:n=>{now+=n*minute},setState:s=>{state=s},read:()=>readLife(id,storage).sentinel}
}
test('到点实际读状态而非仅滑动时钟；未勾选应用不进请求且永不锁',async()=>{
  const f=fixture();f.advance(3);await f.runtime.tick()
  assert.equal(f.read().checks,1);assert.equal(f.read().lastCheckAt,start+3*minute)
  assert.equal(f.requests.length,1);assert.equal(f.requests[0].observationOnly,true)
  assert.ok(!JSON.stringify(f.requests).includes('未授权私人应用'));assert.equal(f.published.length,1);assert.equal(f.applied.length,0)
  f.advance(5);await f.runtime.tick();assert.equal(f.read().checks,2);assert.equal(f.published.length,1)
  f.advance(5);await f.runtime.tick();assert.equal(f.read().checks,3)
})
test('模型越权要求锁未勾选应用退成提醒，仍不锁',async()=>{
  const f=fixture({decision:'{"action":"lock","minutes":10,"message":"休息吧"}'})
  f.advance(3);await f.runtime.tick();assert.deepEqual(f.published,[{action:'remind',message:'休息吧'}]);assert.equal(f.applied.length,0)
})
test('读取失败不冒充真检查；恢复后下一轮是真读；旧时间不会冒充本晚',async()=>{
  const f=fixture();f.setState(null);f.advance(3);await f.runtime.tick()
  assert.equal(f.read().checks,0);assert.equal(f.read().lastCheckAt,0);assert.equal(f.requests.length,0)
  f.setState({interactive:true,assistantId:id});f.advance(5);await f.runtime.tick();assert.equal(f.read().checks,1)
})
test('用户停止或熄屏后不会投递已生成的提醒',async()=>{
  for(const afterRequest of [
    ({storage,now})=>sentinelEvent(id,{type:'stop'},now,storage),
    ({setState})=>setState({interactive:false,assistantId:id}),
  ]){
    const f=fixture({afterRequest});f.advance(3);await f.runtime.tick();assert.equal(f.published.length,0);assert.equal(f.applied.length,0)
  }
})
test('总开关关不读作已执行、不打模型',async()=>{
  const f=fixture({gatePatch:{allowed:false}});f.advance(3);await f.runtime.tick()
  assert.equal(f.read().checks,0);assert.equal(f.requests.length,0)
})
