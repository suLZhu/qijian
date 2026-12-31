import assert from 'node:assert/strict'
import {test} from 'node:test'
import * as C from '../src/memoryCore.mjs'
import {readCoreState,saveCoreState,ensureIdentityMigrated,migrateLegacyMemoryOnce,coreKey} from '../src/memoryCoreStore.mjs'

const fakeStorage=(init={})=>{
  const map=new Map(Object.entries(init))
  return {get length(){return map.size},key:i=>[...map.keys()][i]??null,
    getItem:k=>map.has(k)?map.get(k):null,setItem:(k,v)=>map.set(k,String(v)),removeItem:k=>map.delete(k),map}
}

test('全量迁移大库：lifecycle映射/L3不降级/锚点时间保留/rejected不复活',()=>{
  const entries=[]
  for(let i=0;i<3000;i++)entries.push({id:'e'+i,person:'a',title:'事'+i,content:'第'+i+'件日常',lifecycle:'active',createdAt:'2026-01-01T00:00:00Z',sourceConversationId:'c1',sourceMessageIds:['m'+i]})
  entries.push({id:'l3',content:'亲密边界事项',privacyLevel:'L3_intimate',lifecycle:'active',occurredAt:'2026-02-02T00:00:00Z',source:{sessionId:'c9',startMessageId:'m9',coreQuote:'原话九'}})
  entries.push({id:'cand',content:'候选事实',lifecycle:'candidate'})
  entries.push({id:'arch',content:'归档事实',lifecycle:'archived'})
  entries.push({id:'rej',content:'被拒候选',lifecycle:'rejected'})
  entries.push({id:'sup',content:'工资三千八',factState:'superseded',nextFactId:'e0'})
  entries.push({id:'ret',content:'记错的事实',factState:'retracted',sourceConversationId:'c1',sourceMessageIds:['mx']})
  entries.push({id:'open1',content:'答应的电影还没看',lifecycle:'active',ledgerWorkState:'open'})
  entries.push({id:'dead',content:'已销毁事实',lifecycle:'active'})
  const t0=Date.now()
  const {state,report}=C.migrateLegacyToCore({entries,
    summaries:[{date:'2026-12-24',text:'昨天聊了工资'}],
    traits:[{statement:'喜欢安静',status:'confirmed',subject:'user'}],
    tombstones:[{legacyId:'dead'}]})
  assert.ok(Date.now()-t0<3000,'大库迁移不超时')
  assert.equal(state.records.filter(r=>r.state==='current').length,3003)
  const l3=state.records.find(r=>r.legacyId==='l3')
  assert.equal(l3.level,'L3');assert.equal(l3.anchor.conversationId,'c9');assert.equal(l3.anchor.messageId,'m9');assert.equal(l3.anchor.quote,'原话九')
  assert.equal(state.records.find(r=>r.legacyId==='e7').anchor.messageId,'m7')
  assert.equal(state.records.find(r=>r.legacyId==='cand').state,'current')
  assert.equal(state.records.find(r=>r.legacyId==='arch').state,'archived')
  assert.equal(state.records.find(r=>r.legacyId==='sup').state,'superseded')
  assert.equal(state.records.find(r=>r.legacyId==='ret').state,'retracted')
  assert.ok(!state.records.some(r=>r.text.includes('被拒候选')))
  assert.ok(!state.records.some(r=>r.text.includes('已销毁事实')))
  assert.ok(state.unresolved.some(u=>u.text.includes('电影')))
  assert.ok(state.threads.some(t=>t.text.includes('昨天聊了工资')))
  assert.ok(state.notes.some(n=>n.text.includes('喜欢安静')))
  assert.ok(report.records>=3000)
  // 再迁一遍 rejected/销毁不复活、记录不翻倍
  const again=C.migrateLegacyToCore({entries,existing:state,tombstones:[{legacyId:'dead'}]})
  assert.equal(again.state.records.length,state.records.length)
  assert.ok(!again.state.records.some(r=>r.text.includes('被拒候选')||r.text.includes('已销毁事实')))
  // L3 群聊不浮现、搜索 allowL3=false 不返
  assert.equal(C.searchRecords(state,{query:'亲密边界',allowL3:false}).length,0)
  assert.ok(C.searchRecords(state,{query:'亲密边界',allowL3:true}).length>=1)
  // 历史抑制读 core：撤回锚点消息不进历史
  assert.equal(C.coreHistoryAllowed(state,{id:'mx',content:'记错的事实'}),false)
  assert.equal(C.coreHistoryAllowed(state,{id:'m7',content:'第7件日常'}),true)
})

