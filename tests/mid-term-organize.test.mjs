import 'fake-indexeddb/auto'
import test from 'node:test'
import assert from 'node:assert/strict'
const storageMap=new Map()
globalThis.localStorage={getItem:k=>storageMap.get(k)??null,setItem:(k,v)=>storageMap.set(k,String(v)),removeItem:k=>storageMap.delete(k)}
import {buildMidTermContext,correctMidTermDay,estimateMidTermTokens,listMidTermDays,midTermDayKey,readMidTermState,searchMidTermIndex,writeMidTermState} from '../src/midTermMemory.mjs'
import {buildOrganizeMessages,isOrganizeRefusal,organizeRoundPrecheck,parseOrganizeReply,runOrganizeRound} from '../src/memoryOrganizeRound.mjs'
import {readDreamDashboard} from '../src/dreamStore.mjs'
import {memoryTransaction} from '../src/memoryDatabase.mjs'

const fakeStorage=()=>{const map=new Map();return{getItem:k=>map.get(k)??null,setItem:(k,v)=>map.set(k,String(v))}}
const TZ='Asia/Shanghai'
const T0=Date.parse('2026-12-19T12:00:00+08:00')
const conversations=[{id:'s1',messages:[
  {id:'u1',role:'user',at:'2026-12-18T21:00:00+08:00',content:'明天周六我想去江边骑车，路线都看好了，回来顺路买桂花糕'},
  {id:'a1',role:'assistant',at:'2026-12-18T21:01:00+08:00',content:'好，我提醒你带水，骑完回来告诉我桂花糕好不好吃'},
  {id:'u2',role:'user',at:'2026-12-19T09:00:00+08:00',content:'昨晚睡得不错，今天先把栖间的记忆整理做完再出门'},
  {id:'u3',role:'user',at:'2026-12-19T09:05:00+08:00',content:'对了，下周三我要去医院复查，记得提前一天提醒我带医保卡'},
  {id:'secret',role:'user',at:'2026-12-19T09:06:00+08:00',content:'我的密码是 hunter2 不要记'},
]},{id:'sp',privacyLevel:'L3_intimate',messages:[
  {id:'p1',role:'user',at:'2026-12-19T09:10:00+08:00',content:'私密窗里的话不要进中期摘要'},
]}]
const reply=JSON.stringify({
  midTerm:{days:[
    {date:'2026-12-18',detail:'他计划周六去江边骑车，回来顺路买桂花糕，助手提醒带水。',highlights:['周六江边骑车计划'],events:[{text:'计划周六江边骑车并买桂花糕',sourceIds:['u1']}],sourceIds:['u1','a1']},
    {date:'2026-12-19',detail:'他昨晚睡得不错，上午先做栖间记忆整理；下周三要去医院复查，需提前一天提醒带医保卡。',highlights:['下周三医院复查','上午做记忆整理'],events:[{text:'下周三医院复查，提前提醒带医保卡',sourceIds:['u3']}],sourceIds:['u2','u3']},
  ]},
  traits:[{subject:'user',kind:'routine',statement:'他周末喜欢去江边骑车',evidenceIds:['u1','u2']}],
  facts:[{title:'下周三医院复查',content:'他下周三要去医院复查，需要提前一天提醒带医保卡',category:'约定计划',keywords:'医院 复查 医保卡',evidenceIds:['u3']}],
})

test('天界按时区、7天滚动剪枝、手动纠正不被覆盖',()=>{
  assert.equal(midTermDayKey(Date.parse('2026-12-18T16:30:00Z'),TZ),'2026-12-19')
  const store=fakeStorage(),person='mt-days'
  writeMidTermState(person,{version:1,cursor:1,bootstrapped:true,lastRunAt:T0,nextAttemptAt:0,lastCheckAt:0,days:{
    '2026-12-10':{date:'2026-12-10',detail:'太旧',highlights:[],events:[],sourceRefs:[],manual:{detail:false,highlights:false},updatedAt:1},
    '2026-12-19':{date:'2026-12-19',detail:'今天',highlights:['重点'],events:[],sourceRefs:[],manual:{detail:false,highlights:false},updatedAt:1},
  }},store)
  assert.deepEqual(listMidTermDays(person,{now:T0,timeZone:TZ,storage:store}).map(d=>d.date),['2026-12-19'])
  correctMidTermDay(person,'2026-12-19',{detail:'他亲手改的详细',highlights:['亲手重点']},{now:T0,storage:store})
  const day=listMidTermDays(person,{now:T0,timeZone:TZ,storage:store})[0]
  assert.equal(day.manual.detail,true);assert.equal(day.manual.highlights,true)
})

