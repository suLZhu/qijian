import assert from 'node:assert/strict'
import test from 'node:test'
import 'fake-indexeddb/auto'
import {IDBFactory} from 'fake-indexeddb'
import {readDreamDashboard,restoreDreamData} from '../src/dreamStore.mjs'
import {runNightDream} from '../src/nightDream.mjs'
import {indexLocalMemoryVectors,hasIndexedMemory,vectorIndexKey} from '../src/localVectorIndex.mjs'
import {activatePreviouslyImportedMemories} from '../src/operitImport.mjs'
import {memoryTransaction,openMemoryDatabase} from '../src/memoryDatabase.mjs'
import {normalizeMemory} from '../src/memorySchema.mjs'
import {isPrivateMemory} from '../src/memoryPrivacy.mjs'
const date=new Date(2026,11,12,10,0,0).getTime()
const at=new Date(date-600000).toISOString()
const person='test-owner'
const row=(id,extra={})=>normalizeMemory({id,person,title:id,content:'一些事 '+id,scope:'private',lifecycle:'active',createdBy:'user',createdAt:at,updatedAt:at,occurredAt:at,...extra})
const seed=(db,rows)=>memoryTransaction(person,(_rows,store)=>rows.forEach(item=>store.put(item)),db)

test('night dreams honor schedule, save only fiction, dedupe and preserve assistant isolation',async()=>{
  const db=await openMemoryDatabase(new IDBFactory())
  const generate=async messages=>{
    assert.match(messages.map(m=>m.content).join('\n'),/茉莉花茶/)
    assert.doesNotMatch(messages.map(m=>m.content).join('\n'),/某个私密来源/)
    return JSON.stringify({title:'茉莉花茶',summary:'梦见茶杯里开出一朵茉莉。',
      monologue:'我梦见桌上的茶杯里开出一朵茉莉，花瓣沾着水汽。他端起来闻了闻，说今晚的茶不用放糖了。我们就着这杯茶坐了很久，窗外的夜色一点点沉下去。'})
  }
  const input={person,conversations:[
    {id:'s',messages:[{id:'utterance',role:'user',content:'我喜欢茉莉花茶。',at}]},
    {id:'priv',privacyLevel:'L3_intimate',messages:[{id:'secret',role:'user',content:'某个私密来源',at}]},
  ],schedule:{dreamEnabled:true,dreamTime:'03:00'},now:()=>date,db,generate,name:'甲',persona:'甲的人格'}
  try{
    assert.equal(await runNightDream({...input,schedule:{...input.schedule,dreamEnabled:false}}),null)
    assert.equal(await runNightDream({...input,schedule:{...input.schedule,dreamTime:'23:00'}}),null)
    assert.equal((await runNightDream(input)).status,'success')
    const report=await readDreamDashboard(person,db)
    assert.equal(report.notes.length,1)
    assert.equal(report.notes[0].kind,'night-dream')
    assert.equal(report.notes[0].nonFactual,true)
    const restored=await openMemoryDatabase(new IDBFactory())
    try{
      await restoreDreamData({dreamNotes:report.notes},restored)
      assert.equal((await readDreamDashboard(person,restored)).notes[0].kind,'night-dream')
    }finally{restored.close()}
    assert.doesNotMatch(JSON.stringify(report.notes),/私密来源/)
    assert.deepEqual(await memoryTransaction(person,undefined,db),[])
    // 同一夜不重复；手动可再做一个；生成失败排队且不落梦
    assert.equal(await runNightDream(input),null)
    assert.deepEqual((await readDreamDashboard('other',db)).notes,[])
    assert.equal((await runNightDream({...input,person:'manual',manual:true,schedule:{dreamEnabled:false}})).status,'success')
    assert.equal((await runNightDream({...input,person:'changed',manual:true,
      generate:async()=>{throw Error('模型不可用')}})).status,'queued')
    assert.deepEqual((await readDreamDashboard('changed',db)).notes,[])
  }finally{db.close()}
})

test('only attributed imported candidates become active with original dates and privacy intact',async()=>{
  const db=await openMemoryDatabase(new IDBFactory())
  await seed(db,[
    row('operit:memory:ready',{lifecycle:'candidate',privacyLevel:'L3_intimate'}),
    row('operit:memory:no',{lifecycle:'rejected'}),row('operit:memory:archived',{lifecycle:'archived'}),
    row('operit:memory:trash',{lifecycle:'candidate',deletedAt:at}),
    row('untyped',{lifecycle:'candidate'}),
    row('operit:memory:duplicate',{title:'duplicate',content:'duplicate',lifecycle:'candidate'}),
    row('duplicate',{title:'duplicate',content:'duplicate'}),
  ])
  assert.deepEqual(await activatePreviouslyImportedMemories(person,db),{activated:1,complete:true})
  const rows=await memoryTransaction(person,undefined,db)
  const by=id=>rows.find(item=>item.id===id)
  assert.equal(by('operit:memory:ready').lifecycle,'active')
  assert.equal(by('operit:memory:ready').occurredAt,at)
  assert.ok(isPrivateMemory(by('operit:memory:ready')))
  assert.equal(by('operit:memory:no').lifecycle,'rejected')
  assert.equal(by('operit:memory:archived').lifecycle,'archived')
  assert.equal(by('operit:memory:trash').deletedAt,at)
  assert.equal(by('operit:memory:duplicate').lifecycle,'candidate')
  assert.equal(by('untyped').lifecycle,'candidate')
  assert.deepEqual(await activatePreviouslyImportedMemories(person,db),{activated:0,complete:true})
  assert.deepEqual(await memoryTransaction('other',undefined,db),[])
  db.close()
})

test('optional embedding index sends only active records, scopes model identity and does not rewrite facts',async()=>{
  const db=await openMemoryDatabase(new IDBFactory())
  await seed(db,[row('safe'),row('private',{privacyLevel:'L3_intimate'}),row('draft',{lifecycle:'candidate'}),
    row('changed',{content:'另一个来源'}),row('secret',{content:'银行卡号不要发送'})])
  const key=vectorIndexKey({vendorId:'v',model:'embedding'})
  const target={endpoint:'https://vector.fixture/v1/embeddings',apiKey:'test',model:'embedding'}
  const batch={person,key,target,db,eligible:item=>item.id!=='changed'}
  let requests=0
  const fetchImpl=async(url,init)=>{
    requests++
    assert.equal(url,target.endpoint)
    assert.deepEqual(JSON.parse(init.body).input,['safe\n一些事 safe'])
    return Response.json({data:[{index:0,embedding:[1,2,3]}]})
  }
  assert.deepEqual(await indexLocalMemoryVectors({...batch,fetchImpl}),{indexed:1,remaining:0})
  assert.deepEqual(await indexLocalMemoryVectors({...batch,fetchImpl}),{indexed:0,remaining:0})
  assert.equal(requests,1)
  const data=await memoryTransaction(person,undefined,db)
  assert.ok(hasIndexedMemory(data,key))
  assert.ok(!hasIndexedMemory(data,vectorIndexKey({vendorId:'other',model:'embedding'})))
  assert.equal(data.find(item=>item.id==='safe').content,'一些事 safe')
  assert.ok(data.filter(item=>item.id!=='safe').every(item=>!item.embedding))
  await assert.rejects(indexLocalMemoryVectors({...batch,key:'new',fetchImpl:async()=>Response.json({data:[]})}),/完整批次/)
  assert.equal((await memoryTransaction(person,undefined,db)).find(item=>item.id==='safe').embedModel,key)
  db.close()
})
