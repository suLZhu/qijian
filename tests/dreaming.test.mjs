import test from 'node:test'
import assert from 'node:assert/strict'
import 'fake-indexeddb/auto'
import { claimDreamJob, completeDreamJob, editDreamTrait, readDreamDashboard, restoreDreamData } from '../src/dreamStore.mjs'
import { collectDreamEvidence, consolidationDecision, isDreamQuery, proceduralContext, traitEvidence, dreamScheduledDay } from '../src/dreamRules.mjs'
import { memorySimilarity, runDreamJob, shouldStartDream } from '../src/dreamRunner.mjs'
import { memoryTransaction, restoreLocalMemories } from '../src/memoryDatabase.mjs'
import { buildBackupPayload } from '../src/backupService.mjs'
import { selectMemoryRecall } from '../src/memoryRecall.mjs'

const storage=new Map()
globalThis.localStorage={getItem:key=>storage.get(key) ?? null,setItem:(key,value)=>storage.set(key,value)}
const date='2026-10-01T08:00:00Z'
const now=Date.parse(date)+100000
const conversations=[{id:'s',messages:[
  {id:'u1',role:'user',content:'我喜欢茉莉花茶',at:date},
  {id:'u2',role:'user',content:'我喜欢茉莉花茶，工作累的时候希望先安静一会',at:date},
  {id:'u3',role:'user',content:'不要告诉别人，这是我的隐私',at:date},
  {id:'a1',role:'assistant',content:'我记下了',at:date},
  {id:'fiction',role:'assistant',content:'梦见大海漂到房间',at:date,nonFactual:true},
]}]
const evidence=collectDreamEvidence(conversations)
const facts={consolidations:[],traits:[],summaries:[]}
const dream={monologue:'我踩过月光。纸船在窗边停了一夜。',summary:'本次整理记录'}
const model=value=>Response.json({choices:[{message:{content:JSON.stringify(value)}}]})
const addMemory=(person,id,sourceId,content)=>({id,person,title:id,content,lifecycle:'active',sourceConversationId:'s',sourceMessageIds:[sourceId],updatedAt:date})

test('置信度阈值严格，否定冲突与文学材料不能伪装成事实',()=>{
  assert.equal(consolidationDecision(1,0.91),'merge')
  assert.equal(consolidationDecision(0.9,1),'observe')
  assert.equal(consolidationDecision(1,0.7),'observe')
  assert.equal(consolidationDecision(1,0.69),'link')
  assert.equal(memorySimilarity({content:'我喜欢茉莉花茶'},{content:'我不喜欢茉莉花茶'}),0)
  assert.equal(evidence.some(row=>row.id==='fiction'),false)
  assert.equal(isDreamQuery('你梦到什么了'),true)
  assert.equal(isDreamQuery('我们真的去过那片海吗'),false)
  assert.deepEqual(selectMemoryRecall([{id:'fiction',title:'大海',content:'梦见大海',keywords:'大海',lifecycle:'active',nonFactual:true}], '大海').hits,[])
})

test('整固在同一事务内保留旧状态与原始证据，观察和关联不合并',async()=>{
  const person='merge'
  const rows=[
    addMemory(person,'m1','u1','我喜欢茉莉花茶'),addMemory(person,'m2','u2','我喜欢茉莉花茶'),
    addMemory(person,'o1','u1','偏好一'),addMemory(person,'o2','u2','偏好二'),
    addMemory(person,'l1','u1','关联一'),addMemory(person,'l2','u2','关联二'),
  ]
  await restoreLocalMemories(JSON.stringify(rows))
  const job=await claimDreamJob(person,{id:'turn',owner:'worker',now,manual:true})
  assert.equal(await claimDreamJob(person,{id:'turn',owner:'race',now,manual:true}),null)
  const proposal=(targetId,sourceId,confidence)=>({targetId,sourceId,confidence,evidenceMessageIds:['u1','u2']})
  await completeDreamJob(person,job,{
    facts:{...facts,consolidations:[proposal('m1','m2',.96),proposal('o1','o2',.8),proposal('l1','l2',.6)]},
    dream,mode:'full',reason:'',evidence,similarity:()=>1,now,
  })
  const view=await readDreamDashboard(person)
  assert.deepEqual(view.jobs[0].counts,{merged:1,observed:1,linked:1})
  assert.equal(view.notes[0].nonFactual,true)
  assert.equal(view.notes[0].relations.length,3)
  assert.deepEqual(view.notes[0].relations[0].evidence.map(ref=>[ref.sessionId,ref.id]),[['s','u1'],['s','u2']])
  const items=await memoryTransaction(person)
  assert.deepEqual(items.find(row=>row.id==='m1').history.at(-1).evidenceMessageIds,['u1','u2'])
  assert.equal(items.find(row=>row.id==='m2').supersededBy,'m1')
  assert.equal(items.find(row=>row.id==='o2').lifecycle,'active')
  assert.equal(items.find(row=>row.id==='l2').lifecycle,'active')
  assert.equal(items.length,6)
  assert.equal((await readDreamDashboard('different')).notes.length,0)
  assert.equal(await completeDreamJob(person,job,{facts,dream,mode:'full',evidence,similarity:()=>1,now}),false)
})

