import {test} from 'node:test'
import assert from 'node:assert/strict'
import {memoryRecallTier,tierForMemory,recordMemoryRecall} from '../src/memoryActivity.mjs'
import {selectMemoryRecall} from '../src/memoryRecall.mjs'
import {rankMemoryRecords} from '../src/memoryPages.mjs'
import {planMemoryMaintenance} from '../src/memoryAutoRules.mjs'

const now=Date.parse('2026-12-11T00:00:00Z')
const day=86_400_000
const ago=n=>new Date(now-n*day).toISOString()
const p='assistant-yanweixi'
const small={id:'tiny',person:p,lifecycle:'active',tier:'hot',category:'日常琐事',scope:'private',
  title:'蓝猫便利店',content:'在蓝猫便利店买不到芋泥面包，我今天真的好委屈。',keywords:'蓝猫便利店,委屈',
  createdAt:ago(40),updatedAt:ago(40),occurredAt:ago(40),emotion:{primaryEmotion:'委屈',emotionIntensity:2},embedding:[1]}
const mild={...small,category:'情绪记录'}

test('temporary mild affect and explicitly low-priority memories fade after 30 days without rewriting lifecycle',()=>{
  assert.equal(memoryRecallTier({...small,createdAt:ago(30),updatedAt:ago(30),occurredAt:ago(30)},now-day-1),'hot')
  assert.equal(memoryRecallTier({...small,createdAt:ago(31),updatedAt:ago(31),occurredAt:ago(31)},now),'fading')
  assert.equal(memoryRecallTier({...mild,createdAt:ago(31),updatedAt:ago(31),occurredAt:ago(31)},now),'fading')
  assert.equal(memoryRecallTier({...mild,emotion:{primaryEmotion:'委屈',emotionIntensity:4}},now),'hot')
  assert.equal(memoryRecallTier({...small,source:{occurredAt:ago(2)}},now),'hot')
  assert.equal(memoryRecallTier({...small,lifecycle:'candidate'},now),'hot')
  const recalled=recordMemoryRecall(small,now)
  assert.equal(recalled.lifecycle,'active')
  assert.equal(recalled.lastRecalledAt,ago(0))
  assert.equal(memoryRecallTier({...recalled,createdAt:ago(31),occurredAt:ago(31)},now),'fading','a model lookup is not a fresh occurrence')
  assert.equal(small.tier,'hot')
})

test('fading and archived memories require a direct topic; mood, embeddings and vague reminiscing cannot reawaken them',()=>{
  const archived={...mild,id:'old',tier:'archived',lifecycle:'archived'}
  const cfg={now,assistantId:p,vector:[1],cosine:()=>0.99,queryEmotion:{primaryEmotion:'委屈'}}
  for(const query of ['我今天真的好委屈','还记得那次吗？','你买了吗？']){
    assert.deepEqual(selectMemoryRecall([small,archived],query,cfg).hits,[])
  }
  const hits=selectMemoryRecall([small,archived],'还记得蓝猫便利店那次吗？',cfg).hits
  assert.deepEqual(hits.map(x=>[x.record.id,x.channel,x.tier]),[['tiny','facts','fading'],['old','facts','archived']])
  assert.equal(rankMemoryRecords([archived],'我今天真的好委屈',[1],()=>0.99).length,0)
  assert.equal(rankMemoryRecords([archived],'还记得蓝猫便利店那次吗？',[1],()=>0.99)[0].record.id,'old')
})

test('importance, pinning, unresolved matters and private gates keep their existing authority',()=>{
  const old={...small,createdAt:ago(100),updatedAt:ago(100),occurredAt:ago(100)}
  const protectedRows=[{...old,id:'pinned',tier:'pinned'},{...old,id:'unresolved',keywords:'未解决,日常琐事'},
    {...old,id:'promise',category:'重要约定'}, {...old,id:'marked',keywords:'重要,日常琐事'}]
  assert.deepEqual(protectedRows.map(row=>tierForMemory(row,now)),['pinned','hot','hot','hot'])
  assert.deepEqual(planMemoryMaintenance([...protectedRows,{...old,id:'plain'}],p,{archiveAfterDays:30},now).archive,['plain'])
  assert.deepEqual(selectMemoryRecall([{...old,privacyLevel:'L3_intimate'},{...old,person:'assistant-yanshuo'}],'蓝猫便利店', {now,assistantId:p}).hits,[])
})
