import assert from 'node:assert/strict'
import test from 'node:test'
import 'fake-indexeddb/auto'
import {IDBFactory} from 'fake-indexeddb'
import {openMemoryDatabase,memoryTransaction,restoreLocalMemories} from '../src/memoryDatabase.mjs'
import {normalizeMemory} from '../src/memorySchema.mjs'
import {eligibleForRecall,recordMemoryRecall} from '../src/memoryActivity.mjs'
import {hasUnresolvedMemoryWork} from '../src/memoryWorkState.mjs'
import {parseLocalFactTurn,changeLocalMemoryFact,memoryContinuityLedger,memoryHistoryAllowed,pastFactContext,formatMemoryHandoff,availableHandoff,rememberMemoryHandoff} from '../src/memoryContinuity.mjs'

const at='2026-12-09T02:00:00.000Z', now=Date.parse('2026-12-12T02:00:00Z')
const person='assistant-one'
const testMemory=(id,content,extra={})=>normalizeMemory({id,person,title:content,content,scope:'private',category:'日常',
  lifecycle:'active',createdBy:'user',createdAt:at,updatedAt:at,occurredAt:at,keywords:'',...extra})
async function setup(rows){
  const db=await openMemoryDatabase(new IDBFactory())
  for(const row of rows)await memoryTransaction(row.person,(_rows,store)=>store.add(row),db)
  return db
}

test('事实变化保留原时间，旧事实退出日常召回，只能在有话题的明确回顾出现',async()=>{
 const old=testMemory('old','我喜欢喝茶。',{embedding:[0,1],embedModel:'m'})
 const db=await setup([old])
 try{
  const action=parseLocalFactTurn('我不喜欢喝茶了。')
  assert.ok(action)
  const result=await changeLocalMemoryFact(person,{...action,evidence:{sessionId:'chat-a',id:'change',at:new Date(now).toISOString(),text:'我不喜欢喝茶了。'}},{db,now})
  assert.equal(result.status,'saved')
  assert.equal(result.previous.occurredAt,at)
  assert.equal(result.record.previousFactId,old.id)
  assert.equal(result.previous.nextFactId,result.record.id)
  assert.equal(result.previous.embedding,undefined)
  assert.equal(result.record.embedding,undefined)
  assert.equal(eligibleForRecall(result.previous),false)
  assert.equal(recordMemoryRecall(result.previous),null)
  assert.equal(eligibleForRecall(result.record),true)
  assert.deepEqual(result.record.sourceMessageIds,['change'])
  const ledger=await memoryContinuityLedger(person,db)
  assert.equal(pastFactContext(ledger,person,'今天喝茶吗？'),'')
  assert.match(pastFactContext(ledger,person,'以前喝茶'),/喜欢喝茶/)
  assert.equal(pastFactContext(ledger,'assistant-other','以前喝茶'),'')
  assert.equal((await changeLocalMemoryFact(person,{...action,evidence:{sessionId:'chat-a',id:'change',at:new Date(now).toISOString(),text:'我不喜欢喝茶了。'}},{db,now})).status,'unchanged')
 } finally{db.close()}
})

test('明确纠错只撤回被唯一找到的记录，原始错话不再注入，旧备份不能把它变回来',async()=>{
 const old=testMemory('false','我去过南极旅行',{sourceConversationId:'oldchat',sourceMessageIds:['miss']})
 const db=await setup([old,testMemory('near','我去过南极海洋馆')])
 try{
  const command=parseLocalFactTurn('记忆纠错：我去过南极旅行')
  assert.equal((await changeLocalMemoryFact(person,command,{db,now})).status,'saved')
  const ledger=await memoryContinuityLedger(person,db)
  assert.equal(ledger[0].factState,'retracted')
  assert.equal(memoryHistoryAllowed({id:'miss',content:'当时说的错话'},'oldchat',ledger,{historyQuery:true}),false)
  assert.equal(memoryHistoryAllowed({id:'a',content:'我去过南极旅行。'},'chat2',ledger),false)
  assert.equal(memoryHistoryAllowed({id:'b',content:'我去过南极海洋馆'},'oldchat',ledger),true)
  assert.equal(pastFactContext(ledger,person,'以前南极旅行'),'')
  await restoreLocalMemories(JSON.stringify([old]),db)
  assert.equal((await memoryTransaction(person,undefined,db)).find(row=>row.id==='false').factState,'retracted')
 } finally{db.close()}
})

test('同词多条和私密来源不自动纠错；手动替代持久保留私密级别',async()=>{
 const old=testMemory('old','同一个标题')
 const db=await setup([old,testMemory('two','不同内容',{title:old.title}),testMemory('priv','一段个人记录')])
 try{
  assert.equal((await changeLocalMemoryFact(person,{kind:'retract',quote:old.title},{db,now})).status,'ambiguous')
  const denied=await changeLocalMemoryFact(person,{kind:'retract',quote:'一段个人记录'},{db,now,privateSource:row=>row.id==='priv'})
  assert.equal(denied.status,'missing')
  const edit=await changeLocalMemoryFact(person,{id:'priv',kind:'supersede',newContent:'更新后的私人状态'},{db,now,privateSource:row=>row.id==='priv'})
  assert.equal(edit.record.privacyLevel,'L3_intimate')
  assert.equal(parseLocalFactTurn('如果我不喜欢喝茶了？'),null)
 } finally{db.close()}
})

test('换窗接力只传同助手的来源、待跟进和时间；完成后不从旧标签复活',async()=>{
 const task=testMemory('task','下次核对展览门票',{keywords:'待跟进'})
 const hidden=testMemory('secret','不可跨窗公开',{keywords:'待跟进',privacyLevel:'L3_intimate'})
 const db=await setup([task,hidden])
 const map=new Map()
 const storage={getItem:key=>map.get(key)||null,setItem:(key,value)=>map.set(key,value)}
 const prior={id:'prior',updatedAt:at,messages:[{id:'p',role:'user',at,content:'还有个展览的事'}]}
 try{
  rememberMemoryHandoff(storage,person,'prior',prior.messages[0])
  assert.doesNotMatch([...map.values()].join(),/展览/)
  const ledger=await memoryContinuityLedger(person,db)
  const opening=availableHandoff(storage,person,'next',[prior],[],now)
  const prompt=formatMemoryHandoff(opening,ledger,person)
  assert.match(prompt,/下次核对展览门票/)
  assert.match(prompt,/2026-12-09/)
  assert.doesNotMatch(prompt,/不可跨窗公开/)
  assert.equal(formatMemoryHandoff(opening,ledger,'assistant-other'),'')
  assert.equal(formatMemoryHandoff(availableHandoff(storage,person,'next',[{...prior,archived:true}],[],now),ledger,person).includes('上次用户原话'),false)
  assert.equal(availableHandoff(storage,person,'prior',[prior],[{role:'user',at:new Date(now-1200).toISOString()}],now),null)
  const done=await changeLocalMemoryFact(person,{kind:'work',id:'task',workState:'closed'},{db,now})
  assert.equal(hasUnresolvedMemoryWork(done.previous),false)
  assert.doesNotMatch(formatMemoryHandoff(opening,await memoryContinuityLedger(person,db),person),/下次核对展览门票/)
 } finally{db.close()}
})
