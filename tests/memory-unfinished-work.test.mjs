import test from 'node:test'
import assert from 'node:assert/strict'
import {DatabaseSync} from 'node:sqlite'
import 'fake-indexeddb/auto'
import {hasUnresolvedMemoryWork} from '../src/memoryWorkState.mjs'
import {tierForMemory,softArchiveMemory} from '../src/memoryActivity.mjs'
import {memoryTransaction,restoreLocalMemories} from '../src/memoryDatabase.mjs'
import {normalizeMemory} from '../src/memorySchema.mjs'
import {collectLocalMemoryMaterial,runLocalMemoryMaintenance,tidyMemoryLibrary} from '../src/memoryLocalOrganize.mjs'
import {claimDreamJob,completeDreamJob,readDreamDashboard} from '../src/dreamStore.mjs'
import {SQLiteMemoryProvider,importMemoryRecords,initMemoryStore} from '../src/server/agent/MemoryStore.mjs'
import {collectNewMaterialFromState} from '../src/server/agent/MemoryAutoOrganize.mjs'
import {localHandle} from '../src/localBackend.mjs'

const data=new Map()
globalThis.localStorage={getItem:key=>data.get(key)??null,setItem:(key,value)=>data.set(key,String(value)),removeItem:key=>data.delete(key)}

const date='2026-01-01T00:00:00.000Z'
const now=Date.parse('2026-12-01T00:00:00.000Z')
const row=(person,id,patch={})=>({person,id,scope:'private',lifecycle:'active',title:'事项 '+id,content:'检查升级备份',
  category:'项目进度',keywords:'',occurredAt:date,createdAt:date,updatedAt:date,...patch})
const config={autoMerge:true,archiveAfterDays:7}

test('只依据明确事项标记；显式已解决可解除历史标签保护',()=>{
  for(const record of [
    {title:'【未解决】备份验证'},{keywords:'Android，待跟进，恢复'},
    {content:'Android 恢复测试。\n状态：进行中'},{category:'unfinished_thread'},
    {resolutionStatus:'in progress'},{tags:['#pending']},{resolutionStatus:'resolved',currentState:{status:'未解决'}},
  ])assert.equal(hasUnresolvedMemoryWork(record),true,JSON.stringify(record))
  for(const record of [
    {content:'对话记载，该事项曾经进行中，但现在已解决。'},
    {category:'待办',taskStatus:'已解决'},{category:'待办',keywords:'已完成'},
    {title:'【待跟进】检查',content:'备份已核验。\n状态：已解决。'},
  ])assert.equal(hasUnresolvedMemoryWork(record),false,JSON.stringify(record))
  const protectedRow=normalizeMemory(row('a','open',{keywords:'未解决'}))
  assert.equal(tierForMemory(protectedRow,now),'hot')
  assert.equal(softArchiveMemory(protectedRow,now),protectedRow)
  assert.equal(softArchiveMemory(normalizeMemory(row('a','closed',{category:'待办',keywords:'已解决'})),now).tier,'archived')
})

test('本机维护：未完事项同时跳过自动去重和超期归档，已解决照常流转',async()=>{
  const person='assistant-archive-local'
  await restoreLocalMemories(JSON.stringify([
    row(person,'a-open',{title:'未解决：备份验证',createdBy:'user'}),
    row(person,'b-open',{keywords:'备份、待跟进'}),
    row(person,'c-closed',{content:'云备份测试',category:'待办',keywords:'已解决'}),
    row('assistant-archive-local-other','other',{keywords:'进行中'}),
  ]))
  assert.deepEqual(await runLocalMemoryMaintenance(person,config,now),{merged:0,archived:1})
  const byId=new Map((await memoryTransaction(person)).map(item=>[item.id,item]))
  for(const id of ['a-open','b-open']){
    assert.equal(byId.get(id).lifecycle,'active')
    assert.equal(byId.get(id).tier,'hot')
  }
  assert.equal(byId.get('c-closed').lifecycle,'archived')
  assert.equal((await memoryTransaction('assistant-archive-local-other'))[0].lifecycle,'active')
})