test('销毁 scrub core 全域且跨备份合并不复活',()=>{
  let s=C.blankMemoryState()
  let r=C.appendRecord(s,{text:'秘密事项甲的细节',at:Date.now()-86400000});s=r.state
  s=C.addNote(s,{text:'便条里提到秘密事项甲的细节'}).state
  s=C.unresolvedOp(s,{action:'add',text:'秘密事项甲的细节还没完'}).state
  const backupBefore=JSON.parse(JSON.stringify(s))
  s=C.cleanupRecord(s,r.record.id,{destroy:true}).state
  assert.equal(s.records.length,0);assert.equal(s.notes.length,0);assert.equal(s.unresolved.length,0)
  const merged=C.mergeCoreStates(s,backupBefore)
  assert.equal(merged.records.length,0,'旧备份合并不能复活已销毁')
  assert.equal(C.appendRecord(merged,{text:'秘密事项甲的细节'}).rejected,'destroyed')
})

test('core 合并：并集/L3不降级/终局状态优先/未解决闭合胜',()=>{
  const a=C.migrateLegacyToCore({entries:[{id:'1',content:'共同事实',privacyLevel:'L3_intimate'}]}).state
  const b=C.migrateLegacyToCore({entries:[{id:'1',content:'共同事实'},{id:'2',content:'另一件'}]}).state
  const m=C.mergeCoreStates(a,b)
  assert.equal(m.records.length,2)
  assert.equal(m.records.find(r=>r.legacyId==='1').level,'L3')
  let x=C.unresolvedOp(C.blankMemoryState(),{action:'add',text:'悬着的事'}).state
  const y=C.unresolvedOp(x,{action:'close',text:'悬着的事'}).state
  assert.equal(C.mergeCoreStates(x,y).unresolved[0].status,'closed')
})

test('容量上限：超限归档不丢、冷却账有界',()=>{
  let s=C.blankMemoryState()
  for(let i=0;i<C.CORE_CAPS.current+50;i++)s.records.push({id:'r'+i,text:'记录'+i,state:'current',level:'L1',createdAtMs:i,chain:[]})
  s.surfaced=Object.fromEntries(Array.from({length:3000},(_,i)=>['r'+i,i]))
  const capped=C.enforceCoreCaps(s)
  assert.equal(capped.records.filter(r=>r.state==='current').length,C.CORE_CAPS.current)
  assert.equal(capped.records.length,C.CORE_CAPS.current+50)
  assert.ok(Object.keys(capped.surfaced).length<=C.CORE_CAPS.surfaced)
})

test('身份迁移：已有卡补齐其他字段、冲突留清单',()=>{
  const storage=fakeStorage({'ai-home.identityCard':JSON.stringify({fields:{callName:'阿懒'},bannedCallNames:['先生'],history:[],proposals:[]})})
  const card=ensureIdentityMigrated({a:{callName:'先生',userName:'顾惟',pronoun:'她',preferences:'安静'},b:{callName:'小顾',userName:'顾惟'}},'',storage)
  assert.equal(card.fields.callName,'阿懒')
  assert.equal(card.fields.name,'顾惟')
  assert.equal(card.fields.pronoun,'她')
  assert.equal(card.fields.preferences,'安静')
  assert.ok(card.migrationConflicts.length>=1)
  assert.equal(storage.getItem('ai-home.identityMigrated'),'2')
})

