import 'fake-indexeddb/auto'
import test from 'node:test'
import assert from 'node:assert/strict'
const storage=new Map()
globalThis.localStorage={getItem:k=>storage.get(k)??null,setItem:(k,v)=>storage.set(k,String(v)),removeItem:k=>storage.delete(k)}
import {collectProfileEvidence,parseProfileReply,runProfileTraits,profileTraitsPrecheck,readProfileState} from '../src/profileTraits.mjs'
import {readDreamDashboard,editDreamTrait} from '../src/dreamStore.mjs'

const fakeStorage=()=>{const map=new Map();return{getItem:k=>map.get(k)??null,setItem:(k,v)=>map.set(k,String(v))}}
const T0=Date.parse('2026-12-10T10:00:00Z')
const conversations=[{id:'s1',messages:[
  {id:'u1',role:'user',at:'2026-12-09T10:00:00Z',content:'我下班晚，晚上十一点后别催我睡觉，我自己会说困了'},
  {id:'a1',role:'assistant',at:'2026-12-09T10:01:00Z',content:'好，我等你说困了再催，顺手把热茶给你留着'},
  {id:'u2',role:'user',at:'2026-12-10T09:00:00Z',content:'今天又加班，回来只想先安静一会再聊天'},
  {id:'secret',role:'user',at:'2026-12-10T09:05:00Z',content:'我的密码是 hunter2 不要记'},
  {id:'fiction',role:'assistant',at:'2026-12-10T09:06:00Z',content:'梦见大海',nonFactual:true},
]},{id:'sp',privacyLevel:'L3_intimate',messages:[
  {id:'p1',role:'user',at:'2026-12-10T09:10:00Z',content:'私密窗里的话不要进画像'},
]}]
const memories=[
  {id:'operit:memory:tea',title:'睡前习惯',content:'他睡前喜欢喝热茶，困了会自己说。',lifecycle:'active',importSource:'operit',createdAt:'2026-11-01T00:00:00Z',updatedAt:'2026-11-01T00:00:00Z'},
  {id:'junk',title:'反复提及：哈啊哈哈',content:'哈啊哈哈',keywords:'哈啊哈哈,反复提及',lifecycle:'active',createdBy:'system',updatedAt:'2026-12-01T00:00:00Z'},
  {id:'private-mem',title:'私密记忆',content:'不该进画像',lifecycle:'active',privacyLevel:'L3_intimate',updatedAt:'2026-12-01T00:00:00Z'},
]

test('证据适配导入记忆，私密/敏感/碎片/虚构不进',()=>{
  const evidence=collectProfileEvidence({conversations,memories,bootstrap:true,now:T0})
  const ids=evidence.map(ref=>ref.id)
  assert.ok(ids.includes('mem:operit:memory:tea'))
  assert.ok(ids.includes('u1')&&ids.includes('a1')&&ids.includes('u2'))
  for(const banned of ['secret','fiction','p1','mem:junk','mem:private-mem'])assert.ok(!ids.includes(banned),banned)
  const mem=evidence.find(ref=>ref.kind==='memory')
  assert.equal(mem.title,'睡前习惯')
  assert.equal(mem.role,'user')
})

test('提议解析：坏 JSON 不模板，非法组合剔除',()=>{
  assert.equal(parseProfileReply('不是 JSON'),null)
  assert.equal(parseProfileReply('{"traits":"x"}'),null)
  const traits=parseProfileReply(JSON.stringify({traits:[
    {subject:'user',kind:'procedure',statement:'非法组合',evidenceIds:['u1']},
    {subject:'relationship',kind:'procedure',statement:'他说困了再催睡',trigger:'困了',evidenceIds:['u1']},
    {subject:'user',kind:'routine',statement:'',evidenceIds:['u1']},
  ]}))
  assert.equal(traits.length,1)
  assert.deepEqual(traits[0].evidenceMessageIds,['u1'])
})