test('服务器 SQLite 的维护同样保护未完事项，但允许显式手动归档',()=>{
  const db=new DatabaseSync(':memory:')
  try{
    initMemoryStore(db)
    const person='assistant-archive-server',other='assistant-other'
    importMemoryRecords(db,person,[
      row(person,'a-open',{title:'【待跟进】收尾',createdBy:'user'}),
      row(person,'b-open',{keywords:'进行中'}),
      row(person,'c-done',{content:'专项检查',category:'待办',keywords:'已完成'}),
    ])
    importMemoryRecords(db,other,[row(other,'other',{keywords:'待跟进'})])
    const provider=SQLiteMemoryProvider(db)
    assert.deepEqual(provider.maintain(person,config,now),{merged:0,archived:1})
    assert.deepEqual(provider.list({person,lifecycle:'active'}).map(r=>r.id).sort(),['a-open','b-open'])
    assert.equal(provider.get('c-done').lifecycle,'archived')
    assert.equal(provider.get('other').lifecycle,'active')
    assert.equal(provider.archive('b-open').lifecycle,'archived')
  } finally { db.close() }
})

test('梦境整理：保护合并双方；解析或词义相似度不能越过未解决状态',async()=>{
  const person='assistant-archive-dream',other='assistant-archive-dream-other'
  const source=(id)=>({sourceConversationId:'s',sourceMessageIds:[id]})
  await restoreLocalMemories(JSON.stringify([
    row(person,'left',source('u1')),row(person,'right',{...source('u2'),keywords:'未解决'}),
    row(person,'left-open',{...source('u3'),keywords:'待跟进'}),row(person,'right-new',source('u4')),
    row(other,'other',{...source('u2'),keywords:'未解决'}),
  ]))
  const evidence=['u1','u2','u3','u4'].map(id=>({id,sessionId:'s',role:'user',at:date,content:'检查升级备份'}))
  const job=await claimDreamJob(person,{id:'job-1',owner:'worker',now})
  assert.ok(await completeDreamJob(person,job,{
    facts:{consolidations:[
      {targetId:'left',sourceId:'right',confidence:.99,keep:'source',evidenceMessageIds:['u1','u2']},
      {targetId:'left-open',sourceId:'right-new',confidence:.99,keep:'source',evidenceMessageIds:['u3','u4']},
    ],traits:[],summaries:[]},dream:{monologue:'我立在窗边。小灯亮了。',summary:'灯亮了'},mode:'full',reason:'',evidence,similarity:()=>1,now,
  }))
  const view=await readDreamDashboard(person)
  assert.deepEqual(view.jobs[0].counts,{merged:0,observed:2,linked:0})
  assert.deepEqual(view.relations.map(rel=>rel.decision),['observe','observe'])
  assert.equal((await memoryTransaction(person)).filter(r=>r.lifecycle==='active'&&!r.supersededBy).length,4)
  assert.equal((await memoryTransaction(other))[0].lifecycle,'active')
})

test('整理发模型前排除未完事项；模型响应期间添加的标记在真实写事务中再校验',async()=>{
  const person='assistant-archive-tidy'
  const create=async(title,keywords='')=>(await (await localHandle('/api/memory/records',{method:'POST',body:JSON.stringify({
    person,title,content:title+'正文',keywords,lifecycle:'active',
  })})).json()).record
  const before=await create('已有事项','未解决'), race=await create('并发事项')
  const result=await tidyMemoryLibrary({
    person,records:[before,race],requestChat:async input=>{
      assert.doesNotMatch(JSON.stringify(input),/已有事项/)
      const patch=await localHandle('/api/memory/records/'+race.id,{method:'PATCH',body:JSON.stringify({person,keywords:'待跟进'})})
      assert.equal(patch.status,200)
      return Response.json({choices:[{message:{content:JSON.stringify([{title:'整理写入',content:'并发事项正文改写',sources:[race.id]}])}}]})
    },
  })
  assert.equal(result.archived,0)
  assert.equal((await memoryTransaction(person)).find(r=>r.id===race.id).lifecycle,'active')
  const moved=await localHandle('/api/memory/records/'+race.id+'/transition',{method:'POST',body:JSON.stringify({person,lifecycle:'archived'})})
  assert.equal((await moved.json()).record.lifecycle,'archived')
})

test('本机和服务器后台抽取排除高敏感回合，不把正文送往整理模型',()=>{
  const p='assistant-archive-private', messages=[
    {id:'secret',at:date,role:'user',content:'私人语境保留条目',privacyLevel:'L3_intimate'},
    {id:'ordinary',at:date,role:'user',content:'今天照常工作'},
  ];
  const conversations=[{id:'memory-auto',updatedAt:date,messages}]
  assert.deepEqual(collectLocalMemoryMaterial(conversations).map(row=>row.id),['ordinary'])
  assert.deepEqual(collectNewMaterialFromState({conversations:{[p]:conversations}},p).messages.map(row=>row.content),['今天照常工作'])
})
