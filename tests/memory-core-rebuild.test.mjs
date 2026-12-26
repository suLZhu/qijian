import assert from 'node:assert/strict'
import {test} from 'node:test'
import * as C from '../src/memoryCore.mjs'

test('身份卡可逆：改称呼留版本可回滚，禁用先生',()=>{
  let {card}=C.migrateIdentityFromUserSettings({a:{callName:'先生',pronoun:''},b:{callName:'先生'}})
  let r=C.applyIdentityCorrection(card,'不要叫我先生');card=r.card
  assert.equal(card.fields.callName,'');assert.ok(card.bannedCallNames.includes('先生'))
  r=C.applyIdentityCorrection(card,'以后叫我阿懒');card=r.card
  assert.equal(card.fields.callName,'阿懒')
  r=C.applyIdentityCorrection(card,'叫我小顾');card=r.card
  assert.equal(C.revertIdentityField(card,'callName').card.fields.callName,'阿懒')
  assert.match(C.identityContext(card),/不要称呼用户为：「先生」/)
  assert.match(C.identityContext(card),/代词未确认/)
})
test('助手提议称呼，用户确认才落卡',()=>{
  const {card,proposal}=C.proposeIdentity(C.blankIdentityCard(),'callName','先生',{by:'yan'})
  assert.equal(card.fields.callName,'')
  assert.equal(C.decideProposal(card,proposal.id,false).card.fields.callName,'')
  const again=C.proposeIdentity(C.blankIdentityCard(),'callName','阿懒',{by:'yan'});assert.equal(C.decideProposal(again.card,again.proposal.id,true).card.fields.callName,'阿懒')
})
test('未解决他自己记自己划',()=>{
  let s=C.blankMemoryState()
  let r=C.runMemoryTool(s,'memory_unresolved',{action:'add',text:'工资还没发'});s=r.state
  assert.equal(C.sessionStart(s).unresolved.length,1)
  r=C.runMemoryTool(s,'memory_unresolved',{action:'close',text:'工资还没发'});s=r.state
  assert.equal(C.sessionStart(s).unresolved.length,0)
})
test('变迁问现在只返当前，问以前展开链',()=>{
  let s=C.blankMemoryState()
  let r=C.appendRecord(s,{text:'工资三千八'});s=r.state;const id=r.record.id
  r=C.supersedeRecord(s,id,{text:'工资四千二'});s=r.state
  const now=C.searchRecords(s,{query:'工资'})
  assert.equal(now.length,1);assert.match(now[0].text,/四千二/)
  const hist=C.searchRecords(s,{query:'工资',includeHistory:true})
  assert.ok(hist[0].history?.length)
})
test('浮现留空与向量不沾边不递',()=>{
  let s=C.blankMemoryState();const old=Date.now()-86400000*30
  let r=C.appendRecord(s,{text:'上次去吃了李丰收的醋',at:old});s=r.state
  assert.equal(C.surfaceRecords(s,{query:'今天天气不错随便聊聊'}).surfaced.length,0)
  assert.equal(C.surfaceRecords(s,{query:'毫不相干的话题xyz',vectorScores:{[r.record.id]:0.3}}).surfaced.length,0)
  assert.ok(C.surfaceRecords(s,{query:'李丰收的醋'}).surfaced.length>=1)
})
test('删除不复活，撤回不能被恢复翻案',()=>{
  let s=C.blankMemoryState();let r=C.appendRecord(s,{text:'秘密事项甲'});s=r.state
  r=C.cleanupRecord(s,r.record.id,{destroy:true});s=r.state
  assert.equal(C.appendRecord(s,{text:'秘密事项甲'}).rejected,'destroyed')
  let r2=C.appendRecord(s,{text:'普通事项乙'});s=r2.state
  s=C.correctRecord(s,r2.record.id,{reason:'记错'}).state
  assert.equal(C.restoreRecord(s,r2.record.id).record,null)
})
test('迁移映射：摘要转线索、画像转候选、冲突列出',()=>{
  const {state,conflicts,traitCandidates}=C.migrateLegacyToCore({
    entries:[{text:'一起看过电影'}],latentRecords:[{text:'一起看过电影'}],
    summaries:[{text:'昨天聊了工资'}],traits:[{statement:'他很温柔'}],
    events:[{text:'答应的电影还没看'}]})
  assert.equal(state.records.length,1);assert.equal(conflicts.length,1)
  assert.equal(state.threads.length,1);assert.equal(traitCandidates.length,1)
  assert.equal(state.unresolved.length,1)
})
test('大库检索与纠正追源',()=>{
  // 大库夹具走产品的批量导入主口径；单条 append 已在前面单独覆盖。
  const at=Date.now()-86400000
  let s=C.appendRecordsBatch(C.blankMemoryState(),Array.from({length:3051},(_,i)=>({text:`第${i}件日常小事 吃饭散步聊天`,at}))).state
  assert.equal(s.records.length,3051)
  s=C.appendRecord(s,{text:'先生说工资到账了',at}).state
  const t0=Date.now();const hits=C.searchRecords(s,{query:'工资到账'});assert.ok(Date.now()-t0<2000)
  assert.ok(hits.length>=1)
  const card=C.banCallName(C.blankIdentityCard(),'先生').card
  assert.ok(C.scanCorrectionSources({card,records:s.records}).length>=1)
})
test('8工具齐全，便条未回开场必列',()=>{
  assert.equal(C.MEMORY_TOOLS.length,8)
  let s=C.addNote(C.blankMemoryState(),{text:'这条记错了'}).state
  assert.match(C.sessionStartContext(s),/未回便条/)
  s=C.replyNote(s,s.notes[0].id,{reply:'改了',applied:true}).state
  assert.doesNotMatch(C.sessionStartContext(s),/未回便条/)
})