test('画像证据状态机可确认、修订、删除，拒绝与隐私优先',async()=>{
  const person='profile'
  const ids=new Map(evidence.map(ref=>[ref.id,ref]))
  assert.equal(traitEvidence('user','indirect',['u2','u3'],ids),null)
  assert.equal(traitEvidence('user','routine',['a1'],ids),null)
  assert.equal(traitEvidence('user','routine',['nonexistent'],ids),null)
  const job=await claimDreamJob(person,{id:'trait',owner:'worker',now})
  const traits=[
    {subject:'user',kind:'preference',statement:'喝茉莉花茶',evidenceMessageIds:['u1']},
    {subject:'assistant',kind:'growth',statement:'会记下用户偏好',evidenceMessageIds:['a1']},
    {subject:'relationship',kind:'procedure',statement:'先安静陪一会',trigger:'累',evidenceMessageIds:['u1','u2']},
    {subject:'user',kind:'indirect',statement:'隐私时应当反过来理解',evidenceMessageIds:['u2','u3']},
  ]
  await completeDreamJob(person,job,{facts:{...facts,traits},dream,mode:'basic',evidence,similarity:()=>1,now})
  const view=await readDreamDashboard(person)
  assert.equal(view.traits.length,3)
  assert.equal(proceduralContext(view.traits,'我累了').length,1)
  assert.deepEqual(proceduralContext(view.traits,'我累了，别这样'),[])
  assert.deepEqual(proceduralContext(view.traits,'我累了，但这涉及隐私'),[])
  const user=view.traits.find(row=>row.subject==='user')
  assert.equal(user.status,'candidate')
  await editDreamTrait(person,{id:user.id,subject:'user',action:'confirm'})
  assert.equal((await readDreamDashboard(person)).traits.find(row=>row.id===user.id).status,'confirmed')
  await editDreamTrait(person,{id:user.id,subject:'user',action:'correct',statement:'现在喜欢乌龙茶'})
  const corrected=(await readDreamDashboard(person)).traits.find(row=>row.statement==='现在喜欢乌龙茶')
  assert.equal(corrected.status,'confirmed')
  assert.deepEqual(corrected.evidenceMessageIds,['u1'])
  await editDreamTrait(person,{id:corrected.id,subject:'user',action:'delete'})
  assert.equal((await readDreamDashboard(person)).traits.find(row=>row.id===user.id).status,'superseded')
  assert.equal((await readDreamDashboard(person)).traits.some(row=>row.id===corrected.id),false)
  assert.ok((await readDreamDashboard(person,undefined,undefined,true)).traits.find(row=>row.id===corrected.id).deletedAt)
  await editDreamTrait(person,{id:corrected.id,subject:'user',action:'restore'})
  assert.equal((await readDreamDashboard(person)).traits.find(row=>row.id===corrected.id).status,'confirmed')
})

