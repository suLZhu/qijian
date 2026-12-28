import test from 'node:test'
import assert from 'node:assert/strict'
import { IDBFactory } from 'fake-indexeddb'
import * as C from '../src/memoryCore.mjs'
import { readCoreState, readIdentityCard, saveCoreState, coreKey, convergeLocalMemorySnapshot, migrateLegacyMemoryOnce } from '../src/memoryCoreStore.mjs'
import { openMemoryDatabase, MEMORY_DATABASE } from '../src/memoryDatabase.mjs'
import { readVectorConfig, writeVectorConfig, vectorConfigKey } from '../src/vectorRecall.mjs'
import { STATE_KEY, __resetIdbStateForTests } from '../src/idbStateStore.mjs'
import { localHandle } from '../src/localBackend.mjs'

const storage = (initial={}) => {const map = new Map(Object.entries(initial));return {
  get length(){return map.size}, key:i=>[...map.keys()][i]??null,
  getItem:k=>map.get(k)??null,setItem:(k,v)=>map.set(k,String(v)),removeItem:k=>map.delete(k)
}}
const append=(state,id,text,at,extra={})=>C.appendRecord(state,{id,text,at,...extra}).state
const person='assistant-a'

test('身份卡明确纠正可落盘；时间任务、裸动作、引述、第三人称不写身份卡',()=>{
  const original=C.setIdentityField(C.blankIdentityCard(),'callName','小顾').card
  for(const phrase of ['明早叫我起床','叫我起床','不要叫我起床','明晚提醒我叫我吃饭','他让我叫我小明','“叫我小顾”','我说过叫我小明','他说不要叫我先生，叫我小顺','如果我让你叫我小顾','我叫你帮忙']){
    const r=C.applyIdentityCorrection(original,phrase)
    assert.equal(r.applied,null,phrase);assert.deepEqual(r.card,original)
  }
  const set=C.applyIdentityCorrection(original,'以后叫我「山月」')
  assert.equal(set.card.fields.callName,'山月')
  assert.match(set.applied.receipt,/山月/)
  const changed=C.applyIdentityCorrection(set.card,'不要叫我先生，叫我小顺')
  assert.equal(changed.card.fields.callName,'小顺')
  assert.deepEqual(changed.card.bannedCallNames,['先生'])
  assert.equal(C.applyIdentityCorrection(changed.card,'我的名字是顾惟').card.fields.name,'顾惟')
})

test('两个同文不同事件都保留，同 ID 改正文只保留新版本，旧来源 ID 收口',()=>{
  let a=append({},'event-1','给车充电',1000)
  a=append(a,'event-2','给车充电',700000)
  assert.equal(a.records.length,2)
  const rapid=append(a,'event-3','给车充电',700001)
  assert.equal(rapid.records.length,3, '明确 ID 优先于短时同文去重')
  const self=C.mergeCoreStates(a,a)
  assert.deepEqual(self.records.map(r=>r.id),['event-1','event-2'])
  const edit=structuredClone(a);edit.records[0].text='给车充电完成';edit.records[0].updatedAtMs=2000
  assert.deepEqual(C.mergeCoreStates(a,edit).records.map(r=>[r.id,r.text]),[['event-1','给车充电完成'],['event-2','给车充电']])
  const legacyA=append({},'x','旧条目',1000,{legacyId:'legacy-a'})
  const legacyB=append({},'y','修订的旧条目',2000,{legacyId:'legacy-a',level:'L3'})
  const merged=C.mergeCoreStates(legacyA,legacyB)
  assert.equal(merged.records.length,1);assert.equal(merged.records[0].text,'修订的旧条目');assert.equal(merged.records[0].level,'L3')
})

test('软删除和恢复的修改时间单调，旧快照不能翻回；销毁同 ID 改文副本亦不复活',()=>{
  const before=append({},'x','普通事项原文',1000)
  const trash=C.cleanupRecord(before,'x',{at:2000}).state
  assert.equal(C.mergeCoreStates(before,trash).records[0].state,'trashed')
  const restored=C.restoreRecord(trash,'x',{at:2000}).state
  assert.ok(restored.records[0].updatedAtMs>trash.records[0].updatedAtMs)
  for(const [a,b] of [[trash,restored],[restored,trash]])assert.equal(C.mergeCoreStates(a,b).records[0].state,'current')
  const dead=C.cleanupRecord(before,'x',{destroy:true,at:3000}).state
  const altered=append({},'x','完全不同的句子',4000)
  assert.equal(C.mergeCoreStates(dead,altered).records.length,0)
  assert.equal(C.appendRecord(dead,{id:'x',text:'完全不同的句子'}).rejected,'destroyed')
})

