import 'fake-indexeddb/auto'
import test from 'node:test'
import assert from 'node:assert/strict'
import { collectLocalMemoryMaterial, localTrigger, pendingStats, readLocalAuto, writeLocalAuto } from '../src/memoryLocalOrganize.mjs'
import { readMemoryModels, writeMemoryModels } from '../src/memoryModels.mjs'

const storage = new Map()
globalThis.localStorage = {
  getItem: key => storage.get(key) ?? null,
  setItem: (key, value) => { storage.set(key, String(value)) },
  removeItem: key => storage.delete(key),
  key: index => [...storage.keys()][index] ?? null,
  get length() { return storage.size },
}
test('旧配置可继承，助手整理进度和模型各自隔离', () => {
  storage.clear()
  localStorage.setItem('ai-home.memoryAuto', JSON.stringify({minMessages:20,lastRunAt:'2025-01-01T00:00:00Z'}))
  assert.equal(readLocalAuto('a').minMessages,20)
  assert.equal(readLocalAuto('a').lastRunAt,null)
  writeLocalAuto({lastRunAt:'2026-01-01T00:00:00Z'},'a')
  assert.equal(readLocalAuto('b').lastRunAt,null)
  writeMemoryModels({organize:{vendorId:'v',model:'m'},embed:{vendorId:'',model:''}},'a')
  assert.equal(readMemoryModels('a').organize.model,'m')
  assert.equal(readMemoryModels('b').organize.model,'')
})

test('本机静默维护保留来源和历史，不合并冲突事实，不归档置顶、候选或近期召回',async()=>{
  const {memoryTransaction}=await import('../src/memoryDatabase.mjs')
  const {normalizeMemory}=await import('../src/memorySchema.mjs')
  const {runLocalMemoryMaintenance}=await import('../src/memoryLocalOrganize.mjs')
  const now=Date.now(), ago=days=>new Date(now-days*86400000).toISOString()
  const person='local-rule-maintenance',other='local-rule-owner-isolated'
  function row(owner,id,content,patch={}){
    return normalizeMemory({
      id,person:owner,title:id,content,keywords:'',scope:'private',category:'偏好习惯',createdBy:'model',
      lifecycle:'active',createdAt:ago(120),updatedAt:ago(120),occurredAt:ago(120),
      sourceConversationId:'main-source', sourceMessageIds:['evidence-reply'], ...patch,
    })
  }
  const seed=[
    row(person,'canonical','用户喜欢茉莉花茶',{createdBy:'user'}),
    row(person,'wrapper','用户表示：喜欢茉莉花茶。'),
    row(person,'duplicate-other-session','用户喜欢茉莉花茶。',{sourceConversationId:'second-source'}),
    row(person,'contradiction','用户不喜欢茉莉花茶',{updatedAt:ago(1)}),
    row(person,'pinned','用户喜欢茉莉花茶',{tier:'pinned'}),
    row(person,'candidate','用户喜欢茉莉花茶',{lifecycle:'candidate'}),
    row(person,'deleted','用户喜欢茉莉花茶',{deletedAt:ago(50)}),
    row(person,'dormant','用户睡前关灯'),
    row(person,'recent','用户早晨写日记',{lastRecalledAt:ago(2),recallCount:1}),
    row(other,'other','用户睡前关灯')
  ]
  await memoryTransaction(undefined,(_rows,table)=>{for(const item of seed)table.put(item)})
  writeLocalAuto({autoMerge:false},person)
  assert.deepEqual(await runLocalMemoryMaintenance(person,readLocalAuto(person),now),{merged:0,archived:0})
  writeLocalAuto({autoMerge:true,archiveAfterDays:90},person)
  const result=await runLocalMemoryMaintenance(person,readLocalAuto(person),now)
  assert.equal(result.merged,2)
  assert.equal(result.archived,1)
  const byId=new Map((await memoryTransaction(person)).map(r=>[r.id,r]))
  assert.equal(byId.get('canonical').lifecycle,'active')
  assert.deepEqual(byId.get('canonical').evidenceRefs.map(ref=>ref.sessionId).sort(),['main-source','second-source'])
  assert.equal(byId.get('canonical').history.at(-1).reason,'auto-merge')
  assert.equal(byId.get('duplicate-other-session').source.sessionId,'second-source')
  assert.equal(byId.get('duplicate-other-session').supersededBy,'canonical')
  assert.equal(byId.get('dormant').lifecycle,'archived')
  assert.equal(byId.get('dormant').history.at(-1).reason,'auto-idle-archive')
  for(const id of ['contradiction','pinned','deleted','recent'])assert.equal(byId.get(id).lifecycle,'active',id)
  assert.equal(byId.get('candidate').lifecycle,'candidate')
  assert.equal((await memoryTransaction(other))[0].lifecycle,'active')
  assert.deepEqual(await runLocalMemoryMaintenance(person,readLocalAuto(person),now),{merged:0,archived:0})
})


