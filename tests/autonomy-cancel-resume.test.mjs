import test from 'node:test'
import assert from 'node:assert/strict'
import {addRoutine,cancelAlarm,dueCheckpoint,dueRoutines,listAlarms,nextWakeAt,readLife,sentinelDue,sentinelEvent,setAlarmPaused,setCheckpoint,setSentinelCheck} from '../src/autonomyLife.mjs'

const mem=()=>{const m=new Map();return {getItem:k=>m.get(k),setItem:(k,v)=>m.set(k,v)}}
const hour=3_600_000, minute=60_000
const start=new Date(2026,11,15,9).getTime()

test('cancel routine keeps definition and resume skips missed runs without falsifying history',()=>{
  const s=mem()
  addRoutine('a',{id:'daily',time:'10:00',instruction:'去看看新帖子'},s)
  assert.ok(setAlarmPaused('a','routine','daily',true,start,s))
  assert.equal(nextWakeAt('a',start+2*hour,s),0)
  assert.equal(dueRoutines('a',start+2*hour,s).length,0)
  assert.equal(listAlarms('a',start+2*hour,s)[0].reason,'去看看新帖子')
  assert.ok(setAlarmPaused('a','routine','daily',false,start+2*hour,s))
  assert.equal(readLife('a',s).routines[0].lastFiredDay,'')
  assert.equal(nextWakeAt('a',start+2*hour,s),new Date(2026,11,16,10).getTime())
  assert.ok(cancelAlarm('a','routine','daily',s))
  assert.equal(listAlarms('a',start,s).length,0)
})

test('paused checkpoint and sentinel stay asleep; resume uses future remaining time',()=>{
  const s=mem()
  setCheckpoint('a',{wakeInMinutes:20,goal:'回来检查'},start,s)
  setSentinelCheck('b',15,start,s)
  for(const [id,kind] of [['a','checkpoint'],['b','sentinel']]){
    assert.ok(setAlarmPaused(id,kind,kind,true,start+5*minute,s))
    assert.equal(nextWakeAt(id,start+hour,s),0)
    assert.ok(listAlarms(id,start+hour,s)[0].paused)
  }
  assert.equal(dueCheckpoint('a',start+hour,s),null)
  sentinelEvent('b',{type:'goodnight'},start+hour,s)
  assert.equal(sentinelDue('b',start+2*hour,s),false)
  assert.ok(setAlarmPaused('a','checkpoint','checkpoint',false,start+hour,s))
  assert.ok(setAlarmPaused('b','sentinel','sentinel',false,start+hour,s))
  assert.equal(nextWakeAt('a',start+hour,s),start+hour+15*minute)
  assert.equal(nextWakeAt('b',start+hour,s),start+hour+10*minute)
})
