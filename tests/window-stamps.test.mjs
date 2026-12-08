import {test} from 'node:test'
import assert from 'node:assert/strict'
import {lastConversationMessageAt,stampAssignments,stampDay,stampKey,windowStampMotifs} from '../src/windowStamps.mjs'

test('stamp motifs remain different across the first sessions and stable through reordering and reload',()=>{
  const a=stampKey('a','same'),b=stampKey('b','same'),c=stampKey('a','new')
  const original=stampAssignments({},[a,b])
  assert.notEqual(original[a],original[b])
  const updated=stampAssignments(JSON.parse(JSON.stringify(original)),[c,b,a])
  assert.equal(updated[a],original[a])
  assert.equal(updated[b],original[b])
  assert.equal(new Set(Object.values(updated)).size,3)
})
test('stamp date uses the latest real text or attachment, not a pending bubble or system message',()=>{
  const latest=new Date(2026,11,8,12).toISOString()
  assert.equal(lastConversationMessageAt([
    {role:'assistant',content:'',at:'2026-12-25'},
    {role:'user',attachments:[{}],at:latest},
    {role:'system',content:'系统事件',at:'2026-12-25'},
    {role:'assistant',content:'早期消息',at:'2026-12-02'},
  ]),latest)
  assert.deepEqual(stampDay(latest),{label:'12.08',dateTime:'2026-12-08'})
  assert.equal(lastConversationMessageAt([]),'')
  assert.equal(stampDay(''),null)
})

test('illustrated stamp pool deals all six designs before repeating and accepts legacy motifs',()=>{
  const keys=Array.from({length:12},(_,index)=>stampKey('a','window-'+index))
  const dealt=stampAssignments({},keys)
  for(const deck of [keys.slice(0,6),keys.slice(6)]){
    assert.deepEqual(new Set(deck.map(key=>dealt[key])),new Set(windowStampMotifs))
  }
  assert.deepEqual(stampAssignments(dealt,[...keys].reverse()),dealt)
  assert.equal(stampAssignments({[keys[0]]:'music'},[keys[0]])[keys[0]],'record')
  const firstMotifs=new Set(keys.map(key=>stampAssignments({},[key])[key]))
  assert.ok(firstMotifs.size>1,'first stamp must vary across different conversations')
})
