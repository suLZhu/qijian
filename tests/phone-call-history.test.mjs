import {test} from 'node:test'
import assert from 'node:assert/strict'
import {activePhoneCall,makePhoneCall,phoneCallDuration,readPhoneCallHistory,savePhoneCall,transitionPhoneCall} from '../src/phoneCallHistory.mjs'

const storage=()=>{const map=new Map();return {getItem:key=>map.get(key)??null,setItem:(key,value)=>map.set(key,value)}}
const incoming=(assistantId='assistant-a')=>makePhoneCall({id:'incoming',assistantId,direction:'incoming',timeoutMs:30000},1000)

test('拒接、超时、来电许可等待失败：记录结果且不误算时长',()=>{
  const call=incoming()
  assert.equal(activePhoneCall(call),true)
  assert.equal(transitionPhoneCall(call,'accept',2000).state,'ringing','没有绑定会话不接受')
  assert.equal(transitionPhoneCall(call,'dismiss',2000).state,'declined')
  assert.equal(transitionPhoneCall(call,'timeout',30999).state,'ringing')
  assert.equal(transitionPhoneCall(call,'timeout',31500).endedAt,31000)
  assert.equal(transitionPhoneCall(call,'accept',31000,'late').state,'missed')
  const accepted=transitionPhoneCall(call,'accept',2000,'target-conversation')
  assert.equal(accepted.state,'connecting')
  assert.equal(accepted.conversationId,'target-conversation')
  const failed=transitionPhoneCall(accepted,'error',9000)
  assert.equal(failed.state,'failed')
  assert.equal(phoneCallDuration(failed),0)
})

test('开始录音才计通话时长，结束状态幂等，按助手分区保存',()=>{
  const store=storage()
  const first=incoming()
  const accepted=transitionPhoneCall(first,'accept',2000,'c1')
  const connected=transitionPhoneCall(accepted,'connected',4500)
  const ended=transitionPhoneCall(connected,'dismiss',10499)
  assert.equal(ended.state,'completed')
  assert.equal(phoneCallDuration(ended),5)
  assert.strictEqual(transitionPhoneCall(ended,'error',20000),ended)
  const cancelled=transitionPhoneCall(makePhoneCall({assistantId:'assistant-a',id:'out',direction:'outgoing',conversationId:'c2'},11000),'dismiss',14000)
  assert.ok(savePhoneCall(first,store))
  assert.ok(savePhoneCall(ended,store))
  assert.ok(savePhoneCall(cancelled,store))
  assert.ok(savePhoneCall(incoming('assistant-b'),store))
  assert.deepEqual(readPhoneCallHistory('assistant-a',{storage:store}).map(c=>c.state),['cancelled','completed'])
  assert.deepEqual(readPhoneCallHistory('assistant-b',{storage:store,now:2000}).map(c=>c.state),['missed'])
})

test('进程重开不自动恢复录音，时长停留在最后一次落盘的时间点',()=>{
  const store=storage()
  const call=makePhoneCall({assistantId:'assistant-a',conversationId:'current',id:'out',direction:'outgoing'},1000)
  let connected=transitionPhoneCall(call,'connected',2000)
  connected=transitionPhoneCall(connected,'checkpoint',9600)
  assert.ok(savePhoneCall(connected,store))
  const [active]=readPhoneCallHistory('assistant-a',{storage:store,activeId:call.id})
  assert.equal(active.state,'connected')
  const [afterRestart]=readPhoneCallHistory('assistant-a',{storage:store,now:9000000})
  assert.equal(afterRestart.state,'completed')
  assert.equal(phoneCallDuration(afterRestart),7)
  assert.equal(afterRestart.endedAt,9600)
})

test('记录只保留最近 100 条，存储失效时不阻断通话',()=>{
  const store=storage()
  for(let i=0;i<105;i++)assert.ok(savePhoneCall(makePhoneCall({assistantId:'assistant-a',id:String(i),direction:'outgoing'},i),store))
  const list=readPhoneCallHistory('assistant-a',{storage:store})
  assert.equal(list.length,100)
  assert.equal(list[0].id,'104')
  assert.equal(list.at(-1).id,'5')
  const broken={getItem(){throw Error('unavailable')}}
  assert.equal(savePhoneCall(incoming(),broken),false)
  assert.deepEqual(readPhoneCallHistory('assistant-a',{storage:broken}),[])
})