test('旧数据明确 ID 同文不同日期分别迁入，重复读同一来源仍幂等',()=>{
  const entries=[{id:'old-1',text:'给车充电',createdAt:'2026-12-01'},{id:'old-2',text:'给车充电',createdAt:'2026-12-10'}]
  const harvest=C.parseLatentHarvest([{records:entries}])
  assert.equal(harvest.length,2,'Latent 提取层不按正文扔掉独立记录')
  const first=C.migrateLegacyToCore({entries}).state
  assert.equal(first.records.length,2)
  const second=C.migrateLegacyToCore({entries,existing:first}).state
  assert.equal(second.records.length,2)
  assert.deepEqual(second.records.map(r=>r.legacyId),['old-1','old-2'])
})

test('旧 v1 records 经升级、core 回读验证才清记录，迁入全部同文不同 ID',async()=>{
  const factory=new IDBFactory()
  const old=await new Promise((resolve,reject)=>{
    const req=factory.open(MEMORY_DATABASE,1)
    req.onupgradeneeded=()=>{
      const st=req.result.createObjectStore('records',{keyPath:['workspaceId','userId','assistantId','personaVersion','id']})
      req.result.createObjectStore('metadata')
      for(const [id,createdAt] of [['old-1','2026-12-01'],['old-2','2026-12-10']]){
        st.put({workspaceId:'local',userId:'local',assistantId:person,personaVersion:'1',id,person,content:'给车充电',createdAt,lifecycle:'active'})
      }
    }
    req.onsuccess=()=>resolve(req.result);req.onerror=()=>reject(req.error)
  })
  old.close()
  const db=await openMemoryDatabase(factory),st=storage()
  const all=name=>new Promise((resolve,reject)=>{let r=db.transaction(name).objectStore(name).getAll();r.onsuccess=()=>resolve(r.result);r.onerror=()=>reject(r.error)})
  assert.equal((await all('records')).length,2);assert.equal((await all('items')).length,2)
  await migrateLegacyMemoryOnce([person],{storage:st,db})
  assert.equal(readCoreState(person,st).records.length,2)
  assert.equal((await all('records')).length,0);assert.equal((await all('items')).length,0)
  db.close()
})

test('旧向量已启用保持启用、显式关闭优先，回读失败保旧键',async()=>{
  const oldKey='ai-home.memoryModels.'+person
  const old=JSON.stringify({embed:{model:'BAAI/bge-m3'}})
  const st=storage({[oldKey]:old})
  assert.equal(readVectorConfig(person,st).enabled,true)
  await migrateLegacyMemoryOnce([person],{storage:st})
  assert.equal(st.getItem(oldKey),null);assert.equal(readVectorConfig(person,st).enabled,true)
  const closed=storage({[oldKey]:old});writeVectorConfig(person,{enabled:false},closed)
  await migrateLegacyMemoryOnce([person],{storage:closed})
  assert.equal(readVectorConfig(person,closed).enabled,false)
  const failed=storage({[oldKey]:old}),write=failed.setItem
  failed.setItem=(k,v)=>{if(k!==vectorConfigKey(person))write(k,v)}
  await migrateLegacyMemoryOnce([person],{storage:failed})
  assert.equal(failed.getItem(oldKey),old)
})

test('旧快照迁入独立 core 与身份卡，失败留完整原文；真实本地 GET/PUT 不再复制',async()=>{
  globalThis.indexedDB=new IDBFactory()
  __resetIdbStateForTests()
  const old=append({},'snapshot-only','只有快照存的原文',1000)
  const snapshot={version:3,memoryCore:{[person]:old},identityCard:{fields:{callName:'小顾'}},themePrefs:{theme:'paper'}}
  globalThis.localStorage=storage({[STATE_KEY]:JSON.stringify(snapshot)})
  const st=globalThis.localStorage
  saveCoreState(person,append({},'core-only','独立原文',2000),st)
  const before=await localHandle('/api/state')
  assert.equal(before.status,200)
  const got=await before.json()
  assert.equal(got.state.memoryCore,undefined);assert.equal(got.state.identityCard,undefined)
  assert.equal(JSON.parse(st.getItem(STATE_KEY)).memoryCore,undefined)
  assert.equal(readCoreState(person,st).records.length,2);assert.equal(readIdentityCard(st).fields.callName,'小顾')
  const put=await localHandle('/api/state',{method:'PUT',body:JSON.stringify({state:snapshot})})
  assert.equal(put.status,200);assert.equal(readCoreState(person,st).records.length,2)
  assert.equal(JSON.parse(st.getItem(STATE_KEY)).memoryCore,undefined)
  const invalid={memoryCore:{[person]:{records:[null]}}}
  assert.throws(()=>convergeLocalMemorySnapshot(invalid,st),/未识别/)
  const failed=storage({[STATE_KEY]:JSON.stringify(snapshot)})
  const write=failed.setItem;failed.setItem=(k,v)=>{if(k!==coreKey(person))write(k,v)}
  assert.throws(()=>convergeLocalMemorySnapshot(snapshot,failed),/回读/)
  assert.deepEqual(JSON.parse(failed.getItem(STATE_KEY)),snapshot)
})