test('注入：三天重点+近24小时详细，预算封顶',()=>{
  const store=fakeStorage(),person='mt-ctx'
  const day=(date,detail,highlights)=>({date,detail,highlights,events:[{text:date+' 事件',sourceRefs:[]}],sourceRefs:[],manual:{detail:false,highlights:false},updatedAt:1})
  writeMidTermState(person,{version:1,cursor:1,bootstrapped:true,lastRunAt:T0,nextAttemptAt:0,lastCheckAt:0,days:{
    '2026-12-16':day('2026-12-16','四天前详细不该进详细段',['四天前重点不该进']),
    '2026-12-17':day('2026-12-17','前天详细',['前天重点']),
    '2026-12-18':day('2026-12-18','昨天详细内容','昨天重点'.split(' ')),
    '2026-12-19':day('2026-12-19','今天详细内容',['今天重点']),
  }},store)
  const text=buildMidTermContext(person,{now:T0,timeZone:TZ,storage:store,budgetTokens:900})
  assert.match(text,/最近三天重点/);assert.match(text,/前天重点/);assert.match(text,/近24小时详细/)
  assert.match(text,/今天（2026-12-19）：今天详细内容/);assert.match(text,/昨天（2026-12-18）：昨天详细内容/)
  assert.ok(!text.includes('四天前'));assert.ok(!text.includes('前天详细'))
  const tight=buildMidTermContext(person,{now:T0,timeZone:TZ,storage:store,budgetTokens:160})
  assert.ok(estimateMidTermTokens(tight)<=160,estimateMidTermTokens(tight))
  assert.equal(searchMidTermIndex(person,'事件',{now:T0,timeZone:TZ,storage:store}).length,4)
  assert.equal(searchMidTermIndex(person,'不存在词',{now:T0,timeZone:TZ,storage:store}).length,0)
})

test('解析容错：代码块/尾逗号可收，结构坏掉整轮拒绝',()=>{
  const parsed=parseOrganizeReply('好的：\n```json\n{"midTerm":{"days":[]},"traits":[],"facts":[],}\n```')
  assert.deepEqual(parsed,{days:[],traits:[],facts:[],traitsMissing:false})
  assert.equal(parseOrganizeReply('{"midTerm":{"days":"x"}}'),null)
  assert.equal(parseOrganizeReply('抱歉，我无法提供这方面的内容。'),null)
  assert.equal(isOrganizeRefusal('抱歉，我无法提供这方面的内容。'),true)
  assert.equal(isOrganizeRefusal('{"days":[]}'),false)
})

test('缓存前缀：固定指令与已有摘要在 system，证据只在尾部',()=>{
  const messages=buildOrganizeMessages({name:'甲',existingTraits:[],profileDue:true,
    existingDays:[{date:'2026-12-18',detail:'已有摘要',highlights:['旧重点'],events:[],sourceRefs:[],manual:{detail:false,highlights:false},updatedAt:1}],
    evidence:[{id:'u9',sessionId:'s1',role:'user',content:'新证据一句话',at:T0,date:'2026-12-19'}]})
  assert.match(messages[0].content,/已有中期摘要/);assert.match(messages[0].content,/2026-12-18/)
  assert.ok(!messages[0].content.includes('新证据一句话'))
  assert.match(messages[1].content,/新证据一句话/);assert.match(messages[1].content,/本轮提炼画像：是/)
  assert.ok(messages[0].content.indexOf('后台整理记忆')<messages[0].content.indexOf('已有中期摘要'))
})