test('存储损坏守卫：读坏保留原文+诊断，不静默当空覆盖',()=>{
  const storage=fakeStorage({[coreKey('a')]:'{损坏的json'})
  const state=readCoreState('a',storage)
  assert.equal(state.records.length,0)
  assert.ok(storage.getItem(coreKey('a')+'.corrupt-backup'),'原文保留')
  assert.throws(()=>saveCoreState('a',C.blankMemoryState(),storage),/拒绝覆盖/,'首写不覆盖损坏原文')
  assert.equal(storage.getItem(coreKey('a')),'{损坏的json','损坏原文原样保留')
  assert.equal(storage.getItem(coreKey('a')+'.corrupt-backup'),'{损坏的json')
})

test('旧散键全量迁移进 core 后清旧键，幂等',async()=>{
  const storage=fakeStorage({
    'ai-home.local.memoryRecords':JSON.stringify([{id:'x1',person:'a',content:'旧库事实',lifecycle:'active',privacyLevel:'L3_intimate'}]),
    'ai-home.midTermMemory.a':JSON.stringify({days:{'2026-12-24':{detail:'昨天摘要',highlights:[],events:[]}}}),
    'ai-home.memoryAuto.a':JSON.stringify({enabled:true,dreamEnabled:true,dreamTime:'02:30'}),
    'ai-home.destroyedIntercept.v1.a':JSON.stringify(['s5.abc.def']),
  })
  const first=await migrateLegacyMemoryOnce(['a'],{storage,db:null})
  assert.equal(first.migrated,true)
  const state=readCoreState('a',storage)
  assert.ok(state.records.some(r=>r.text.includes('旧库事实')&&r.level==='L3'))
  assert.ok(state.threads.some(t=>t.text.includes('昨天摘要')))
  assert.equal(storage.getItem('ai-home.local.memoryRecords'),null)
  assert.equal(storage.getItem('ai-home.midTermMemory.a'),null)
  assert.ok(storage.getItem('ai-home.memoryCoreMigrated.v2.a'))
  const second=await migrateLegacyMemoryOnce(['a'],{storage,db:null})
  assert.equal(readCoreState('a',storage).records.length,state.records.length)
})

test('Latent harvest 解析保 L3/锚点',()=>{
  const records=C.parseLatentHarvest([
    JSON.stringify({records:[{id:'l1',text:'云端事实',privacyLevel:'L3_intimate',source:{sessionId:'c1',startMessageId:'m1'}}]}),
    {content:[{type:'text',text:'- 另一条云端记忆\n- 第三条'}]},
  ])
  assert.ok(records.some(r=>r.text==='云端事实'&&r.level==='L3'&&r.anchor.messageId==='m1'))
  assert.ok(records.some(r=>r.text.includes('另一条')))
})

test('超过旧6000记录/400线索/便条/未解决容量：真实迁移完整落盘才清旧源',async()=>{
  const key='ai-home.local.memoryRecords',count=6001
  const entries=Array.from({length:count},(_,i)=>({id:'legacy-'+i,person:'a',content:'独立事实 '+i,createdAt:new Date(1700000000000+i*1000).toISOString(),lifecycle:'active'}))
  const summaries=Array.from({length:401},(_,i)=>({text:'摘要 '+i,date:'2026-12-24'}))
  const storage=fakeStorage({[key]:JSON.stringify(entries),'ai-home.midTermMemory.a':JSON.stringify(summaries)})
  const result=await migrateLegacyMemoryOnce(['a'],{storage,db:null})
  const saved=readCoreState('a',storage)
  assert.equal(result.reports.a.records,count)
  assert.deepEqual(new Set(saved.records.map(r=>r.legacyId)),new Set(entries.map(r=>r.id)))
  assert.equal(saved.threads.length,401)
  assert.equal(storage.getItem(key),null)
  assert.ok(C.searchRecords(saved,{query:'独立事实 0',includeHistory:true}).some(r=>r.text==='独立事实 0'))
  const extra={...saved,notes:Array.from({length:201},(_,i)=>({id:'n'+i,text:'便条 '+i,status:'pending'})),
    unresolved:Array.from({length:301},(_,i)=>({id:'u'+i,text:'未解决 '+i,status:'open'}))}
  const next=saveCoreState('a',extra,storage)
  assert.equal(next.records.length,count);assert.equal(next.notes.length,201);assert.equal(next.unresolved.length,301)
  assert.equal(next.threads.length,401)
})

