import assert from 'node:assert/strict'
import test from 'node:test'
import {configurePulse,readPulse,pulseNextWakeAt,parsePulseDecision,PULSE_STORAGE_PREFIX} from '../src/autonomyPulse.mjs'
import {createLifeWorkflow,claimLifeWorkflow,finishLifeWorkflow,listLifeWorkflows,listLifeExecutions,recordLifeExecution,lifeStateForRestore,readLife,ensureRandomWakeCard} from '../src/autonomyLife.mjs'
const store=()=>{const data=new Map();return {getItem:k=>data.get(k)??null,setItem:(k,v)=>data.set(k,String(v))}}
const now=Date.parse('2026-12-22T13:00:00Z')
const min=60000

test('一次性自删工作流保留独立完整执行记录；恢复只保记录不复跑',()=>{
  const storage=store()
  const w=createLifeWorkflow('A',{name:'逛花园',trigger:{type:'once'},nextWakeInMinutes:5,deleteAfterRun:true},now,storage)
  assert.ok(claimLifeWorkflow('A',w.id,now+5*min,storage))
  assert.equal(finishLifeWorkflow('A',w.id,{summary:'回了朋友的帖子、读了两份漂流瓶、看见新通知',toolCalls:8},now+6*min,storage).deleted,true)
  assert.equal(listLifeWorkflows('A',storage).length,0)
  const rows=listLifeExecutions('A',storage)
  assert.deepEqual(rows.map(r=>r.status),['created','triggered','delivered'])
  assert.equal(rows[2].id,w.id);assert.equal(rows[2].name,'逛花园')
  assert.equal(rows[2].toolCalls,8)
  assert.match(rows[2].summary,/漂流瓶/)
  const restored=lifeStateForRestore(JSON.stringify(readLife('A',storage)),now+60*min)
  assert.deepEqual(restored.executions,rows)
  assert.equal(restored.workflows.length,0)
  assert.deepEqual(listLifeExecutions('B',storage),[])
})
test('独立执行账本按助手隔离并只保留最近100条',()=>{
  const storage=store()
  for(let i=0;i<105;i++)assert.ok(recordLifeExecution('A',{source:'pulse',status:'silent',id:String(i)},now+i,storage))
  recordLifeExecution('B',{source:'sentinel',status:'failed'},now,storage)
  assert.equal(listLifeExecutions('A',storage).length,100)
  assert.equal(listLifeExecutions('A',storage)[0].id,'5')
  assert.equal(listLifeExecutions('B',storage).length,1)
})
test('旧脉冲动作不再截断正常多段消息',()=>{
  const text='我在花园里碰到一个朋友，聊了很多。'.repeat(16)+'\n\n回来的路上还看了看天气。'
  const parsed=parsePulseDecision({actions:[{type:'message',text}]})
  assert.equal(parsed[0].text,text)
})
test('后台唤醒时间考虑总开关、免打扰与每日上限，不用过期时刻重排死循环',()=>{
  const storage=store(), opts={now,timeZone:'UTC',storage}
  configurePulse('A',{enabled:true,allowMessages:true},storage)
  ensureRandomWakeCard('A',{now:now-3600000,storage,legacyNextAt:now-1000,legacyEnabled:true,random:()=>0})
  assert.equal(pulseNextWakeAt('A',opts),now-1000)
  storage.setItem(PULSE_STORAGE_PREFIX+'A',JSON.stringify({...readPulse('A',storage),quietStart:'12:00',quietEnd:'14:00',quietConfigured:true}))
  const quietWake=pulseNextWakeAt('A',opts)
  assert.ok(quietWake>=now+60*min&&quietWake<now+85*min,'安静结束补跑随机错开0–24分钟')
  storage.setItem(PULSE_STORAGE_PREFIX+'A',JSON.stringify({...readPulse('A',storage),quietStart:'00:00',quietEnd:'00:00',dailyMessageCap:1,day:'2026-12-22',counts:{message:1}}))
  assert.equal(pulseNextWakeAt('A',opts),now+11*60*min)
  configurePulse('A',{dailyMessageCap:0},storage)
  assert.equal(pulseNextWakeAt('A',opts),0)
  configurePulse('A',{enabled:false},storage)
  assert.equal(pulseNextWakeAt('A',opts),0)
})
