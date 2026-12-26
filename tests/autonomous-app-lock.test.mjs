import test from 'node:test'
import assert from 'node:assert/strict'
import {autonomousLockContext,createAutonomousLockRuntime,parseAutonomousDecision,canMountChatAppLock,normalizeChatAppLockArgs,requestsAutonomousUnlock} from '../src/autonomousAppLock.mjs'

const now=1765152000000
const before=now-121*60000
const good={enabled:true,assistantId:'assistant-yanweixi',owners:['assistant-yanweixi'],pkg:'com.fixture.chosen',packages:['com.fixture.chosen','com.fixture.other'],label:'测试应用',session:'once',eligible:true,foregroundSince:now-2*60000,lockedUntil:0,hasPin:true,accessibility:true}

test('requires user opt-in, two hours of inactivity and eligible selected foreground use',()=>{
  assert.equal(autonomousLockContext(good,before,now).idleMinutes,121)
  assert.equal(autonomousLockContext(good,before,now).foregroundMinutes,2)
  for(const patch of [{enabled:false},{packages:[]},{pkg:'com.fixture.no'},{hasPin:false},{accessibility:false},{eligible:false},{session:''},{foregroundSince:now-10000},{lockedUntil:now+1}]){
    assert.equal(autonomousLockContext({...good,...patch},before,now),null)
  }
  assert.equal(autonomousLockContext(good,now-119*60000,now),null)
  assert.equal(autonomousLockContext(good,0,now),null)
})

test('rejects unbounded, fuzzy or redirected decisions and gates release on direct requests',()=>{
  for(const minutes of [10,20,30])assert.equal(parseAutonomousDecision(JSON.stringify({action:'lock',minutes})).minutes,minutes)
  for(const decision of [{action:'lock',minutes:'30'},{action:'lock',minutes:31},{action:'lock',minutes:5},{action:'lock',minutes:10,pkg:'other'},{action:'remind',message:''},{action:'unlock'}]){
    assert.equal(parseAutonomousDecision(JSON.stringify(decision)),null)
  }
  assert.equal(requestsAutonomousUnlock('能不能帮我解锁'),true)
  assert.equal(requestsAutonomousUnlock('解锁微信'),true)
  assert.equal(requestsAutonomousUnlock('不要帮我解锁'),false)
  assert.equal(requestsAutonomousUnlock('请问怎么解锁？'),false)
  assert.equal(requestsAutonomousUnlock('你还在吗'),false)
})

test('sends only the eligible app and durations; only one intervention per quiet period',async()=>{
  const bag=new Map()
  const state={getItem:key=>bag.get(key),setItem:(key,value)=>bag.set(key,value)}
  let requests=0,published=0
  const applied=[]
  const args={
    clock:()=>now,storage:()=>state,readState:async()=>good,lastUserAt:()=>before,
    requestDecision:async(assistant,context)=>{
      assert.equal(assistant,'assistant-yanweixi')
      assert.deepEqual(context,{app:'测试应用',idleMinutes:121,foregroundMinutes:2})
      requests++;return '{"action":"lock","minutes":20}'
    },
    apply:async spec=>{applied.push(spec);return true},
    publish:async(assistant,decision)=>{assert.equal(assistant,'assistant-yanweixi');assert.equal(decision.minutes,20);published++},
  }
  const runtime=createAutonomousLockRuntime(args)
  await Promise.all([runtime.tick(),runtime.tick()])
  await createAutonomousLockRuntime(args).tick()
  assert.equal(requests,1)
  assert.equal(applied.length,1)
  assert.equal(applied[0].pkg,good.pkg)
  assert.equal(published,1)
})

test('repolls state and user activity after inference, never locks a different session or on timeouts',async()=>{
  for(const change of ['new-chat','app-switch','revoked','timeout','offline','bad-duration']){
    let last=before, state=good, time=now, writes=0
    const runtime=createAutonomousLockRuntime({
      clock:()=>time,storage:()=>undefined, readState:async()=>state,lastUserAt:()=>last,
      requestDecision:async()=>{
        if(change==='new-chat')last=now
        if(change==='app-switch')state={...good,session:'new'}
        if(change==='revoked')state={...good,enabled:false}
        if(change==='offline')throw Error('network unavailable')
        if(change==='timeout')time+=21000
        if(change==='bad-duration')return '{"action":"lock","minutes":60}'
        return '{"action":"lock","minutes":10}'
      },
      apply:async()=>{writes++;return true},
    })
    await runtime.tick()
    assert.equal(writes,0,change)
  }
})

