import test from 'node:test'
import assert from 'node:assert/strict'
import {autonomousLockContext,createAutonomousLockRuntime,parseAutonomousDecision,canMountChatAppLock,normalizeChatAppLockArgs,requestsAutonomousUnlock} from '../src/autonomousAppLock.mjs'

const now=1765152000000
const before=now-121*60000
const good={enabled:true,assistantId:'a',pkg:'com.fixture.chosen',packages:['com.fixture.chosen','com.fixture.other'],label:'测试应用',session:'once',eligible:true,foregroundSince:now-2*60000,lockedUntil:0,hasPin:true,accessibility:true}

test('requires user opt-in, two hours of inactivity and eligible selected foreground use',()=>{
  assert.equal(autonomousLockContext(good,before,now).idleMinutes,121)
  assert.equal(autonomousLockContext(good,before,now).foregroundMinutes,2)
  for(const patch of [{enabled:false},{packages:[]},{pkg:'com.fixture.no'},{hasPin:false},{accessibility:false},{eligible:false},{session:''},{foregroundSince:now-20000},{lockedUntil:now+1}]){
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
      assert.equal(assistant,'a')
      assert.deepEqual(context,{app:'测试应用',idleMinutes:121,foregroundMinutes:2})
      requests++;return '{"action":"lock","minutes":20}'
    },
    apply:async spec=>{applied.push(spec);return true},
    publish:async(assistant,decision)=>{assert.equal(assistant,'a');assert.equal(decision.minutes,20);published++},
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
