import {test} from 'node:test'
import assert from 'node:assert/strict'
import {recalledHistoryMarker,resolveRecalledHistoryAt} from '../src/chatInjectionContext.mjs'

const at='2026-11-10T16:25:00Z',now=Date.parse('2026-12-11T02:00:00Z')
const prefs={timeZone:'Asia/Shanghai',timeEnabled:true}
const hit={conversationId:'old',messageIndex:0,role:'assistant',content:'旧示例'}
const history=[{id:'old',updatedAt:'2026-12-11T00:00:00Z',messages:[{role:'assistant',at,content:'一段旧示例原文'}]}]

test('recall reads the original row date, changes day at the correct timezone, and separates assistant claims from facts',()=>{
  const resolved=resolveRecalledHistoryAt(hit,history,now)
  assert.equal(resolved,at)
  assert.equal(recalledHistoryMarker(prefs,resolved,'assistant',now),'【历史对话日期：2026-11-11 星期三】【助手旧原话，非已确认事实】')
  assert.equal(recalledHistoryMarker({...prefs,timeEnabled:false},at,'assistant',now),'【助手旧原话，非已确认事实】')
})

test('missing or stale dates stay unknown and private or fictional originals never supply dates',()=>{
  assert.equal(resolveRecalledHistoryAt({...hit,content:'原始位置已变'},history,now),undefined)
  assert.equal(resolveRecalledHistoryAt({...hit,messageIndex:1},history,now),undefined)
  assert.equal(resolveRecalledHistoryAt(hit,[{...history[0],messages:[{role:'assistant',content:'旧示例',nonFactual:true,at}]}],now),undefined)
  assert.equal(resolveRecalledHistoryAt(hit,[{...history[0],messages:[{role:'assistant',content:'旧示例',privacyLevel:'L3_intimate',at}]}],now),undefined)
  assert.equal(resolveRecalledHistoryAt(hit,[{...history[0],messages:[{role:'assistant',content:'旧示例'}]}],now),undefined)
  assert.equal(recalledHistoryMarker(prefs,'2030-01-01T00:00:00Z','user',now),'【用户旧原话，日期未知】')
})
