import test from 'node:test'
import assert from 'node:assert/strict'
import {peekCheckpoint,ackCheckpoint,detectGoodnight,detectStopCheck,sentinelEvent,claimSentinelDuty,proactiveGate,recordProactiveSent,recordTrace,wakeReason,isNeverLockApp,readLife,LIFE_STORAGE_PREFIX} from '../src/autonomyLife.mjs'

const store=()=>{const m=new Map();return{getItem:k=>m.get(k)??null,setItem:(k,v)=>m.set(k,v)}}
const T=Date.parse('2026-12-13T22:00:00+08:00')

test('存量检查点（旧轨未迁兜底）：到点带理由、确认后清空，写入口已删',()=>{
  const s=store()
  // 旧 checkpoint 只作未迁兜底执行，不再有新建入口；种子直写存量形态。
  s.setItem(LIFE_STORAGE_PREFIX+'a',JSON.stringify({...readLife('a',s),
    checkpoint:{goal:'早上查天气',state:'他刚睡',stopCondition:'确认息屏',wakeAt:T+480*60000,reason:'早上提醒穿衣',setAt:T,pausedMs:0,failures:0}}))
  assert.equal(peekCheckpoint('a',T+479*60000,s),null)
  const due=peekCheckpoint('a',T+480*60000,s)
  assert.equal(due.goal,'早上查天气')
  assert.equal(ackCheckpoint('a',due,s),true)
  assert.equal(readLife('a',s).checkpoint,null)
})

test('晚安查岗连锁：刷抖音锁、换小说再查间隔缩短、回来解除',()=>{
  const s=store()
  assert.equal(detectGoodnight('晚安，我睡觉了'),true)
  assert.equal(detectStopCheck('今晚别查我'),true)
  let r=sentinelEvent('a',{type:'goodnight'},T,s)
  assert.equal(r.life.sentinel.state,'watching')
  r=sentinelEvent('a',{type:'foreground',label:'抖音',pkg:'com.ss.android.ugc.aweme',random:0},T+2*60000,s)
  assert.equal(r.action,'lock'); assert.equal(r.life.sentinel.checks,1)
  const firstGap=r.life.sentinel.nextCheckAt-(T+2*60000)
  r=sentinelEvent('a',{type:'foreground',label:'小说',pkg:'com.example.novel',random:0},T+7*60000,s)
  assert.equal(r.action,'lock'); assert.equal(r.life.sentinel.checks,2)
  assert.ok(r.life.sentinel.nextCheckAt-(T+7*60000)<firstGap,'连锁间隔缩短')
  assert.ok(r.life.drives.jealousy>0&&r.life.drives.control>0)
  r=sentinelEvent('a',{type:'user-return'},T+10*60000,s)
  assert.equal(r.action,'resolved'); assert.equal(r.life.sentinel.state,'resolved')
})

test('确认睡了停发解锁，早上天气；紧急应用不锁；别查立即停',()=>{
  const s=store()
  sentinelEvent('a',{type:'goodnight'},T,s)
  assert.equal(sentinelEvent('a',{type:'foreground',label:'电话',pkg:'com.android.dialer'},T+60000,s).action,null)
  assert.equal(isNeverLockApp('支付宝','com.eg.android.AlipayGphone'),true)
  let r=sentinelEvent('a',{type:'screen-off-no-use'},T+30*60000,s)
  assert.equal(r.action,'unlock-goodnight'); assert.equal(r.life.sentinel.state,'sleeping')
  r=sentinelEvent('a',{type:'morning'},T+9*3600000,s)
  assert.equal(r.action,'morning')
  sentinelEvent('a',{type:'goodnight'},T+10*3600000,s)
  r=sentinelEvent('a',{type:'stop'},T+10*3600000+60000,s)
  assert.equal(r.life.sentinel.state,'daily'); assert.equal(r.life.sentinel.stoppedByUser,true)
})

test('双助手协调只一位查岗；主动五条未回暂停、回应解除',()=>{
  const s=store()
  sentinelEvent('a',{type:'goodnight'},T,s); sentinelEvent('b',{type:'goodnight'},T+60000,s)
  assert.equal(claimSentinelDuty(['a','b'],T+120000,s),'a')
  for(let i=0;i<5;i++)recordProactiveSent('a',T+i*60000,s)
  assert.equal(proactiveGate('a',T+5*60000,s).allowed,false)
  sentinelEvent('a',{type:'user-return'},T+6*60000,s) // 回复清未回（recordUserReply 已删）
  assert.equal(proactiveGate('a',T+6*60000,s).allowed,true)
})

test('探索痕迹回流与醒来理由',()=>{
  const s=store()
  recordTrace('a',{kind:'forum',text:'在论坛发了帖，有人回了'},T,s)
  const reason=wakeReason('a',{dominant:'curiosity',sinceMinutes:90,checkpoint:{reason:'去看帖子回复',goal:'探索论坛'}},s)
  assert.match(reason,/自己定的闹钟/); assert.match(reason,/论坛发了帖/); assert.match(reason,/好奇/)
})

test('旧写入口整删：checkpoint/routine/listAlarms 等不再导出',async()=>{
  const mod=await import('../src/autonomyLife.mjs')
  for(const name of ['setCheckpoint','dueCheckpoint','consumeCheckpoint','addRoutine','updateRoutine','listAlarms','cancelAlarm','setSentinelCheck','recordUserReply','IDEA_PERMISSION'])
    assert.equal(name in mod,false,name+' 应已整删')
})
