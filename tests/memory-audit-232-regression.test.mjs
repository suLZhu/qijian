import 'fake-indexeddb/auto'
import test from 'node:test'
import assert from 'node:assert/strict'
import {runOrganizeRound} from '../src/memoryOrganizeRound.mjs'
import {readMidTermState,buildMidTermSelection} from '../src/midTermMemory.mjs'
import {applyHighValueCandidates} from '../src/memoryFactKind.mjs'
import {deriveEventThreads} from '../src/memoryEvents.mjs'
import {localHandle} from '../src/localBackend.mjs'
import {restoreLocalMemories,memoryTransaction} from '../src/memoryDatabase.mjs'
import {changeLocalMemoryFact} from '../src/memoryContinuity.mjs'
import {searchMessageList,searchHistory} from '../src/contextCompression.mjs'
import {createHistoryIndex,historyPreflight,parseNaturalTimeRange} from '../src/historyIndex.mjs'
const NOW=Date.parse('2026-12-22T10:00:00+08:00'), at='2026-12-21T12:00:00+08:00', tz='Asia/Shanghai'
const storage=()=>{let m=new Map;return {getItem:k=>m.get(k)??null,setItem:(k,v)=>m.set(k,String(v)),removeItem:k=>m.delete(k),key:i=>[...m.keys()][i]??null,get length(){return m.size}}}
globalThis.localStorage=storage()
const reply=(detail,sourceIds=['m1'],facts=[],events=[])=>JSON.stringify({midTerm:{days:[{date:'2026-12-21',detail,highlights:[],events,sourceIds}]},traits:[],facts})
const base=(person,extra={})=>({person,conversations:[{id:'s1',messages:[{id:'m1',role:'user',content:'我的实验编号是73482',at}]}],now:()=>NOW,timeZone:tz,manual:true,existingTraits:[],...extra})
const fact=(content,when,event)=>({factKey:'project_code',title:content,content,kind:'fact',evidence:{messageId:'id'+when,sessionId:'s1',quote:content,at:when},...(event?{event}:{})})
const rec=(person,id)=>({person,id,title:'实验编号',content:'实验编号是12837',factKey:'project_code',factKind:'fact',factState:'current',lifecycle:'active',scope:'private',category:'其他',createdAt:at,updatedAt:at,occurredAt:at})
const call=async(path,method,data)=>{const r=await localHandle(path,{method,body:JSON.stringify(data)});return {status:r.status,...await r.json()}}
test('232 #1 销毁旧事实后后台整理同一原话不会复活',async()=>{
 const p='audit232-destroy',old={...rec(p,'22222222-2222-4222-8222-222222222222'),content:'我的实验编号是73482',title:'实验编号73482',sourceConversationId:'s1',sourceMessageIds:['m1']}
 await restoreLocalMemories(JSON.stringify([old]));const route='/api/memory/records/'+old.id
 await call(route,'DELETE',{person:p,action:'trash'});assert.equal((await call(route,'DELETE',{person:p,action:'destroy',confirmId:old.id})).destroyed,true)
 await runOrganizeRound(base(p,{storage:globalThis.localStorage,generate:async()=>reply('我的实验编号是73482',['m1'],[{title:'实验编号73482',content:'我的实验编号是73482',kind:'fact',factKey:'project_code',evidenceIds:['m1']}])}))
 assert.equal((await memoryTransaction(p)).length,0)
 assert.ok(!buildMidTermSelection(p,{storage:globalThis.localStorage,now:NOW,timeZone:tz,query:'实验编号是多少'}).context.includes('73482'))
})
test('232 #2 延迟整理的旧证据不能替代新值',()=>{
 const p='audit232-old', {rows}=applyHighValueCandidates([], [fact('实验编号是73482','2026-12-22T08:00:00+08:00')],{person:p,now:NOW})
 const late=applyHighValueCandidates(rows,[fact('实验编号是12837','2026-12-20T08:00:00+08:00')],{person:p,now:NOW+1000})
 assert.deepEqual(late.rows.filter(r=>r.factState==='current').map(r=>r.content),['实验编号是73482'])
})
test('232 #3 手动替代保留事实标识，后续更新只有一个现值',async()=>{
 const p='audit232-correct',old=rec(p,'11111111-1111-4111-8111-111111111111')
 await restoreLocalMemories(JSON.stringify([old]))
 const c=await changeLocalMemoryFact(p,{id:old.id,kind:'supersede',newContent:'实验编号是73482',evidence:{sessionId:'s1',id:'m2',at:'2026-12-22T08:00:00+08:00',text:'实验编号改成73482'}},{now:NOW})
 assert.equal(c.status,'saved');assert.equal(c.record.factKey,old.factKey)
 const next=applyHighValueCandidates(await memoryTransaction(p),[fact('实验编号是83291','2026-12-22T09:00:00+08:00')],{person:p,now:NOW})
 assert.deepEqual(next.rows.filter(r=>r.factState==='current').map(r=>r.content),['实验编号是83291'])
})
test('232 #4 长消息命中尾部返回真实数字，自动预检也含原文',()=>{
 const idx=createHistoryIndex();idx.sync([{id:'c',messages:[{id:'long',role:'user',content:'这是前面不相干的背景材料。'.repeat(1200)+'末尾真正的编号是 48291。',at}]}])
 const hit=idx.search('48291')[0];assert.ok(hit.content.includes('48291'));assert.ok(historyPreflight(idx,'昨天的编号48291还记得吗',[],{now:NOW,timeZone:tz}).context.includes('48291'))
 assert.ok(idx.readContext('c','long',0,{offset:hit.contentOffset})[0].content.includes('48291'))
})
test('232 #5 批次边界同时间戳不跳最后两条',async()=>{
 const s=storage(),p='audit232-ts',msgs=Array.from({length:212},(_,i)=>({id:'m'+i,role:'user',content:'测试消息 '+i,at}))
 const first=await runOrganizeRound(base(p,{storage:s,conversations:[{id:'s1',messages:msgs}],generate:async()=>reply('整理测试消息',['m0'])}))
 const second=await runOrganizeRound(base(p,{storage:s,conversations:[{id:'s1',messages:msgs}],generate:async()=>reply('剩余消息',['m211'])}))
 assert.equal(first.evidence,210);assert.equal(first.backlog,true);assert.equal(second.evidence,2);assert.equal(second.status,'success');assert.equal(readMidTermState(p,s).backlog,false)
})
test('232 #6 持久化失败不能报整理成功或推进游标',async()=>{
 const s={getItem:()=>null,setItem(){throw Error('QuotaExceededError')}}
 const result=await runOrganizeRound(base('audit232-quota',{storage:s,generate:async()=>reply('实验编号73482')}))
 assert.equal(result.status,'failed');assert.equal(readMidTermState('audit232-quota',s).cursor,0)
})
test('232 #7 自然时间以设置时区的周一与晚上为准',()=>{
 assert.deepEqual(parseNaturalTimeRange('上周',NOW,tz),{from:Date.parse('2026-12-14T00:00:00+08:00'),to:Date.parse('2026-12-21T00:00:00+08:00')})
 assert.deepEqual(parseNaturalTimeRange('昨晚',NOW,tz),{from:Date.parse('2026-12-21T18:00:00+08:00'),to:Date.parse('2026-12-22T00:00:00+08:00')})
})
test('232 #8 旧事回顾不重开，明确重开才可以',()=>{
 const p='audit232-events',done=applyHighValueCandidates([], [fact('实验已完成','2026-12-20T08:00:00+08:00',{title:'实验',status:'done',nodeText:'实验已经结束'})],{person:p,now:NOW})
 const mention=applyHighValueCandidates(done.rows,[fact('回忆实验经过','2026-12-21T08:00:00+08:00',{title:'实验',status:'open',nodeText:'聊起实验经过',nodeKind:'mention'})],{person:p,now:NOW})
 assert.equal(deriveEventThreads(mention.rows,{person:p})[0].status,'done')
 const reopened=applyHighValueCandidates(mention.rows,[fact('重新启动实验','2026-12-22T08:00:00+08:00',{title:'实验',status:'open',nodeKind:'reopen',nodeText:'明确重开实验'})],{person:p,now:NOW})
 assert.equal(deriveEventThreads(reopened.rows,{person:p})[0].status,'open')
})

