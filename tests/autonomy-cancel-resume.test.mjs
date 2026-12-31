import test from 'node:test'
import assert from 'node:assert/strict'
import {dueRoutines,nextWakeAt,peekCheckpoint,readLife,sentinelDue,sentinelEvent,setAlarmPaused,LIFE_STORAGE_PREFIX} from '../src/autonomyLife.mjs'

const mem=()=>{const m=new Map();return {getItem:k=>m.get(k)??null,setItem:(k,v)=>m.set(k,v)}}
const hour=3_600_000, minute=60_000
const start=new Date(2026,11,15,9).getTime()
// 存量 routine/checkpoint 只作未迁兜底：种子直写旧形态，不再有写入口。
const seed=(s,id,patch)=>s.setItem(LIFE_STORAGE_PREFIX+id,JSON.stringify({...readLife(id,s),...patch}))

test('存量 routine 暂停保留定义、恢复跳过错过的不伪造历史',()=>{
  const s=mem()
  seed(s,'a',{routines:[{id:'daily',name:'',instruction:'去看看新帖子',time:'10:00',days:[],lastFiredDay:'',retryAt:0,failures:0,sourceWorkflowId:'',paused:false,resumeAfter:0}]})
  assert.ok(setAlarmPaused('a','routine','daily',true,start,s))
  assert.equal(nextWakeAt('a',start+2*hour,s),0)
  assert.equal(dueRoutines('a',start+2*hour,s).length,0)
  assert.equal(readLife('a',s).routines[0].instruction,'去看看新帖子','暂停不删定义')
  assert.ok(setAlarmPaused('a','routine','daily',false,start+2*hour,s))
  assert.equal(readLife('a',s).routines[0].lastFiredDay,'')
  assert.equal(nextWakeAt('a',start+2*hour,s),new Date(2026,11,16,10).getTime())
})

test('暂停的存量 checkpoint 与哨兵保持睡；恢复用剩余时间',()=>{
  const s=mem()
  seed(s,'a',{checkpoint:{goal:'回来检查',state:'',stopCondition:'',wakeAt:start+20*minute,reason:'回来检查',setAt:start,pausedMs:0,failures:0}})
  sentinelEvent('b',{type:'goodnight'},start,s)
  const sen=readLife('b',s).sentinel
  seed(s,'b',{sentinel:{...sen,state:'watching',nextCheckAt:start+15*minute,goodnightAt:start}})
  for(const [id,kind] of [['a','checkpoint'],['b','sentinel']]){
    assert.ok(setAlarmPaused(id,kind,kind,true,start+5*minute,s))
    assert.equal(nextWakeAt(id,start+hour,s),0)
  }
  assert.equal(peekCheckpoint('a',start+hour,s),null)
  sentinelEvent('b',{type:'goodnight'},start+hour,s)
  assert.equal(sentinelDue('b',start+2*hour,s),false)
  assert.ok(setAlarmPaused('a','checkpoint','checkpoint',false,start+hour,s))
  assert.ok(setAlarmPaused('b','sentinel','sentinel',false,start+hour,s))
  assert.equal(nextWakeAt('a',start+hour,s),start+hour+15*minute)
  assert.equal(nextWakeAt('b',start+hour,s),start+hour+10*minute)
})