test('共用整理轮：一轮产出中期+画像+高价值候选，来源可溯',async()=>{
  const person='mt-round',store=fakeStorage()
  let calls=0,seen=''
  const result=await runOrganizeRound({person,conversations,memories:[],name:'甲',now:()=>T0,storage:store,timeZone:TZ,
    generate:async messages=>{calls++;seen=messages.map(m=>m.content).join('\n');return reply}})
  assert.equal(result.status,'success');assert.equal(calls,1,'一轮只调一次模型')
  assert.equal(result.days,2);assert.equal(result.traits,1);assert.equal(result.facts,1)
  assert.ok(!seen.includes('hunter2')&&!seen.includes('私密窗里的话'),'敏感/私密不进整理')
  const days=listMidTermDays(person,{now:T0,timeZone:TZ,storage:store})
  assert.equal(days.length,2)
  assert.deepEqual(days[1].sourceRefs.map(r=>r.messageId),['u2','u3'])
  assert.equal(days[1].events[0].sourceRefs[0].sessionId,'s1')
  assert.match(buildMidTermContext(person,{now:T0,timeZone:TZ,storage:store}),/医院复查/)
  assert.equal((await readDreamDashboard(person)).traits.length,1)
  const rows=await memoryTransaction(person)
  const candidate=rows.find(row=>row.title==='下周三医院复查')
  assert.equal(candidate.lifecycle,'active','证据齐高价值事实直接生效（221 整合走 G3 落表）')
  assert.equal(candidate.factKind,'fact')
  assert.equal(candidate.createdBy,'model')
  assert.deepEqual(candidate.sourceMessageIds,['u3'])
  assert.ok(readMidTermState(person,store).cursor>0)
  assert.equal(organizeRoundPrecheck(person,{now:T0+3600000,storage:store}),false,'3小时内不重复整理')
  // 手动纠正后下一轮不被覆盖
  correctMidTermDay(person,'2026-12-19',{detail:'顾惟纠正版详细'},{now:T0,storage:store})
  const again=await runOrganizeRound({person,manual:true,conversations:[{id:'s1',messages:[
    ...conversations[0].messages,
    {id:'u4',role:'user',at:'2026-12-19T11:00:00+08:00',content:'整理做完了，下午出门骑车去'}]}],
    memories:[],now:()=>T0+3600000,storage:store,timeZone:TZ,
    generate:async()=>JSON.stringify({midTerm:{days:[{date:'2026-12-19',detail:'模型想覆盖的详细',highlights:['下午骑车'],events:[],sourceIds:['u4']}]},traits:[],facts:[]})})
  assert.equal(again.status,'success')
  const corrected=listMidTermDays(person,{now:T0,timeZone:TZ,storage:store}).find(d=>d.date==='2026-12-19')
  assert.equal(corrected.detail,'顾惟纠正版详细')
  assert.deepEqual(corrected.highlights,['下午骑车'],'未纠正的重点照常更新')
})

test('拒绝降级：中性表述重试同一段，不丢证据',async()=>{
  const person='mt-refusal',store=fakeStorage()
  const seen=[]
  const result=await runOrganizeRound({person,conversations,memories:[],now:()=>T0,storage:store,timeZone:TZ,
    generate:async messages=>{seen.push(messages);return seen.length===1?'抱歉，我无法提供这方面的内容。':reply}})
  assert.equal(result.status,'success');assert.equal(result.retried,true);assert.equal(seen.length,2)
  assert.equal(seen[1][0].content,seen[0][0].content,'重试不动 system 前缀，保前缀缓存')
  assert.match(seen[1].at(-1).content,/中性整理说明/)
  assert.equal(seen[1][1].content,seen[0][1].content,'重试证据段原样不丢')
})

test('两次失败：不推进游标、不动已有摘要、退避',async()=>{
  const person='mt-fail',store=fakeStorage()
  writeMidTermState(person,{version:1,cursor:123,bootstrapped:true,lastRunAt:T0-4*3600000,nextAttemptAt:0,lastCheckAt:0,days:{
    '2026-12-19':{date:'2026-12-19',detail:'已有详细别丢',highlights:['已有重点'],events:[],sourceRefs:[],manual:{detail:false,highlights:false},updatedAt:1},
  }},store)
  let calls=0
  const result=await runOrganizeRound({person,conversations,memories:[],now:()=>T0,storage:store,timeZone:TZ,
    generate:async()=>{calls++;throw Error('模型挂了')}})
  assert.equal(result.status,'failed');assert.equal(calls,2,'失败也中性重试一次')
  const state=readMidTermState(person,store)
  assert.equal(state.cursor,123,'游标不推进')
  assert.equal(state.days['2026-12-19'].detail,'已有详细别丢')
  assert.equal(organizeRoundPrecheck(person,{now:T0+60000,storage:store}),false,'退避中')
  assert.equal(organizeRoundPrecheck(person,{now:T0+60000,storage:store,manual:true}),true,'手动不受退避限')
})

