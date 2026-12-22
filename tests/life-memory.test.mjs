import test from 'node:test'
import assert from 'node:assert/strict'
import 'fake-indexeddb/auto'
import {IDBFactory} from 'fake-indexeddb'
import {openMemoryDatabase,memoryTransaction,restoreLocalMemories} from '../src/memoryDatabase.mjs'
import {updateLifeMemory,lifeMemoryContext} from '../src/lifeMemory.mjs'
import {changeLocalMemoryFact,memoryContinuityLedger,memoryHistoryAllowed} from '../src/memoryContinuity.mjs'
import {hasUnresolvedMemoryWork} from '../src/memoryWorkState.mjs'
import {readPulseThreads} from '../src/pulseSurfaces.mjs'
import {mergeFixedMemoryRows,normalizeMemory} from '../src/memorySchema.mjs'
import {hasPrivateMemorySource} from '../src/memoryPrivacy.mjs'
const A='assistant-yanweixi',B='assistant-yanshuo'
const day=d=>'2026-12-'+String(d).padStart(2,'0')+'T05:00:00Z'
const msg=(id,content,d,sessionId='one',extra={})=>({id,content,role:'user',at:day(d),sessionId,...extra})
const open=()=>openMemoryDatabase(new IDBFactory())
const save=(db,m,person=A,options={})=>updateLifeMemory(person,m,{db,now:Date.parse(m.at),...options})
test('一条出游生活线贯穿两个窗口，准备、结果与感受按原话留出处，下次另开',async()=>{
 const db=await open()
 try{
  const start=await save(db,msg('a','我这周末要出去玩',7))
  assert.ok(hasUnresolvedMemoryWork(start))
  await save(db,msg('b','我买了装备',8))
  await save(db,msg('c','我买了食材',9))
  const ledger=await memoryContinuityLedger(A,db)
  assert.match(lifeMemoryContext(ledger,A,'今天偷懒，不想干活',{now:Date.parse(day(10))}),/食材已买/)
  assert.equal(lifeMemoryContext(ledger,B,'这周末要出去玩'), '')
  const done=await save(db,msg('d','周末玩完了，超级开心，下次还要玩',13,'two'))
  assert.equal(done.id,start.id)
  assert.equal(done.life.startedAt,day(7))
  assert.equal(Date.parse(done.life.endedAt),Date.parse(day(13)))
  assert.deepEqual(done.life.points.map(x=>x.messageId),['a','b','c','d'])
  assert.deepEqual(done.life.points.map(x=>x.sessionId),['one','one','one','two'])
  assert.equal(hasUnresolvedMemoryWork(done),false)
  assert.equal(await save(db,msg('e','下次还想去玩',14)),null)
  assert.equal(lifeMemoryContext([done],A,'今天偷懒了'), '')
  assert.match(lifeMemoryContext([done],A,'上次出去玩怎么样'),/超级开心/)
  const next=await save(db,msg('f','下周六我打算再去玩',15,'two'))
  assert.notEqual(next.id,done.id)
  assert.equal(next.life.when,'下周六')
  assert.equal((await memoryTransaction(A,undefined,db)).length,2)
  assert.equal(await save(db,msg('d','周末玩完了，超级开心，下次还要玩',13,'two')),null)
 }finally{db.close()}
})
test('日期到了不是完成；并行生活线、玩笑、琐事和助手虚构分开',async()=>{
 const db=await open()
 try{
  for(const [id,line] of [['s','哈哈看人家赚钱，我也去做小手机挣钱吧'],['j','如果我这周末要出去玩'],['x','你分不分左右手？']])
    assert.equal(await save(db,msg(id,line,7)),null)
  assert.equal(await save(db,msg('as','我这周末要出去玩',7,'one',{role:'assistant'})),null)
  const exam=await save(db,msg('e','我12号考试',7))
  const inspection=await save(db,msg('i','我这阵子可能有检查',7))
  assert.notEqual(exam.id,inspection.id)
  assert.equal(await save(db,msg('now','今天都13号了',13)),null)
  assert.equal(hasUnresolvedMemoryWork((await memoryTransaction(A,undefined,db)).find(r=>r.id===exam.id)),true)
  assert.ok(await save(db,msg('done','我考完了，等成绩',13)))
  assert.ok(hasUnresolvedMemoryWork(await save(db,msg('results','成绩出来了',14))))
  const result=await save(db,msg('score','考试没过',15))
  assert.equal(result.ledgerWorkState,'closed')
  assert.equal(lifeMemoryContext([result],A,'明天又要考试了'),'')
  assert.equal(readPulseThreads(A,undefined,[result,inspection]).length,1)
  const crumb=await save(db,msg('snack','那天下雨，我买了根烤红薯，很香',14))
  const current=await save(db,msg('new-snack','我今天又吃到烤红薯了',15))
  assert.equal(lifeMemoryContext([crumb],A,'今天怎么这么冷'), '')
  assert.match(lifeMemoryContext([crumb,current],A,'今天又吃到烤红薯了',{currentMessageId:'new-snack'}),/下雨/)
  assert.doesNotMatch(lifeMemoryContext([crumb,current],A,'今天又吃到烤红薯了',{currentMessageId:'new-snack'}),/我今天又吃到/)
  assert.match(lifeMemoryContext([crumb],A,'又吃烤红薯了',{surface:'group'}),/烤红薯/)
  assert.equal(lifeMemoryContext([crumb],B,'又吃烤红薯了',{surface:'group'}),'')
  const joke=await save(db,msg('payoff','你要跟我分手',15),A,{history:[msg('setup','你分不分左右手？',15)]})
  assert.match(lifeMemoryContext([joke],A,'你分不分左右手'),/左右手和分手的双关/)
  assert.equal(lifeMemoryContext([joke],A,'我左手受伤了'), '')
  assert.ok(hasPrivateMemorySource(joke,[{id:'one',messages:[msg('payoff','你要跟我分手',15,'one',{privacyLevel:'L3_intimate'})]}]))
 }finally{db.close()}
})
test('旧恢复保留整条已结束生活线；撤回时所有已知来源都不能再次注入',async()=>{
 const db=await open()
 try{
  const start=await save(db,msg('a','我这周末要出去玩',7))
  const done=await save(db,msg('d','周末玩完了，超级开心',13,'two'))
  await restoreLocalMemories(JSON.stringify([start]),db)
  assert.deepEqual((await memoryTransaction(A,undefined,db))[0].life,done.life)
  const [fixed]=mergeFixedMemoryRows([done],[start])
  assert.equal(fixed.ledgerWorkState,'closed')
  assert.equal(fixed.life.points.at(-1).messageId,'d')
  const other=normalizeMemory({...done,person:B,assistantId:B,id:start.id})
  assert.equal(mergeFixedMemoryRows([done],[other]).length,2)
  const change=await changeLocalMemoryFact(A,{id:done.id,kind:'retract'},{db,now:Date.parse(day(15))})
  assert.equal(change.status,'saved')
  const ledger=await memoryContinuityLedger(A,db)
  assert.equal(memoryHistoryAllowed({id:'d',role:'user',content:'这是同一条来源但被编辑'},'two',ledger),false)
  assert.equal(memoryHistoryAllowed({role:'user',content:'周末玩完了，超级开心'},'',ledger),false)
  assert.equal(lifeMemoryContext(ledger,A,'上次出去玩怎么样'), '')
  assert.equal((await save(db,msg('d','周末玩完了，超级开心',13,'two'))),null)
 }finally{db.close()}
})