test('离线任务持久等候，恢复后同一任务补跑，可降级主模型或进入完整模式',async()=>{
  const person='retry'
  let time=now
  const calls=[]
  const options={
    person,conversations,schedule:{dreamEnabled:true,dreamTime:'00:00'},now:()=>time,probeEmbedding:async()=>false,
    preferred:{vendorId:'aux',model:'organizer'},
    request:async(body,slot,trigger)=>{
      calls.push({body,slot,trigger})
      return new Response('',{status:503})
    },
  }
  assert.equal((await runDreamJob(options)).mode,'offline')
  assert.equal(calls.length,2)
  assert.equal(await runDreamJob({...options,manual:false}),null)
  time+=61000
  const result=await runDreamJob({...options,manual:false,request:async(body,slot,trigger)=>{
    assert.equal(body.messages[1].content.includes('fiction'),false)
    return slot ? new Response('',{status:503}) : model(trigger.includes('文学') ? dream : {...facts,summaries:[{title:'茶',summary:'喜欢茉莉花茶',evidenceMessageIds:['u1']}]})
  }})
  assert.equal(result.mode,'basic')
  const view=await readDreamDashboard(person)
  assert.equal(view.jobs.length,1)
  assert.equal(view.jobs[0].attempts,2)
  assert.equal(view.notes.length,1)
  assert.equal((await memoryTransaction(person))[0].lifecycle,'candidate')
  assert.equal(await runDreamJob(options),null)
  assert.equal((await runDreamJob({...options,person:'full',manual:true,probeEmbedding:async()=>true,request:async(body,slot,trigger)=> {
    assert.equal(slot.model,'organizer')
    return model(trigger.includes('文学') ? dream : facts)
  }})).mode,'full')
  assert.equal(shouldStartDream([],evidence,time-1000,time),false)
})

test('备份保留独立梦境，并拒绝导入未标记虚构的记录',async()=>{
  const payload=await buildBackupPayload('memory',['merge'],{localMode:true})
  const stored=payload.data.dreaming.dreamNotes.find(row=>row.assistantId==='merge')
  assert.equal(stored.nonFactual,true)
  await assert.rejects(restoreDreamData({dreamNotes:[{...stored,nonFactual:false}]}),/虚构/)
  const undo=await restoreDreamData({dreamNotes:[{...stored,id:'restored'}]})
  assert.equal((await readDreamDashboard('merge')).notes.length,2)
  await undo()
  assert.equal((await readDreamDashboard('merge')).notes.length,1)
})

test('明确更新偏好时旧画像保留修订链，模糊变化不能覆盖',async()=>{
  const person='changed-preference'
  const initial=await claimDreamJob(person,{id:'first',owner:'worker',now})
  const trait={subject:'user',kind:'preference',statement:'喜欢茉莉花茶',evidenceMessageIds:['u1','u2']}
  await completeDreamJob(person,initial,{facts:{...facts,traits:[trait]},mode:'full',evidence,similarity:()=>1,now})
  const prior=(await readDreamDashboard(person)).traits[0]
  const next=await claimDreamJob(person,{id:'second',owner:'worker',now:now+1})
  await completeDreamJob(person,next,{facts:{...facts,traits:[{...trait,statement:'只喝乌龙茶',replacesTraitId:prior.id,evidenceMessageIds:['u4']}]},
    mode:'full',evidence:[...evidence,{id:'u4',sessionId:'s',role:'user',content:'现在只喝乌龙茶',at:date}],similarity:()=>1,now:now+1})
  const rows=(await readDreamDashboard(person)).traits
  const replacement=rows.find(row=>row.statement==='只喝乌龙茶')
  assert.equal(replacement.status,'confirmed')
  assert.equal(replacement.replaces,prior.id)
  assert.equal(rows.find(row=>row.id===prior.id).supersededBy,replacement.id)
})

test('模型运行期间删除或编辑原话时拒绝写入这条证据及文学派生',async()=>{
  const person='removed-evidence'
  await runDreamJob({
    person,conversations,manual:true,now:()=>now,
    readCurrentEvidence:()=>evidence.filter(ref=>ref.id !== 'u1'),
    request:async(body,slot,trigger)=>model(trigger.includes('文学') ? dream :
      {...facts,summaries:[{title:'茶',summary:'喜欢茉莉花茶',evidenceMessageIds:['u1']}]}),
  })
  assert.deepEqual(await memoryTransaction(person),[])
  assert.deepEqual((await readDreamDashboard(person)).notes,[])
})