test('221 整合：facts 带 kind/factKey/sensitive/event 落表，玩笑不进召回、敏感门控、值变 supersede',async()=>{
  // 解析容错：中文 kind、event 字符串、认不出的 kind 只剔该条
  const parsed=parseOrganizeReply(JSON.stringify({midTerm:{days:[]},traits:[],facts:[
    {title:'工资',content:'工资每月一万',kind:'真实事实',factKey:'salary',sensitive:true,keywords:'工资',evidenceIds:['u1']},
    {title:'坏条',content:'kind 认不出',kind:'nonsense',evidenceIds:['u1']},
    {title:'搬家',content:'搬家打包一半',event:'搬家',evidenceIds:['u2']},
  ]}))
  assert.equal(parsed.facts.length,2)
  assert.equal(parsed.facts[0].kind,'fact');assert.equal(parsed.facts[0].factKey,'salary');assert.equal(parsed.facts[0].sensitive,true)
  assert.equal(parsed.facts[1].event.title,'搬家');assert.equal(parsed.facts[1].event.status,'open')

  const person='mt-integrate',store=fakeStorage()
  const round=(facts,extra=[])=>runOrganizeRound({person,manual:true,
    conversations:[{id:'s1',messages:[...conversations[0].messages,...extra]}],
    memories:[],now:()=>T0,storage:store,timeZone:TZ,
    generate:async()=>JSON.stringify({midTerm:{days:[]},traits:[],facts})})
  const first=await round([
    {title:'工资',content:'他工资每月一万',kind:'fact',factKey:'salary',sensitive:true,keywords:'工资',evidenceIds:['u2']},
    {title:'工资玩笑',content:'他开玩笑说工资一个月一百万',kind:'joke',factKey:'salary',keywords:'工资',evidenceIds:['u2']},
    {title:'无证据',content:'没有他说证据的事实',kind:'fact',evidenceIds:['a1']},
  ])
  // days 为空属部分产出：事实照常落表，但不冒充 success、不推进游标。
  assert.equal(first.status,'partial');assert.equal(first.facts,2,'无他说证据不落表')
  let rows=await memoryTransaction(person)
  const salary=rows.find(row=>row.factKey==='salary'&&row.factKind==='fact')
  assert.equal(salary.lifecycle,'active');assert.equal(salary.sensitive,true);assert.equal(salary.privacyLevel,'L2_personal')
  assert.deepEqual(salary.sourceMessageIds,['u2'])
  const joke=rows.find(row=>row.factKind==='joke')
  assert.equal(joke.lifecycle,'active','玩笑落表标注可见')
  // 值变了同 factKey：旧 supersede、新 active，玩笑不受影响
  const second=await round([
    {title:'工资',content:'他工资涨到每月一万二',kind:'fact',factKey:'salary',sensitive:true,keywords:'工资',
     event:{title:'涨薪',status:'done',nodeText:'工资涨到一万二'},evidenceIds:['u4']},
  ],[{id:'u4',role:'user',at:'2026-12-19T11:00:00+08:00',content:'工资涨了，现在每月一万二'}])
  assert.equal(second.facts,1)
  rows=await memoryTransaction(person)
  const old=rows.find(row=>row.id===salary.id)
  assert.equal(old.factState,'superseded');assert.equal(old.lifecycle,'archived')
  const current=rows.find(row=>row.factKey==='salary'&&row.factKind==='fact'&&row.lifecycle==='active')
  assert.match(current.content,/一万二/);assert.equal(current.previousFactId,old.id)
  assert.equal(current.event.title,'涨薪');assert.equal(current.event.status,'done')
  assert.equal(rows.find(row=>row.id===joke.id).lifecycle,'active','玩笑不被 supersede')
  // 重跑同一候选幂等不重复建
  const third=await round([
    {title:'工资',content:'他工资涨到每月一万二',kind:'fact',factKey:'salary',sensitive:true,keywords:'工资',evidenceIds:['u5']},
  ],[{id:'u5',role:'user',at:'2026-12-19T11:30:00+08:00',content:'对了工资现在每月一万二没错'}])
  assert.equal(third.facts,0,'同正文去重')
})