test('迁移回读同条数但内容被改写或读失败：拒绝成功，旧源保持',async()=>{
  const key='ai-home.local.memoryRecords',raw=JSON.stringify([{id:'retain',person:'a',content:'真实事实'}])
  for(const fault of ['same-count','read-error','quota']){
    const storage=fakeStorage({[key]:raw}),set=storage.setItem,get=storage.getItem
    let wrote=false
    storage.setItem=(k,v)=>{
      if(k===coreKey('a')){
        if(fault==='quota')throw new Error('QuotaExceededError')
        wrote=true
        if(fault==='same-count'){const parsed=JSON.parse(v);parsed.records[0].text='被篡改';return set(k,JSON.stringify(parsed))}
      }
      set(k,v)
    }
    storage.getItem=k=>{if(k===coreKey('a')&&wrote&&fault==='read-error')throw new Error('readback unavailable');return get(k)}
    await assert.rejects(migrateLegacyMemoryOnce(['a'],{storage,db:null}))
    assert.equal(get(key),raw,fault)
  }
})

test('模型与面板数字精确、全角归一、多段浮现仍隔离L3和冷却',()=>{
  const now=Date.now(),createdAtMs=now-3*86400000
  const s=C.normalizeMemoryState({records:[
    {id:'exact',text:'昨天取件码 48291',state:'current',level:'L1',createdAtMs},
    {id:'substring',text:'今天取件码 1482910',state:'current',level:'L1',createdAtMs},
    {id:'near',text:'订单号 48292',state:'current',level:'L1',createdAtMs},
    {id:'wide',text:'备用数字 ７３１８８',state:'current',level:'L1',createdAtMs},
    {id:'private',text:'私密数字 48291',state:'current',level:'L3',createdAtMs}
  ]})
  assert.deepEqual(C.searchRecords(s,{query:'48291',vectorScores:{substring:1,near:1,private:1}}).map(x=>x.id),['exact'])
  assert.deepEqual(C.searchRecords(s,{query:'７３１８８'}).map(x=>x.id),['wide'])
  assert.deepEqual(C.searchRecords(s,{query:'73188'}).map(x=>x.id),['wide'])
  assert.deepEqual(C.searchRecords(s,{query:'昨天取件码 48291'}).map(x=>x.id),['exact'])
  assert.equal(C.memoryTextMatches('48291','1482910'),false)
  assert.equal(C.memoryTextMatches('73188','７３１８８'),true)
  const surfaced=C.surfaceRecords(s,{queries:['48291','73188','48291'],at:now})
  assert.deepEqual(surfaced.surfaced.map(x=>x.id),['exact','wide'])
  assert.equal(Object.keys(s.surfaced).length,0,'不提前修改旧冷却账')
  assert.equal(C.surfaceRecords(surfaced.state,{queries:['48291','73188'],at:now}).surfaced.length,0)
})