test('素材收集排除归档会话，新会话不因时间默认值立刻触发',()=>{
  const person='default-evidence',stamp=new Date(Date.now()-1000).toISOString()
  const cfg=readLocalAuto(person)
  const material=collectLocalMemoryMaterial([
    {id:'alpha',messages:[{id:'a-u',role:'user',content:'我喜欢茉莉花茶。',at:stamp}]},
    {id:'beta',messages:[{id:'b-u',role:'user',content:'我并不喜欢隔夜红茶。',at:stamp},{id:'b-a',role:'assistant',content:'你已完成蔬菜记录任务。',at:stamp}]},
    {id:'archived',archived:true,messages:[{id:'x',role:'user',content:'此会话已归档。',at:stamp}]},
  ])
  assert.equal(localTrigger(cfg,pendingStats(material,null)),'below_threshold','新会话不应因时间默认值而立刻整理')
  assert.equal(material.length,3)
})

test('本机整理离线保存可核对记忆，不写云进度，不跨助手，不复活旧候选', async () => {
  const {runRuleOrganize}=await import('../src/memoryLocalOrganize.mjs')
  const {memoryTransaction}=await import('../src/memoryDatabase.mjs')
  const scope='local-only-a'
  const now=Date.parse('2026-12-12T01:00Z')
  const item=(id,content,extra={})=>({id,content,role:'user',at:'2026-12-12T00:58:00Z',organizeSession:'chat-a',...extra})
  writeLocalAuto({lastRunAt:'2026-12-12T00:00:00Z'},scope)
  const messages=[
    item('m1','我喜欢睡前喝茉莉花茶。'),
    item('m2','请记住：联系时间改到下周一。'),
    item('m3','请记住：这是我的密码。'),
    item('m4','我喜欢蒸饺。',{role:'assistant'}),
    item('m5','请记住：私密内容。',{privacyLevel:'L3_intimate'}),
    item('operit:chat:x:1','我喜欢三文鱼。'),
    item('m6','我喜欢喝牛奶吗？'),
  ]
  const old=globalThis.fetch
  globalThis.fetch=()=>assert.fail('本机整理不能访问网络')
  try {
    const result=await runRuleOrganize({person:scope,messages,cfg:readLocalAuto(scope),now})
    assert.equal(result.created,2)
    const rows=await memoryTransaction(scope)
    assert.ok(rows.every(row=>row.lifecycle==='active'&&row.createdBy==='system'))
    assert.ok(rows.every(row=>row.source.sessionId==='chat-a'&&row.source.coreQuote))
    assert.deepEqual(rows.flatMap(row=>row.sourceMessageIds).sort(),['m1','m2'])
    assert.equal(readLocalAuto(scope).lastRunAt,'2026-12-12T00:00:00Z')
    assert.equal(readLocalAuto(scope).lastRuleRunAt,new Date(now).toISOString())
    assert.deepEqual(await memoryTransaction('local-only-b'),[])
    const retry=await runRuleOrganize({person:scope,messages,cfg:{...readLocalAuto(scope),lastRuleRunAt:null},now:now+1000})
    assert.equal(retry.created,0)
    assert.equal(retry.duplicate,2)
  } finally {globalThis.fetch=old}
})
