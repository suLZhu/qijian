import 'fake-indexeddb/auto'
import test from 'node:test'
import assert from 'node:assert/strict'
const storage=new Map()
globalThis.localStorage={getItem:k=>storage.get(k)??null,setItem:(k,v)=>storage.set(k,String(v)),removeItem:k=>storage.delete(k),key:i=>[...storage.keys()][i]??null,get length(){return storage.size}}
import {detectRepeatedMentions,proposeRepeatedMentionCandidates,listRepeatedMentionCandidates,decideRepeatedMentionCandidate,formatRepeatedMentionPush} from '../src/repeatedMentions.mjs'

const convs=[
 {id:'w1',title:'一月',messages:[{id:'m1',role:'user',at:'2026-01-05T10:00:00Z',content:'我外婆做的桂花糯米藕最好吃，过年一定要吃'}]},
 {id:'w2',title:'三月',archived:true,messages:[{id:'m2',role:'user',at:'2026-03-02T10:00:00Z',content:'又想起外婆的桂花糯米藕了，甜甜的'}]},
 {id:'w3',title:'五月',messages:[
   {id:'m3',role:'user',at:'2026-05-01T10:00:00Z',content:'今年中秋还想吃桂花糯米藕，配热茶'},
   {id:'m4',role:'assistant',at:'2026-05-01T10:01:00Z',content:'桂花糯米藕听起来不错'},
   {id:'m5',role:'user',at:'2026-05-02T10:00:00Z',content:'我的密码是桂花糯米藕相关的，不要记'},
 ]},
 {id:'wp',title:'私密',privacyLevel:'L3_intimate',messages:[{id:'m6',role:'user',at:'2026-06-01T10:00:00Z',content:'桂花糯米藕是我们的秘密暗号'}]},
]

test('重复提及跨窗跨天检测，带证据锚点，私密与敏感不参与',()=>{
  const topics=detectRepeatedMentions(convs)
  assert.ok(topics.length,JSON.stringify(topics))
  const top=topics[0]
  assert.ok(top.phrase.includes('桂花糯米藕'),top.phrase)
  assert.equal(top.mentions,3)
  assert.equal(top.windows,3)
  assert.deepEqual(top.anchors.map(a=>a.messageId),['m1','m2','m3'])
})

test('后台生成候选、助手判断存入、拒绝后不再提议',async()=>{
  const person='repeated-a'
  const first=await proposeRepeatedMentionCandidates(person,convs)
  assert.equal(first.created,1)
  const pending=await listRepeatedMentionCandidates(person)
  assert.equal(pending.length,1)
  assert.match(formatRepeatedMentionPush(pending),/memory_store_candidate/)
  // 去重：再次扫描不重复提议
  assert.equal((await proposeRepeatedMentionCandidates(person,convs)).created,0)
  const decided=await decideRepeatedMentionCandidate(person,pending[0].id,true,{content:'用户很喜欢外婆做的桂花糯米藕，过年中秋都想吃。'})
  assert.equal(decided.status,'stored')
  assert.equal((await listRepeatedMentionCandidates(person)).length,0)
  assert.equal((await proposeRepeatedMentionCandidates(person,convs)).created,0)
})

test('用户/助手拒绝后同主题不再推',async()=>{
  const person='repeated-b'
  await proposeRepeatedMentionCandidates(person,convs)
  const pending=await listRepeatedMentionCandidates(person)
  assert.equal((await decideRepeatedMentionCandidate(person,pending[0].id,false)).status,'rejected')
  assert.equal((await proposeRepeatedMentionCandidates(person,convs)).created,0)
  assert.equal((await listRepeatedMentionCandidates(person)).length,0)
})