test('首次打底：导入记忆+近期聊天蒸馏，证据校验后落画像表',async()=>{
  const person='profile-boot',store=fakeStorage()
  let seen=''
  const generate=async messages=>{seen=messages.map(m=>m.content).join('\n');return JSON.stringify({traits:[
    {subject:'user',kind:'routine',statement:'他睡前喜欢喝热茶，困了会自己说',evidenceIds:['mem:operit:memory:tea','u1']},
    {subject:'relationship',kind:'procedure',statement:'他说困了之后再催他睡觉',trigger:'困了',evidenceIds:['u1']},
    {subject:'user',kind:'preference',statement:'编造的偏好没有证据',evidenceIds:['不存在']},
  ]})}
  const result=await runProfileTraits({person,conversations,memories,generate,name:'甲',now:()=>T0,storage:store})
  assert.equal(result.status,'success')
  assert.equal(result.bootstrap,true)
  assert.match(seen,/已导入\/已生效记忆/)
  const {traits}=await readDreamDashboard(person)
  assert.equal(traits.length,2,'无证据提议被校验剔除')
  const routine=traits.find(row=>row.subject==='user')
  assert.equal(routine.status,'confirmed','两条他的证据直接确认')
  assert.ok(routine.evidence.some(ref=>ref.kind==='memory'&&ref.title==='睡前习惯'))
  const procedure=traits.find(row=>row.subject==='relationship')
  assert.equal(procedure.status,'candidate','单证据先待确认')
  assert.equal(await editDreamTrait(person,{id:procedure.id,subject:'relationship',action:'confirm'}),true)
  assert.equal(readProfileState(person,store).bootstrapped,true)
  // 未到期不重复调模型
  assert.equal(profileTraitsPrecheck(person,{now:T0+3600000,storage:store}),false)
  assert.equal((await runProfileTraits({person,conversations,memories,generate,now:()=>T0+3600000,storage:store})).status,'not-due')
})

test('失败退避不推进游标、不丢已有；增量只看新证据',async()=>{
  const person='profile-inc',store=fakeStorage()
  const fail=await runProfileTraits({person,conversations,memories,now:()=>T0,storage:store,
    generate:async()=>{throw Error('模型挂了')}})
  assert.equal(fail.status,'failed')
  assert.equal((await readDreamDashboard(person)).traits.length,0)
  assert.equal(readProfileState(person,store).bootstrapped,undefined)
  assert.equal(profileTraitsPrecheck(person,{now:T0+60000,storage:store}),false,'退避中')
  // 手动重试打底成功
  const ok=await runProfileTraits({person,conversations,memories,manual:true,now:()=>T0+120000,storage:store,
    generate:async()=>JSON.stringify({traits:[{subject:'user',kind:'concern',statement:'他加班回来想先安静一会',evidenceIds:['u2','u1']}]})})
  assert.equal(ok.status,'success')
  // 21 小时后增量：只带游标之后的新聊天
  const later=[{id:'s1',messages:[...conversations[0].messages,
    {id:'u3',role:'user',at:'2026-12-11T09:00:00Z',content:'周末我想去江边骑车，路线都看好了'},
    {id:'u4',role:'user',at:'2026-12-11T09:05:00Z',content:'骑车回来顺路买桂花糕，你提醒我带水'},
    {id:'u5',role:'user',at:'2026-12-11T09:10:00Z',content:'对了骑车别催我早起，我睡醒自己出发'},
    {id:'u6',role:'user',at:'2026-12-11T09:15:00Z',content:'江边那条路我上次走过，风景很好'},
  ]}]
  let seen=''
  const inc=await runProfileTraits({person,conversations:later,memories:[],now:()=>T0+26*3600000,storage:store,
    generate:async messages=>{seen=messages.map(m=>m.content).join('\n')
      return JSON.stringify({traits:[{subject:'user',kind:'preference',statement:'他周末喜欢去江边骑车',evidenceIds:['u3','u6']}]})}})
  assert.equal(inc.status,'success')
  assert.equal(inc.bootstrap,false)
  assert.match(seen,/江边骑车/)
  assert.ok(!seen.includes('睡前喜欢喝热茶'),'增量不重发旧证据正文')
  assert.equal((await readDreamDashboard(person)).traits.length,2)
})
