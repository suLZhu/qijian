import test from 'node:test'
import assert from 'node:assert/strict'
import {createHistoryIndex,parseNaturalTimeRange,historyPreflight} from '../src/historyIndex.mjs'

const T=(d,h=10)=>new Date(2026,11,d,h).toISOString()
function fixture(){
  const morning=[
    {id:'m1',role:'user',at:T(12,9),content:'我们说好了，周六去江边看日落，带上那台胶片相机'},
    {id:'m2',role:'assistant',at:T(12,9),content:'好，我记着带备用胶卷，你负责买热可可'},
  ]
  const noise=Array.from({length:100},(_,i)=>({id:'n'+i,role:i%2?'assistant':'user',at:T(12,11),content:'无关闲聊第'+i+'条，今天天气不错聊聊午饭吃什么'}))
  const other=[{id:'o1',role:'user',at:T(10,20),content:'我家猫咪叫团团，最喜欢躲在纸箱里睡觉'}]
  return [
    {id:'win-a',title:'上午',messages:[...morning,...noise]},
    {id:'win-b',title:'旧窗',messages:other},
  ]
}

test('100条无关+隐式续问（无还记得）能召回上午约定',()=>{
  const idx=createHistoryIndex();idx.sync(fixture())
  const hits=idx.search('周六江边那个安排后来怎么定的',{limit:3})
  assert.ok(hits.length&&hits[0].id==='m1',JSON.stringify(hits))
})

test('同义词/模糊半句跨窗召回',()=>{
  const idx=createHistoryIndex();idx.sync(fixture())
  const hits=idx.search('那只爱钻箱子的小猫叫啥来着',{limit:3})
  assert.ok(hits.some(h=>h.id==='o1'),JSON.stringify(hits))
})

test('区分用户与助手说过的话',()=>{
  const idx=createHistoryIndex();idx.sync(fixture())
  const user=idx.search('胶片相机',{role:'user'})
  const asst=idx.search('备用胶卷',{role:'assistant'})
  assert.ok(user.every(h=>h.role==='user')&&user.some(h=>h.id==='m1'))
  assert.ok(asst.every(h=>h.role==='assistant')&&asst.some(h=>h.id==='m2'))
})

test('无匹配返回空且预检不注入（不编造）',()=>{
  const idx=createHistoryIndex();idx.sync(fixture())
  assert.deepEqual(idx.search('量子纠缠实验数据'),[])
  const pre=historyPreflight(idx,'量子纠缠实验数据怎么样了',[])
  assert.equal(pre.context,'')
})

test('预检高相关注入且进请求快照、低相关舍弃',()=>{
  const idx=createHistoryIndex();idx.sync(fixture())
  const pre=historyPreflight(idx,'周六江边看日落还去吗',[{role:'user',content:'相机我充好电了'}])
  assert.match(pre.context,/胶片相机/)
  const request=[{role:'system',content:pre.context},{role:'user',content:'周六江边看日落还去吗'}]
  assert.ok(JSON.stringify(request).includes('胶片相机'))
  assert.ok(pre.context.length<=1600)
})

test('自然时间表达作范围过滤',()=>{
  const now=new Date(2026,11,13,15).getTime()
  const range=parseNaturalTimeRange('昨天上午说的事',now)
  assert.ok(range&&range.from<range.to)
  const idx=createHistoryIndex();idx.sync(fixture())
  const hits=idx.search('胶片相机',{from:range.from,to:range.to})
  assert.ok(hits.some(h=>h.id==='m1'))
  const none=idx.search('胶片相机',{from:range.to,to:range.to+86400000})
  assert.deepEqual(none,[])
})

test('read_context 取命中前后轮次',()=>{
  const idx=createHistoryIndex();idx.sync(fixture())
  const ctx=idx.readContext('win-a','m1',1)
  assert.deepEqual(ctx.map(m=>m.id),['m1','m2'])
})

test('增量同步：删除消息后不再召回',()=>{
  const idx=createHistoryIndex();const data=fixture();idx.sync(data)
  data[1].messages=[]
  idx.sync(data)
  assert.deepEqual(idx.search('团团纸箱'),[])
})

