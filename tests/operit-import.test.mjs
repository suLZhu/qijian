import {strict as assert} from 'node:assert'
import {test} from 'node:test'
import {IDBFactory} from 'fake-indexeddb'
import {appendOperitChats, importOperitMemories, operitDialogueText, parseOperitExport, protectOperitChats} from '../src/operitImport.mjs'
import {openMemoryDatabase, memoryTransaction} from '../src/memoryDatabase.mjs'
import {isPrivateMemory} from '../src/memoryPrivacy.mjs'
import {hasUnresolvedMemoryWork} from '../src/memoryWorkState.mjs'

const time = 1796677200000
const chat = (chats, version=2) => JSON.stringify({archiveType:'operit_chat_archive', formatVersion:version, exportedAt:time, chats})
const row = (sender,content,base={},variants=[])=>({baseMessage:{sender,content,timestamp:time,...base},variants})
const memory = (memories, links=[]) => JSON.stringify({version:'1.0', exportDate:time, memories, links})
const item = (uuid,title,content,extras={})=>({uuid,title,content,contentType:'text/plain',createdAt:time,updatedAt:time+4000,tagNames:[],...extras})

test('Operit v2 uses the current visible variant and imports original message times', () => {
  const parsed = parseOperitExport(chat([{id:'abc-1', title:'周末',updatedAt:'2026-01-02T12:00',workspace:'/secret',
    messages:[row('user','春天'),row('ai','旧回答',{selectedVariantIndex:1, timestamp:time+3000,modelName:'not imported'},[{variantIndex:1,content:'选中的回答'}]),
      row('summary','自动摘要'),row('user','<attachment></attachment>'),row('ai','<think>unterminated')]}]))
  assert.equal(parsed.messages,2)
  assert.equal(parsed.omitted,3)
  assert.deepEqual(parsed.chats,[{id:'operit:chat:abc-1',title:'周末',updatedAt:new Date(time+3000).toISOString(),
    messages:[{id:'operit:chat:abc-1:0',role:'user',content:'春天',at:new Date(time).toISOString()},
      {id:'operit:chat:abc-1:1',role:'assistant',content:'选中的回答',at:new Date(time+3000).toISOString()}]}])
})

test('never imports hidden proxy turns, attachments, thinking or suffixed tool calls/results',()=>{
  const parsed = parseOperitExport(chat([{id:'c',title:'旧对话',locked:true,messages:[
    row('user','<attachment file="file:///data/local">内部</attachment>你好'),
    row('ai','<think>私密推理</think><tool_Ab12 key="secret">调用</tool_Ab12><tool_result_Ab12><content>账户信息</content></tool_result_Ab12>你好呀'),
    row('user','<proxy_sender sender="Automation">私有工作流</proxy_sender>你好呀'),
    row('ai','后台触发的输出'),
    row('user','隐藏事件',{displayMode:'HIDDEN_PLACEHOLDER'}),
    row('ai','隐藏事件的回复'),
    row('user','普通内容'),
    row('ai','<tool_result_foo>残缺内容'),
  ]}]))
  assert.deepEqual(parsed.chats[0].messages.map(row=>row.content),['你好','你好呀','普通内容'])
  assert.ok(parsed.chats[0].messages.every(isPrivateMemory))
  assert.ok(isPrivateMemory(parsed.chats[0]))
  assert.equal(operitDialogueText('好的<think>不能外传'), '好的')
})

test('chat imports append only, dedupe by per-assistant source ID and never overwrite', () => {
  const old = {a:[{id:'keep'},{id:'operit:chat:abc',title:'改过的标题'}], b:[{id:'elsewhere'}]}
  const input = parseOperitExport(chat([{id:'abc',messages:[row('user','1')]},{id:'def',messages:[row('user','2')]}])).chats
  const result = appendOperitChats(old,'a',input)
  assert.equal(result.added,1)
  assert.equal(result.skipped,1)
  assert.equal(result.conversations.a[1].title,'改过的标题')
  assert.equal(result.conversations.b,old.b)
  assert.equal(appendOperitChats(result.conversations,'a',input).conversations,result.conversations)
  assert.equal(appendOperitChats(result.conversations,'b',input).added,2)
})

test('memory import preserves dates and tags, is assistant-scoped, active after confirmation and never overwrites',async () => {
  const parsed = parseOperitExport(memory([
    item('one','标题','旧内容',{tagNames:['待跟进','L3_intimate'],folderPath:'/手稿',embedding:[0,1],source:'ai_created'}),
    item('two','链接','file',{contentType:'application/blob'}),
    item('one','重号','不写'),
  ],[{sourceUuid:'one',targetUuid:'two'}]))
  assert.equal(parsed.kind,'memories')
  assert.equal(parsed.links,1)
  assert.equal(parsed.skip,2)
  const db = await openMemoryDatabase(new IDBFactory())
  assert.deepEqual(await importOperitMemories('a',parsed.memories,db),{added:1,skipped:0})
  assert.deepEqual(await importOperitMemories('a',[{...parsed.memories[0],content:'禁止覆盖'}],db),{added:0,skipped:1})
  assert.deepEqual(await importOperitMemories('a',[{...parsed.memories[0],id:'same-content'}],db),{added:0,skipped:1})
  assert.deepEqual(await memoryTransaction('b',undefined,db),[])
  assert.deepEqual(await importOperitMemories('b',parsed.memories,db),{added:1,skipped:0})
  const [stored] = await memoryTransaction('a',undefined,db)
  assert.equal(stored.content,'旧内容')
  assert.equal(stored.assistantId,'a')
  assert.equal(stored.category,'/手稿')
  assert.equal(stored.lifecycle,'active')
  assert.equal(stored.createdAt,new Date(time).toISOString())
  assert.equal(stored.updatedAt,new Date(time+4000).toISOString())
  assert.equal(stored.embedding,undefined)
  assert.ok(isPrivateMemory(stored))
  assert.ok(hasUnresolvedMemoryWork(stored))
  db.close()
})