test('事实画像提炼使用精确分区和来源回合的主次情绪，梦境上下文不会作为证据',async()=>{
  const {saveTurnEmotion}=await import('../src/emotionStore.mjs')
  const person='emotion-evidence'
  const partition={workspaceId:'work-two',userId:'user-two',personaVersion:'2'}
  const state={primaryEmotion:'戏谑',secondaryEmotion:'妒意',emotionIntensity:4,innerPhrase:'想靠近你'}
  await saveTurnEmotion({assistantId:person,sessionId:'second',assistantMessageId:'a1',turnOrder:1,state,partition})
  await saveTurnEmotion({assistantId:person,sessionId:'second',assistantMessageId:'a1',turnOrder:2,state:{...state,primaryEmotion:'思念'}})
  const ref={id:'a1',role:'assistant',content:'这是当前文案',at:date}
  let sent
  await runDreamJob({person,partition,conversations:[...conversations,{...partition,id:'second',messages:[ref,{...ref,id:'fiction-two',nonFactual:true}]}],
    request:async(body,slot,trigger)=>{
      if(trigger.includes('文学'))return model(dream)
      sent=JSON.parse(body.messages[1].content)
      return model(facts)
    },manual:true,now:()=>now})
  assert.deepEqual(sent.evidence,[{id:'a1',sessionId:'second',role:'assistant',content:ref.content,at:date,emotion:{primaryEmotion:'戏谑',secondaryEmotion:'妒意',intensity:4}}])
  assert.equal((await readDreamDashboard(person)).jobs.length,0)
  assert.equal((await readDreamDashboard(person,undefined,partition)).notes.length,1)
})

test('服务端自动记忆排除已标记的文学回顾',async()=>{
  const {collectNewMaterialFromState}=await import('../src/server/agent/MemoryAutoOrganize.mjs')
  const person='assistant-factual'
  assert.ok(collectNewMaterialFromState({conversations:{[person]:conversations}},person).messages.every(row=>!row.content.includes('大海')))
})


test('每天按助手的本地时间启动、重开不重跑、无新增不调用模型',async()=>{
  const day=new Date(2026,11,10,0,0,0)
  let time=+new Date(2026,11,10,2,59)
  const schedule={dreamEnabled:true,dreamTime:'03:00'}
  const person='daily-scheduled',calls=[]
  const input={person,conversations,schedule,now:()=>time,request:async(body,slot,trigger)=>{
    calls.push(trigger)
    return model(trigger.includes('文学')?dream:facts)
  }}
  assert.equal(dreamScheduledDay(schedule,time),null)
  assert.equal(await runDreamJob(input),null)
  time=+new Date(2026,11,10,4,20)
  assert.equal(dreamScheduledDay(schedule,time),'2026-12-10')
  assert.equal(await runDreamJob({...input,schedule:{...schedule,dreamEnabled:false}}),null)
  assert.equal(await runDreamJob({...input,lastActivity:time-1000}),null)
  assert.equal(calls.length,0)
  const [one,two]=await Promise.all([runDreamJob(input),runDreamJob(input)])
  assert.equal([one,two].filter(Boolean).length,1)
  assert.equal(calls.length,2)
  assert.equal(await runDreamJob(input),null)
  time=+new Date(2026,11,11,4,20)
  assert.equal(await runDreamJob(input),null,'无新材料不应重跑')
  const added={id:'next-day',at:day.toISOString(),role:'user',content:'今天有新的事'}
  const next=[{id:'next',messages:[added]}]
  assert.equal((await runDreamJob({...input,conversations:next})).status,'success')
  assert.equal(calls.length,4)
  const job=(await readDreamDashboard(person)).jobs[0]
  assert.equal(job.scheduleDay,'2026-12-11')
  assert.equal((await runDreamJob({...input,person:'another-clock',schedule:{...schedule,dreamTime:'06:00'}})),null)
  // Manual runs don't depend on the automatic switch or daily time.
  assert.equal((await runDreamJob({...input,person:'manual-clock',manual:true,schedule:{...schedule,dreamEnabled:false}})).status,'success')
})

test('定时任务重试有上限、不补昨天的任务，失败不会写入梦记',async()=>{
  const person='daily-capped',schedule={dreamEnabled:true,dreamTime:'01:00'}
  let time=+new Date(2026,11,15,2),calls=0
  const input={person,conversations,schedule,now:()=>time,request:async()=>{
    calls++
    return new Response('',{status:503})
  }}
  for(let i=0;i<3;i++){
    assert.equal((await runDreamJob(input)).status,'queued')
    assert.equal(await runDreamJob(input),null)
    time+=61000
  }
  assert.equal(await runDreamJob(input),null)
  assert.equal(calls,3)
  time=+new Date(2026,11,16,2)
  assert.equal((await runDreamJob(input)).status,'queued')
  const state=await readDreamDashboard(person)
  assert.equal(state.notes.length,0)
  assert.deepEqual(state.jobs.map(j=>[j.scheduleDay,j.attempts]),[['2026-12-16',1],['2026-12-15',3]])
})
