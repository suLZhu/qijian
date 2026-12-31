import test from 'node:test'
import assert from 'node:assert/strict'
import {scopeAssistantBackup, mergeAssistantChatRestore} from '../src/backupAssistant.mjs'
import {buildBackupPayload} from '../src/backupService.mjs'
import {executeBackupRestore} from '../src/backupRestore.mjs'
import {clearRestoreCommittedForTests} from '../src/restoreWriteGate.mjs'
test.afterEach(() => clearRestoreCommittedForTests())
import {makeBackupEnvelope} from '../src/backups.mjs'
import {LEGACY_MEMORY_KEY as MEMORY} from '../src/memoryDatabase.mjs'

const A='assistant-yanweixi', B='assistant-yanshuo', identifier='11111111-1111-4111-8111-111111111111'
const C='ai-home.conversations', M='ai-home.messages', V='ai-home.activeConversationIds'
const msg = (text, attachment) => ({role:'assistant',content:text, ...(attachment ? {attachments:[attachment]} : {})})
const conv = (id, message) => ({id,messages:[message]})
const storage=entries=>{
  const m=new Map(Object.entries(entries))
  return {get length(){return m.size},key:i=>[...m.keys()][i]??null,getItem:k=>m.get(k)??null,setItem:(k,v)=>m.set(k,v),removeItem:k=>m.delete(k)}
}

test('new chat export contains only selected chats, active mirror and referenced assets',async()=>{
  const input=storage({
    [C]:JSON.stringify({[A]:[conv('a',msg('private A',{preview:'/api/attachments/'+identifier}))],[B]:[conv('b',msg('private B',{assetId:'unrelated'}))]}),
    [M]:JSON.stringify({[B]:[msg('private B')]}),
    [V]:JSON.stringify({[A]:'a',[B]:'b'}),
  })
  const payload=await buildBackupPayload('chat',[A,B],{assistant:{id:A,name:'重命名后'},storage:input,localMode:true,collectIndexed:async(_kind,_ops,ids)=>{
    assert.deepEqual([...ids],[identifier])
    return {attachments:[{id:identifier},{id:'unrelated'}]}
  }})
  assert.deepEqual(payload.assistant,{id:A,name:'重命名后'})
  assert.deepEqual(Object.keys(JSON.parse(payload.data.local[C])),[A])
  assert.equal(JSON.parse(payload.data.local[M])[A][0].content,'private A')
  assert.deepEqual(payload.data.indexed.attachments,[{id:identifier}])
  assert.ok(!JSON.stringify(payload).includes('private B'))
  assert.throws(()=>scopeAssistantBackup(payload,'chat',B),/另一位助手/)
})

test('old overall/chat restore replaces just selected conversation and reads other chats at commit time',async()=>{
  const old=makeBackupEnvelope('full',{
    [C]:JSON.stringify({[A]:[conv('from-backup',msg('restored'))],[B]:[conv('old-b',msg('untouched'))]}),
    [V]:JSON.stringify({[A]:'missing',[B]:'old-b'}),
  },{keys:{secret:'do-not-import'}})
  const incoming=scopeAssistantBackup(old,'chat',A)
  assert.deepEqual(incoming.data.server,{})
  const start=storage({[C]:JSON.stringify({[A]:[conv('current-a',msg('replace'))],[B]:[]}),[M]:JSON.stringify({[B]:[msg('keep')]}),[V]:JSON.stringify({[B]:'current-b'})})
  const fresh=[conv('current-b',msg('latest on other assistant'))]
  await executeBackupRestore({storage:start,local:incoming.data.local,chatAssistant:A,markPending:true,applyIndexed:async()=>{
    const current=JSON.parse(start.getItem(C));start.setItem(C,JSON.stringify({...current,[B]:fresh}))
    return async()=>{}
  },syncServer:async()=>{}})
  assert.deepEqual(JSON.parse(start.getItem(C)),{[A]:[conv('from-backup',msg('restored'))],[B]:fresh})
  assert.deepEqual(JSON.parse(start.getItem(V)),{[B]:'current-b',[A]:'from-backup'})
  assert.deepEqual(JSON.parse(start.getItem(M))[B],[msg('keep')])
  assert.equal(start.getItem('ai-home.restorePending'),'1')
  assert.throws(()=>mergeAssistantChatRestore(start,old.data.local,A),/范围无效/)
})

