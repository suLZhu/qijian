import test from 'node:test'
import assert from 'node:assert/strict'
import {setCheckpoint,dueCheckpoint,consumeCheckpoint,detectGoodnight,detectStopCheck,sentinelEvent,claimSentinelDuty,proactiveGate,recordProactiveSent,recordUserReply,recordTrace,wakeReason,isNeverLockApp,readLife,listAlarms,cancelAlarm,addRoutine,setSentinelCheck,updateRoutine} from '../src/autonomyLife.mjs'

const store=()=>{const m=new Map();return{getItem:k=>m.get(k)??null,setItem:(k,v)=>m.set(k,v)}}
const T=Date.parse('2026-12-13T22:00:00+08:00')

test('自定闹钟检查点：睡前定、到点带理由醒、消费后清空',()=>{
  const s=store()
  const cp=setCheckpoint('a',{goal:'早上查天气',state:'他刚睡',stopCondition:'确认息屏',wakeInMinutes:480,reason:'早上提醒穿衣'},T,s)
  assert.equal(cp.reason,'早上提醒穿衣')
  assert.equal(dueCheckpoint('a',T+479*60000,s),null)
  assert.equal(dueCheckpoint('a',T+480*60000,s).goal,'早上查天气')
  assert.equal(consumeCheckpoint('a',T+480*60000,s).reason,'早上提醒穿衣')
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
  recordUserReply('a',T+6*60000,s)
  assert.equal(proactiveGate('a',T+6*60000,s).allowed,true)
})

test('探索痕迹回流与醒来理由',()=>{
  const s=store()
  recordTrace('a',{kind:'forum',text:'在论坛发了帖，有人回了'},T,s)
  const reason=wakeReason('a',{dominant:'curiosity',sinceMinutes:90,checkpoint:{reason:'去看帖子回复',goal:'探索论坛'}},s)
  assert.match(reason,/自己定的闹钟/); assert.match(reason,/论坛发了帖/); assert.match(reason,/好奇/)
})

test('闹钟可见可查可取消：检查点+每日定时都在列表里',()=>{
  const s=store()
  setCheckpoint('a',{goal:'早上查天气',wakeInMinutes:480,reason:'提醒穿衣'},T,s)
  addRoutine('a',{id:'r1',name:'论坛探索',instruction:'去论坛逛逛',time:'10:00',days:[]},s)
  const rows=listAlarms('a',T,s)
  assert.equal(rows.length,2)
  assert.ok(rows.some(r=>r.kind==='checkpoint'&&r.reason==='提醒穿衣'&&r.wakeAt===T+480*60000))
  assert.ok(rows.some(r=>r.kind==='routine'&&r.time==='10:00'&&r.wakeAt>0))
  assert.equal(cancelAlarm('a','checkpoint','checkpoint',s),true)
  assert.equal(cancelAlarm('a','routine','r1',s),true)
  assert.equal(listAlarms('a',T,s).length,0)
  assert.equal(cancelAlarm('a','routine','r1',s),false)
})

test('用户自己设定：哨兵可新建、每日定时可编辑、取消清理',()=>{
  const s=store()
  setSentinelCheck('a',30,T,s)
  addRoutine('a',{id:'r2',name:'天气',instruction:'查天气',time:'08:00',days:[1,2]},s)
  updateRoutine('a','r2',{name:'早上天气',instruction:'查天气提醒穿衣',time:'07:30',days:[]},s)
  const rows=listAlarms('a',T,s)
  assert.ok(rows.some(r=>r.kind==='sentinel'&&r.wakeAt===T+30*60000))
  assert.ok(rows.some(r=>r.kind==='routine'&&r.time==='07:30'&&r.name==='早上天气'))
  cancelAlarm('a','sentinel','sentinel',s);cancelAlarm('a','routine','r2',s)
  assert.equal(listAlarms('a',T,s).length,0)
})