test('旧45候选退役：原文/时间/锚点不动，已拒绝、墓碑、纠正、归档及回收不复活',()=>{
 const raw=C.blankMemoryState()
 const at=Date.parse('2026-01-01T00:00:00Z')
 const candidate=(id,text,extra={})=>({id,text,state:'candidate',level:'L1',createdAtMs:at,updatedAtMs:at,anchor:{conversationId:'c',messageId:'m'+id},chain:[],...extra})
 raw.records=Array.from({length:45},(_,i)=>candidate('cand'+i,'独立旧记录'+i,i===3?{level:'L3'}:{}))
 raw.records.push(candidate('reject','已经拒绝不要恢复'),candidate('dead','已经销毁不要恢复'),candidate('old','旧数字七'),candidate('same','旧称呼不准覆盖',{updatedAtMs:at+10000}),candidate('arch','曾归档旧值',{updatedAtMs:at+10000}),candidate('trash','旧回收值',{updatedAtMs:at+10000}))
 raw.rejected=[C.fingerprint('已经拒绝不要恢复')]
 raw.tombstones=[{legacyId:'dead'}]
 const decisions={records:[
  {id:'new',text:'新数字八',state:'current',level:'L1',chain:[{id:'old',text:'旧数字七'}]},
  {id:'same',text:'更正后的称呼',state:'retracted',level:'L1',createdAtMs:at,updatedAtMs:at+1},
  {id:'arch',text:'已归档',state:'archived',level:'L1',createdAtMs:at},
  {id:'trash',text:'已回收',state:'trashed',level:'L1',createdAtMs:at},
 ]}
 const merged=C.mergeCoreStates(raw,decisions)
 assert.equal(merged.records.filter(r=>r.id.startsWith('cand')&&r.state==='current').length,45)
 const p=merged.records.find(r=>r.id==='cand3')
 assert.equal(p.level,'L3');assert.equal(p.createdAtMs,at);assert.equal(p.anchor.messageId,'mcand3')
 assert.equal(merged.records.find(r=>r.id==='old').state,'superseded')
 assert.equal(merged.records.find(r=>r.id==='same').text,'更正后的称呼')
 assert.equal(merged.records.find(r=>r.id==='same').state,'retracted')
 assert.equal(merged.records.find(r=>r.id==='arch').state,'archived');assert.equal(merged.records.find(r=>r.id==='trash').state,'trashed')
 assert.ok(!merged.records.some(r=>['reject','dead'].includes(r.id)))
 assert.ok(C.searchRecords(merged,{query:'独立旧记录3',allowL3:true}).length)
 const storage=fakeStorage({[coreKey('candidate-retire')]:JSON.stringify(raw)})
 const storedBefore=storage.getItem(coreKey('candidate-retire'))
 const put=storage.setItem;storage.setItem=()=>{throw Error('fixture quota')}
 const effective=readCoreState('candidate-retire',storage)
 assert.equal(effective.records.filter(r=>r.state==='candidate').length,0)
 assert.equal(storage.getItem(coreKey('candidate-retire')),storedBefore)
 storage.setItem=put
 saveCoreState('candidate-retire',effective,storage)
 assert.equal(JSON.parse(storage.getItem(coreKey('candidate-retire'))).records.filter(r=>r.state==='candidate').length,0)
})

test('用户撤回/取代不得经回收站复活，归档可明确恢复',()=>{
 let {state}=C.appendRecord(C.blankMemoryState(),{id:'retract',text:'已经撤回'})
 state=C.correctRecord(state,'retract').state
 assert.equal(C.cleanupRecord(state,'retract').removed,null)
 assert.equal(C.restoreRecord(state,'retract').record,null)
 assert.equal(C.cleanupRecord(state,'retract',{destroy:true}).state.records.length,0)
 state=C.appendRecord(state,{id:'archive',text:'归档事项'}).state
 state=C.archiveRecord(state,'archive').state
 assert.equal(state.records.find(r=>r.id==='archive').state,'archived')
 assert.equal(C.archiveRecord(state,'archive',{restore:true}).record.state,'current')
})