test('放松：很久以前归档窗跨窗可搜、条数与上下文半径放宽',()=>{
  const old={id:'ancient',title:'去年归档窗',archived:true,messages:[
    {id:'a0',role:'user',at:'2025-01-05T10:00:00Z',content:'去年冬天我们约好去哈尔滨看冰灯，住中央大街附近'},
    ...Array.from({length:14},(_,i)=>({id:'a'+(i+1),role:i%2?'assistant':'user',at:'2025-01-05T11:00:00Z',content:'冰灯话题后续第'+i+'条'})),
  ]}
  const many=Array.from({length:30},(_,i)=>({id:'w'+i,title:'窗'+i,messages:[{id:'x'+i,role:'user',at:T(1),content:'哈尔滨冰灯计划第'+i+'版'}]}))
  const idx=createHistoryIndex();idx.sync([old,...many])
  const hits=idx.search('哈尔滨冰灯中央大街',{limit:20})
  assert.ok(hits.length>12&&hits.some(h=>h.id==='a0'),JSON.stringify(hits.map(h=>h.id)))
  assert.equal(idx.readContext('ancient','a7',10).length,15)
  assert.ok(idx.searchByTime({from:Date.parse('2025-01-01'),to:Date.parse('2025-02-01'),limit:20}).length>=15)
})

test('放松：私密仍不入索引（allow 过滤保留）',()=>{
  const idx=createHistoryIndex()
  idx.sync([{id:'p',title:'私密',messages:[{id:'s1',role:'user',at:T(1),content:'私密的哈尔滨冰灯秘密'}]}],
    {allow:()=>false})
  assert.deepEqual(idx.search('哈尔滨冰灯秘密'),[])
})

test('工作流正常消息可搜、折叠工具记录不可搜',()=>{
  const idx=createHistoryIndex()
  idx.sync([{id:'w',title:'私聊',messages:[
    {id:'workflow-output:1',role:'assistant',at:T(12,8),taskRunId:'workflow:x:daily:2026-12-12',content:'今早提醒你带伞，江边风大'},
    {id:'workflow-output:2',role:'assistant',at:T(12,8),taskRunId:'workflow:x:daily:2026-12-12',workflowFolded:true,nonFactual:true,content:'工具回执带伞原始输出'},
  ]}])
  const hits=idx.search('带伞江边')
  assert.deepEqual(hits.map(h=>h.id),['workflow-output:1'])
})

test('实验回归：无匹配问句不拿最近几轮词注入无关旧话',()=>{
  const idx=createHistoryIndex();idx.sync(fixture())
  const recent=[{role:'user',content:'整理桌面时发现新芽冒头了'},{role:'assistant',content:'午饭吃什么'}]
  const pre=historyPreflight(idx,'火星样本同位素比值是多少',recent)
  assert.equal(pre.context,'')
  assert.equal(pre.diagnostic.injected,0)
})

test('关键词降级预检也排除当轮 ID，保留同文的历史证据',()=>{
 const query='还记得蓝猫便利店旧约定那次吗？'
 const index=createHistoryIndex()
 index.sync([{id:'old',title:'旧窗',messages:[{id:'past',role:'user',content:query,at:T(10)}]},
   {id:'new',title:'当前窗',messages:[{id:'now',role:'user',content:query,at:T(12)}]}])
 const pre=historyPreflight(index,query,[],{now:Date.parse(T(12)),excludeIds:new Set(['now'])})
 assert.deepEqual(pre.hits.map(h=>h.id),['past'])
})

test('same-ref conversation becoming private or renamed invalidates the history index',()=>{
  const index=createHistoryIndex()
  const messages=[{id:'reuse-id',role:'user',content:'独立旧口令793416',at:'2026-01-01T12:00:00Z'}]
  const initial={id:'reuse-conv',title:'旧标题',messages}
  const allow=(conv)=>conv.privacyLevel!=='L3_intimate'
  const opts={allow,allowEpoch:'same'}
  index.sync([initial],opts)
  assert.equal(index.search('793416')[0].title,'旧标题')
  index.sync([{...initial,title:'新标题'}],opts)
  assert.equal(index.search('793416')[0].title,'新标题')
  index.sync([{...initial,privacyLevel:'L3_intimate'}],opts)
  assert.equal(index.search('793416').length,0)
})