test('两个相对的「这周末」按当地历法分开；没说清是哪次不自动补到任一条',async()=>{
 const db=await open()
 try{
  const one=await save(db,msg('1','我这周末要出去玩',7),A,{timeZone:'Asia/Shanghai'})
  const same=await save(db,msg('2','我这周末要出去玩',10),A,{timeZone:'Asia/Shanghai'})
  const next=await save(db,msg('3','我这周末要出去玩',14),A,{timeZone:'Asia/Shanghai'})
  assert.equal(one.id,same.id);assert.notEqual(next.id,one.id)
  assert.equal(await save(db,msg('4','我买了装备',15,'unclear')),null)
  assert.equal(await save(db,msg('5','出去玩完了',20,'unclear')),null)
 }finally{db.close()}
})

test('新窗首轮可以衔接冷却中的未完生活线；旧窗、闲聊噪声与其他助手不豁免',async()=>{
 const db=await open()
 try{
  const start=await save(db,msg('trip','我这周末要出去玩',7))
  await save(db,msg('buy','我买了食材',8))
  const ledger=await memoryContinuityLedger(A,db)
  const now=Date.parse(day(9))
  const opts={now,cooldownMap:{['life:'+start.id]:now-1000},sessionId:'two'}
  const query='今天偷懒，不想干活'
  assert.equal(lifeMemoryContext(ledger,A,query,opts),'')
  assert.match(lifeMemoryContext(ledger,A,query,{...opts,freshWindow:true}),/食材已买/)
  assert.equal(lifeMemoryContext(ledger,A,query,{...opts,freshWindow:true,sessionId:'one'}),'')
  assert.equal(lifeMemoryContext(ledger,A,'火星上的温度多少',{...opts,freshWindow:true}),'')
  assert.equal(lifeMemoryContext(ledger,B,query,{...opts,freshWindow:true}),'')
  await save(db,msg('done','周末玩完了，超级开心',9,'two'))
  assert.equal(lifeMemoryContext(await memoryContinuityLedger(A,db),A,query,{...opts,freshWindow:true}),'')
 }finally{db.close()}
})
