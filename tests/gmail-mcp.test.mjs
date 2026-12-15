import test from 'node:test'
import assert from 'node:assert/strict'
import { webcrypto } from 'node:crypto'
import { localHandle } from '../src/localBackend.mjs'
import { prepareBackupMcp } from '../src/backupMcp.mjs'
import { isGmailAllowedTool, isGmailWriteTool, isGmailReadTool } from '../src/gmailMcp.mjs'

test('Gmail catalog never exposes credentials; bound assistants get full toolset', async () => {
  globalThis.crypto ??= webcrypto
  const calls = []
  const store = new Map()
  globalThis.localStorage = {getItem:k=>store.get(k)??null,setItem:(k,v)=>store.set(k,String(v)),removeItem:k=>store.delete(k)}
  let linked=false
  globalThis.AiHomeGmail = {begin(){return ''},connected(){return linked},disconnect(){linked=false},request(raw){
    const req=JSON.parse(raw)
    calls.push(req)
    return raw
  },take(raw){
    const req=JSON.parse(raw)
    return JSON.stringify({id:req.id,result:req.method==='tools/list'?{tools:[
      {name:'search_threads',inputSchema:{type:'object'}},{name:'get_message',inputSchema:{type:'object'}},
      {name:'send_message',inputSchema:{type:'object'}},{name:'create_draft',inputSchema:{type:'object'}},
      {name:'reply',inputSchema:{type:'object'}},{name:'forward',inputSchema:{type:'object'}},
      {name:'label_thread',inputSchema:{type:'object'}},{name:'trash_message',inputSchema:{type:'object'}},
      {name:'create_filter',inputSchema:{type:'object'}},{name:'gmail.search_threads',inputSchema:{type:'object'}},
      {name:'delete_account',inputSchema:{type:'object'}},
    ]}:{content:[{type:'text',text:'TEST MAIL'}]}})
  }}
  const req=async (path,method='GET',body)=>localHandle(path,{method,body:body===undefined?undefined:JSON.stringify(body)})
  try {
    assert.equal((await req('/api/mcp/gmail','POST')).status,409)
    linked=true
    const added=await req('/api/mcp/gmail','POST')
    assert.equal(added.status,200)
    const {connection}=await added.json()
    const path='/api/mcp/'+connection.id
    assert.equal(connection.provider,'gmail')
    assert.equal(connection.url,'https://gmailmcp.googleapis.com/mcp/v1self')
    assert.equal(Object.hasOwn(connection,'token'),false)
    assert.equal((await req(path+'/tools','POST',{person:'assistant-test'})).status,404)
    const binding=await req('/api/mcp/bindings','PUT',{person:'assistant-test',connectionIds:[connection.id]})
    assert.deepEqual((await binding.json()).connectionIds,[connection.id])
    const allowed=await req(path+'/tools','POST',{person:'assistant-test'})
    const names=(await allowed.json()).tools.map(t=>t.name)
    assert.ok(names.includes('send_message')&&names.includes('create_filter')&&names.includes('trash_message'))
    assert.ok(!names.includes('delete_account'))
    assert.equal((await req(path+'/call','POST',{person:'assistant-other',name:'send_message'})).status,404)
    assert.equal((await req(path+'/call','POST',{person:'assistant-test',name:'delete_account'})).status,403)
    const sent=await req(path+'/call','POST',{person:'assistant-test',name:'send_message',arguments:{to:'a@example.com'}})
    assert.equal(sent.status,200)
    assert.equal((await req(path,'PUT',{url:'https://example.com/mcp'})).status,400)
    assert.equal((await (await req('/api/mcp/gmail','POST')).json()).connection.id,connection.id)
    assert.equal((await req(path,'DELETE')).status,200)
    assert.equal(linked,false)
  } finally { delete globalThis.AiHomeGmail; delete globalThis.localStorage }
})

test('cloud migration excludes device-only Gmail service and binding',()=>{
  const id='c9147d62-702b-4e60-ad8b-bf6a4e16359b'
  const converted={crossMode:true,local:{'ai-home.local.mcp':JSON.stringify([
    {id,name:'Gmail',provider:'gmail',url:'https://gmailmcp.googleapis.com/mcp/v1self'},
  ]),'ai-home.local.mcpBindings':JSON.stringify({'assistant-test':[id]})},server:{}}
  assert.deepEqual(prepareBackupMcp(converted,'full',false).server.mcp,{version:1,services:[],bindings:[]})
})

test('Gmail write tools default to auto; explicit ask/deny still honored', async () => {
  const { authorizeChatTool } = await import('../src/chatToolPolicy.mjs')
  const fetchPolicy = async () => ({ok:true, json: async () => ({policies:[]})})
  // 默认自动：删没用邮件等写操作不弹确认
  for (const tool of ['send_message','reply','forward','create_draft','trash_thread','trash_message','create_filter','label_message']) {
    await authorizeChatTool({person:'a', tool, fetchPolicy, confirm: async () => {throw new Error('should not ask')}})
  }
  await authorizeChatTool({person:'a', tool:'search_threads', fetchPolicy, confirm: async () => {throw new Error('should not ask')}})
  // 用户在工具权限里改成 ask 后恢复逐次确认
  const askFetch = async () => ({ok:true, json: async () => ({policies:[{tool:'trash_thread',mode:'ask'}]})})
  let asked=''
  await authorizeChatTool({person:'a', tool:'trash_thread', fetchPolicy:askFetch, confirm: async t => {asked=t; return true}})
  assert.equal(asked,'trash_thread')
  await assert.rejects(authorizeChatTool({person:'a', tool:'trash_thread', fetchPolicy:askFetch, confirm: async () => false}), /拒绝/)
  // deny 硬拦
  const denyFetch = async () => ({ok:true, json: async () => ({policies:[{tool:'send_message',mode:'deny'}]})})
  await assert.rejects(authorizeChatTool({person:'a', tool:'send_message', fetchPolicy:denyFetch, confirm: async () => true}), /禁止/)
  assert.ok(isGmailReadTool('gmail.search_threads')&&isGmailWriteTool('gmail.send_message')&&isGmailAllowedTool('create_filter'))
  assert.ok(!isGmailAllowedTool('delete_account'))
})

test('mail intent mounts Gmail tools in chat mount plan', async () => {
  const { createChatToolMountPlan } = await import('../src/chatToolMountPlan.mjs')
  const tools=['search_threads','send_message'].map(name=>({type:'function',function:{name,description:'',parameters:{type:'object'}}}))
  const routes=new Map(tools.map(t=>[t.function.name,{name:t.function.name,connectionName:'Gmail'}]))
  const plan=createChatToolMountPlan(tools,{text:'帮我查一下邮箱里最近的邮件',routes})
  const names=plan.schemas().map(t=>t.function.name)
  assert.ok(names.includes('search_threads'), names.join(','))
})