test('rejects unsupported archives, snapshots, model config and corrupt JSON',()=>{
  assert.throws(()=>parseOperitExport(chat([],3)),/不支持/)
  for(const raw of ['{}','[{"apiKey":"secret"}]','{"chats":[]}','{"backup":{}}']) {
    assert.throws(()=>parseOperitExport(raw),/请在 Operit/)
  }
  assert.throws(()=>parseOperitExport('<html>'),/无法读取 JSON/)
})

test('removes explicit credentials from chats, memory exports and URLs without losing surrounding speech',()=>{
  const fake = 'sk-proj-EXAMPLE_ONLY_NOT_A_REAL_SECRET'
  const text = '这里是 ' + fake + '，不是普通回复。'
  const result = parseOperitExport(chat([{id:'one',messages:[row('user','普通的 token 用量：12345678'),row('ai',text),
    row('ai','Authorization: Bearer EXAMPLE_ONLY_SECRET'),
    row('ai','见 https://example.invalid/callback?auth_token=example%2Fsecret&keep=yes'),
    row('ai','{"apiKey": "example-assigned-secret-123"}')]}]))
  assert.equal(result.redactions,4)
  const [normal,...cleaned] = result.chats[0].messages
  assert.equal(normal.content,'普通的 token 用量：12345678')
  assert.deepEqual(cleaned.map(row=>row.content),[
    '这里是 [凭据已隐藏]，不是普通回复。',
    'Authorization: Bearer [凭据已隐藏]',
    '见 https://example.invalid/callback?auth_token=[凭据已隐藏]&keep=yes',
    '{"apiKey": "[凭据已隐藏]"}',
  ])
  const mem = parseOperitExport(memory([item('one','普通记录','请看 password=only-example-NoReal123。')]))
  assert.equal(mem.redactions,1)
  assert.equal(mem.memories[0].content,'请看 password=[凭据已隐藏]。')
})

test('chat privacy opt-in protects the original imported content and opt-out never drops existing protection',()=>{
  const {chats} = parseOperitExport(chat([
    {id:'one',messages:[row('user','无标记')]},
    {id:'two',locked:true,messages:[row('user','锁过的窗口')]},
  ]))
  assert.ok(protectOperitChats(chats,true).every(chat=>isPrivateMemory(chat)&&chat.messages.every(isPrivateMemory)))
  assert.equal(protectOperitChats(chats,false),chats)
  assert.ok(!isPrivateMemory(chats[0]))
  assert.ok(isPrivateMemory(chats[1]))
})

test('Operit 早期 text 字段视为普通文本',()=>{
  const result=parseOperitExport(memory([item('legacy','早期条目','正文',{contentType:'text'})],[]))
  assert.equal(result.memories[0].content,'正文')
  assert.equal(result.skip,0)
})

test('reimport enables the exact legacy Operit candidate without reviving rejected or retired records',async()=>{
  const parsed=parseOperitExport(memory([
    item('legacy-pending','旧候选','这是应该直接生效的旧条目',{tagNames:['L3_intimate']}),
    item('retired','退役','这条已经被纠错'),
    item('rejected','拒绝','这条确认不要'),
    item('mismatch','不重写','导出的值不同'),
  ]))
  const [legacy,retired,rejected,mismatch]=parsed.memories
  const db=await openMemoryDatabase(new IDBFactory())
  try{
    await importOperitMemories('a',parsed.memories,db)
    await memoryTransaction('a',(rows,store)=>{
      for(const row of rows)store.put({...row,lifecycle:row.id===rejected.id?'rejected':'candidate',
        ...(row.id===retired.id?{factState:'retracted'}:{}),
        ...(row.id===mismatch.id?{content:'后来本机改过的版本'}:{})})
    },db)
    assert.deepEqual(await importOperitMemories('a',parsed.memories,db),{added:0,activated:1,skipped:3})
    const rows=await memoryTransaction('a',undefined,db)
    const get=id=>rows.find(row=>row.id===id)
    assert.equal(get(legacy.id).lifecycle,'active')
    assert.equal(get(legacy.id).occurredAt,legacy.occurredAt)
    assert.ok(isPrivateMemory(get(legacy.id)))
    assert.equal(get(retired.id).factState,'retracted')
    assert.equal(get(retired.id).lifecycle,'candidate')
    assert.equal(get(rejected.id).lifecycle,'rejected')
    assert.equal(get(mismatch.id).content,'后来本机改过的版本')
    assert.equal(get(mismatch.id).lifecycle,'candidate')
    assert.deepEqual(await memoryTransaction('b',undefined,db),[])
    assert.deepEqual(await importOperitMemories('a',parsed.memories,db),{added:0,skipped:4})
  }finally{db.close()}
})
