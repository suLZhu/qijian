import test from 'node:test'
import assert from 'node:assert/strict'
import {createLifeWorkflow,claimLifeWorkflow,finishLifeWorkflow,recoverExpiredWorkflowClaims,dueLifeWorkflows,readLife,ensureRandomWakeCard,listLifeExecutions,setLifeWorkflowPaused,migrateLegacyPlanNote,writePlanNote,lifeStateForRestore} from '../src/autonomyLife.mjs'
import {pulseNextWakeAt,PULSE_STORAGE_PREFIX,createPulseRuntime,configurePulse} from '../src/autonomyPulse.mjs'
function store(){const m=new Map();return {fail:false,getItem:k=>m.get(k)||null,setItem(k,v){if(this.fail)throw Error('storage failure');m.set(k,v)},removeItem:k=>m.delete(k)}}
const t=Date.parse('2026-12-26T08:00:00+08:00')
function setup(s){return createLifeWorkflow('a',{id:'probe',name:'probe',trigger:{type:'once'},steps:[{text:'test'}],nextWakeAt:t-1000},t-60000,s)}
test('持久聊天已存在：结算写失败后只补结，不重新认领',()=>{
 const s=store(),w=setup(s),c=claimLifeWorkflow('a',w.id,t,s,{requireReceipt:true})
 s.fail=true;assert.equal(finishLifeWorkflow('a',w.id,{summary:'已投递',claimToken:c.claimToken},t+1,s),null);s.fail=false
 assert.deepEqual(dueLifeWorkflows('a',c.claimExpiresAt+600000,s,{durableReceipt:()=>({summary:'已投递'})}),[])
 assert.equal(readLife('a',s).workflows[0].runs.at(-1).summary,'已投递')
 assert.equal(claimLifeWorkflow('a',w.id,c.claimExpiresAt+600000,s),null)
})
test('结果不明的中断不自动重放工具',()=>{
 const s=store(),w=setup(s),c=claimLifeWorkflow('a',w.id,t,s,{requireReceipt:true})
 recoverExpiredWorkflowClaims('a',c.claimExpiresAt+1,s)
 assert.equal(readLife('a',s).workflows[0].paused,true)
 assert.deepEqual(dueLifeWorkflows('a',c.claimExpiresAt+600000,s),[])
})
test('运行中暂停撤销认领；恢复之后旧结果也不能污染新运行',()=>{
 const s=store(),w=setup(s),c=claimLifeWorkflow('a',w.id,t,s,{requireReceipt:true})
 assert.ok(setLifeWorkflowPaused('a',w.id,true,t+1,s))
 assert.equal(finishLifeWorkflow('a',w.id,{summary:'迟到',claimToken:c.claimToken},t+2,s),null)
 assert.equal(listLifeExecutions('a',s).at(-1).status,'cancelled')
 assert.ok(setLifeWorkflowPaused('a',w.id,false,t+3,s))
 assert.equal(finishLifeWorkflow('a',w.id,{summary:'迟到',claimToken:c.claimToken},t+4,s),null)
})
test('试运行不刷掉正式失败次数，下一次正式失败仍连续累计',()=>{
 const s=store(),w=setup(s),c=claimLifeWorkflow('a',w.id,t,s)
 let f=finishLifeWorkflow('a',w.id,{summary:'error',failed:true,claimToken:c.claimToken},t+1,s)
 finishLifeWorkflow('a',w.id,{summary:'trial',trial:true},t+2,s)
 assert.equal(readLife('a',s).workflows[0].failureStreak,1)
 const c2=claimLifeWorkflow('a',w.id,f.nextWakeAt,s)
 f=finishLifeWorkflow('a',w.id,{summary:'error',failed:true,claimToken:c2.claimToken},f.nextWakeAt+1,s)
 assert.equal(f.failureStreak,2)
})
test('清空计划便签是有效写入，不自动复活旧版内容',()=>{
 const s=store();s.setItem('ai-home.local.proactive',JSON.stringify({a:{plan_note:'旧计划'}}))
 assert.equal(migrateLegacyPlanNote('a',s).text,'旧计划')
 writePlanNote('a','',t,s);assert.equal(migrateLegacyPlanNote('a',s).text,'')
})
test('随机醒在安静结束前后坚持同一错峰唤醒时刻',()=>{
 const s=store(),times=[]
 for(const id of ['assistant-yanweixi','assistant-yanshuo']){
  s.setItem(PULSE_STORAGE_PREFIX+encodeURIComponent(id),JSON.stringify({enabled:true,quietStart:'23:00',quietEnd:'08:00'}))
  ensureRandomWakeCard(id,{now:t-86400000,legacyNextAt:t-3600000,storage:s})
  const opts={timeZone:'Asia/Shanghai',storage:s}
  const before=pulseNextWakeAt(id,{...opts,now:t-60000})
  const after=pulseNextWakeAt(id,{...opts,now:t})
  assert.equal(after,before);times.push(after)
 }
 assert.notEqual(times[0],times[1])
})
test('随机选择沉默仅记录 silent，不冒充投递',()=>{
 const s=store(),w=ensureRandomWakeCard('a',{now:t-120000,legacyNextAt:t-1000,storage:s}),c=claimLifeWorkflow('a',w.id,t,s)
 finishLifeWorkflow('a',w.id,{summary:'选择沉默',status:'silent',claimToken:c.claimToken},t+1,s)
 assert.equal(listLifeExecutions('a',s).at(-1).status,'silent')
 assert.ok(readLife('a',s).workflows[0].nextWakeAt>t)
})

test('已开始投递时总开关关闭，仍等实际落盘回执再结算',async()=>{
 const s=store(),id='a'
 configurePulse(id,{enabled:true,quietStart:'00:00',quietEnd:'00:00'},s)
 ensureRandomWakeCard(id,{now:t-120000,legacyNextAt:t-1000,storage:s})
 let final
 const rt=createPulseRuntime({storage:s,now:()=>t,decide:()=>({actions:[{type:'message',text:'真实投递'}]}),apply:async()=>{
  configurePulse(id,{enabled:false},s)
  await new Promise(resolve=>setTimeout(resolve,20))
  return true
 },settled:r=>{final=r}})
 assert.equal(await rt.tick(id,{timeZone:'Asia/Shanghai'},{background:true,pulseDue:true}),true)
 assert.equal(final.applied,true)
 rt.stop()
})
test('恢复备份时未确认的执行保留卡片但不重放',()=>{
 const s=store(),w=setup(s);claimLifeWorkflow('a',w.id,t,s,{requireReceipt:true})
 const restored=lifeStateForRestore(readLife('a',s),t+600000)
 assert.equal(restored.workflows[0].paused,true)
 assert.equal(restored.workflows[0].claimToken,'')
 assert.equal(restored.executions.at(-1).status,'cancelled')
})