test('232 销毁来源只阻止旧证据再沉淀，保留同日不相干内容与原聊天',async()=>{
 const p='audit232-mixed',old={...rec(p,'33333333-3333-4333-8333-333333333333'),title:'实验密封编号73482',content:'实验密封编号73482',sourceConversationId:'s1',sourceMessageIds:['m1']}
 await restoreLocalMemories(JSON.stringify([old]));const route='/api/memory/records/'+old.id
 await call(route,'DELETE',{person:p,action:'trash'});assert.equal((await call(route,'DELETE',{person:p,action:'destroy',confirmId:old.id})).destroyed,true)
 const conversations=[{id:'s1',messages:[{id:'m1',role:'user',content:'实验密封编号73482。今天买了蓝色花盆。',at},{id:'m2',role:'user',content:'明天记得给花盆浇水',at}]}]
 let sent=''
 const result=await runOrganizeRound(base(p,{storage:globalThis.localStorage,conversations,generate:async msgs=>{
  sent=JSON.stringify(msgs)
  return reply('实验密封编号73482。今天买了蓝色花盆。',['m1','m2'],[{title:'实验密封编号73482',content:'实验密封编号73482',kind:'fact',evidenceIds:['m1']},{title:'浇水约定',content:'明天记得给花盆浇水',kind:'fact',evidenceIds:['m2']}])
 }}))
 assert.equal(result.status,'success');assert.ok(!sent.includes('73482'));assert.ok(sent.includes('蓝色花盆'))
 assert.equal(conversations[0].messages[0].content,'实验密封编号73482。今天买了蓝色花盆。')
 const rows=await memoryTransaction(p)
 assert.ok(rows.some(r=>r.content.includes('浇水')));assert.ok(rows.every(r=>!r.content.includes('73482')))
 const context=buildMidTermSelection(p,{storage:globalThis.localStorage,now:NOW,timeZone:tz,query:'昨天花盆'})
 assert.ok(context.context.includes('蓝色花盆'));assert.ok(!context.context.includes('73482'))
})
test('232 事件同名新一次 start 独立，回顾不替代已完成事实',()=>{
 const p='audit232-new-event',first=applyHighValueCandidates([], [fact('首次检查完成','2026-12-20T08:00:00+08:00',{title:'检查',status:'done',nodeText:'首次检查完成'})],{person:p,now:NOW})
 const mentioned=applyHighValueCandidates(first.rows,[fact('回忆首次检查','2026-12-21T08:00:00+08:00',{title:'检查',status:'open',nodeText:'提起旧事'})],{person:p,now:NOW})
 assert.equal(mentioned.rows.filter(r=>r.factState==='current')[0].content,'首次检查完成')
 const next=applyHighValueCandidates(mentioned.rows,[fact('新一次检查开始','2026-12-22T08:00:00+08:00',{title:'检查',status:'open',nodeKind:'start',nodeText:'新一次检查开始'})],{person:p,now:NOW})
 const threads=deriveEventThreads(next.rows,{person:p})
 assert.equal(threads.length,2);assert.equal(threads.filter(t=>t.status==='done').length,1);assert.equal(threads.filter(t=>t.status==='open').length,1)
})
test('232 日期转换跨设备时区与夏令时仍按设置时区自然日',()=>{
 const midnight=Date.parse('2026-03-09T04:30:00Z')
 const range=parseNaturalTimeRange('昨天',midnight,'America/New_York')
 assert.equal(range.to-range.from,23*3600000)
 assert.deepEqual(parseNaturalTimeRange('昨天',Date.parse('2026-12-22T00:30:00+08:00'),tz),{from:Date.parse('2026-12-21T00:00:00+08:00'),to:Date.parse('2026-12-22T00:00:00+08:00')})
})

test('232 同窗裁剪后的旧消息也按命中位置摘录，不会压过跨窗检索',()=>{
 const msg={id:'long-local',role:'user',content:'前面的无关材料。'.repeat(1500)+'最终编号 48291。',at}
 assert.ok(searchMessageList([msg],'48291')[0].content.slice(0,320).includes('48291'))
 assert.ok(searchHistory({a:[{id:'c',messages:[msg]}]},'a','48291')[0].content.includes('48291'))
})