test('chat app lock is mounted by device consent and assistant ownership, not text',()=>{
  const state={...good,usageAccess:true}
  assert.equal(canMountChatAppLock(state,'assistant-yanweixi'),true)
  assert.equal(canMountChatAppLock(state,'assistant-yanshuo'),false) // 言朔仅解锁，不能锁定
  for(const patch of [{enabled:false},{packages:[]},{hasPin:false},{accessibility:false},{usageAccess:false}]){
    assert.equal(canMountChatAppLock({...state,...patch},'assistant-yanweixi'),false)
  }
  assert.deepEqual(normalizeChatAppLockArgs({app:' 抖音 ',minutes:10,message:'说了睡觉还刷？',emotion:'妒意'}),{app:'抖音',minutes:10,message:'说了睡觉还刷？',emotion:'妒意',reason:''})
  for(const args of [{app:'',minutes:10},{app:'抖音',minutes:60},{app:'抖音',minutes:'10'},{app:'抖音',minutes:10,assistantId:'other'}]){
    assert.equal(normalizeChatAppLockArgs(args),null)
  }
})

test('duty 身份对齐：言朔规则不由晏未晞执法，言朔查岗只提醒不上锁',async()=>{
  const {appLockToolSchemas,lockPackagesFor}=await import('../src/autonomousAppLock.mjs')
  // status 工具 schema 与挂载同源
  assert.deepEqual(appLockToolSchemas({canLock:true,canQuery:true,canUnlock:true}).map(t=>t.function.name),
    ['autonomous_app_lock','autonomous_app_lock_status','autonomous_app_unlock'])
  const dual={...good,assistantId:'assistant-yanshuo',owners:['assistant-yanweixi','assistant-yanshuo'],
    packages:['com.fixture.chosen'],packagesByOwner:{'assistant-yanweixi':['com.fixture.other'],'assistant-yanshuo':['com.fixture.chosen']}}
  assert.deepEqual(lockPackagesFor(dual,'assistant-yanweixi'),['com.fixture.other'])
  // pkg 只在言朔名单、晏未晞在查岗：duty=晏未晞但名单不含 pkg，不借言朔名单执法
  let requests=0
  const runtime=createAutonomousLockRuntime({
    clock:()=>now,storage:()=>undefined,readState:async()=>dual,lastUserAt:()=>before,
    sentinelWatching:()=>'assistant-yanweixi',
    requestDecision:async()=>{requests++;return '{"action":"lock","minutes":10}'},
    apply:async()=>{throw Error('不应执法')},
  })
  await runtime.tick();assert.equal(requests,0)
  // 言朔查岗、pkg 在他名单：决定 lock 也只降级提醒，不上锁
  const published=[]
  const runtime2=createAutonomousLockRuntime({
    clock:()=>now,storage:()=>undefined,readState:async()=>dual,lastUserAt:()=>before,
    sentinelWatching:()=>'assistant-yanshuo',
    requestDecision:async(id)=>{assert.equal(id,'assistant-yanshuo');return '{"action":"lock","minutes":10,"message":"先别刷了"}'},
    apply:async()=>{throw Error('言朔不能上锁')},
    publish:async(id,decision)=>published.push([id,decision]),
  })
  await runtime2.tick()
  assert.deepEqual(published,[['assistant-yanshuo',{action:'remind',message:'先别刷了'}]])
  // canMount 看本人名单+本人开启
  assert.equal(canMountChatAppLock({...dual,usageAccess:true},'assistant-yanweixi'),true)
  assert.equal(canMountChatAppLock({...dual,usageAccess:true,owners:['assistant-yanshuo']},'assistant-yanweixi'),false)
  assert.equal(canMountChatAppLock({...dual,usageAccess:true,packagesByOwner:{'assistant-yanweixi':[]}},'assistant-yanweixi'),false)
})