test('legacy missing owner or invalid owner is rejected; real empty backup is explicit', async()=>{
  const old=makeBackupEnvelope('chat',{[M]:JSON.stringify({[B]:[msg('legacy')]})})
  assert.throws(()=>scopeAssistantBackup(old,'chat',A),/没有所选助手/)
  assert.equal(JSON.parse(scopeAssistantBackup(old,'chat',B).data.local[C])[B][0].messages[0].content,'legacy')
  const empty=await buildBackupPayload('chat',[A,B],{assistant:{id:A,name:'A'},storage:storage({}),localMode:true,collectIndexed:async()=>({})})
  assert.deepEqual(JSON.parse(scopeAssistantBackup(empty,'chat',A).data.local[C]),{[A]:[]})
})

test('memory only includes selected records, emotions, dreams and assistant preferences',async()=>{
  const a={id:'a',person:A,assistantId:A}, b={id:'b',person:B,assistantId:B}
  const p='ai-home.memoryModels'
  const full=makeBackupEnvelope('full',{[MEMORY]:JSON.stringify([a,b]),[p]:'global',[p+'.'+A]:'a',[p+'.'+B]:'b'})
  full.data.storageMode='local'
  full.data.emotionStates=[{assistantId:A},{assistantId:B}]
  full.data.dreaming={dreamNotes:[{assistantId:B},{assistantId:A}]}
  const out=scopeAssistantBackup(full,'memory',A)
  assert.deepEqual(out.data.local,{[MEMORY]:JSON.stringify([a])},'memoryModels 配置不随记忆包')
  assert.deepEqual(out.data.emotionStates,[{assistantId:A}])
  assert.deepEqual(out.data.dreaming,{dreamNotes:[{assistantId:A}]})
  assert.throws(()=>scopeAssistantBackup(out,'memory',B),/另一位助手/)
  full.data.local[MEMORY]=JSON.stringify([{...a,assistantId:B}])
  assert.throws(()=>scopeAssistantBackup(full,'memory',A),/归属/)
})

test('scoped memory export 只带所选助手 core（服务器新收集已停用）',async()=>{
  const payload=await buildBackupPayload('memory',[A,B],{assistant:{id:B,name:'B'},
    storage:storage({['ai-home.memoryCore.'+A]:'{"records":[{"id":"a1","text":"A的"}]}',['ai-home.memoryCore.'+B]:'{"records":[{"id":"b1","text":"B的"}]}'}),
    localMode:true,collectMemorySnapshot:async()=>({memories:[],emotions:[],dreams:{},tombstones:[]}),collectAlbum:async()=>({rows:[],assets:[]})})
  assert.ok(payload.data.local['ai-home.memoryCore.'+B])
  assert.ok(!JSON.stringify(payload).includes('A的'))
  await assert.rejects(buildBackupPayload('memory',[A,B],{assistant:{id:B,name:'B'},storage:storage({}),localMode:false}),/服务器模式已停用/)
})

test('scoped storage failure rolls back selected assistant, sync mark, and attachments',async()=>{
  const raw=JSON.stringify({[A]:[conv('current',msg('a'))],[B]:[]})
  const temp=storage({[C]:raw})
  let rollback=false
  const out=scopeAssistantBackup(makeBackupEnvelope('chat',{[C]:JSON.stringify({[A]:[]})}),'chat',A)
  await assert.rejects(executeBackupRestore({storage:temp,local:out.data.local,markPending:true,chatAssistant:A,
    applyIndexed:async()=>async()=>{rollback=true},syncServer:async()=>{throw Error('offline')}}),/offline/)
  assert.equal(temp.getItem(C),raw)
  assert.equal(temp.getItem('ai-home.restorePending'),null)
  assert.ok(rollback)
})

test('恢复提交待刷新窗口：备份收集被拒，刷新后恢复', async () => {
  const { markRestoreCommittedAwaitingReload } = await import('../src/restoreWriteGate.mjs')
  markRestoreCommittedAwaitingReload()
  try {
    await assert.rejects(buildBackupPayload('full', [A], { storage: storage({}), localMode: true,
      collectMemorySnapshot: async () => ({ memories: [], emotions: [], dreams: [] }),
      collectIndexed: async () => ({}), collectAlbum: async () => ({ rows: [], assets: [] }) }), /恢复已完成/)
  } finally { clearRestoreCommittedForTests() }
})
