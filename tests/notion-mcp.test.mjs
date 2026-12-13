import test from 'node:test'
import assert from 'node:assert/strict'
import { webcrypto } from 'node:crypto'
import { localHandle } from '../src/localBackend.mjs'
import { prepareBackupMcp } from '../src/backupMcp.mjs'

test('Notion catalog never exposes credentials; bound assistants can read/write, delete stays blocked', async () => {
  globalThis.crypto ??= webcrypto
  const calls = []
  const store = new Map()
  globalThis.localStorage = {getItem:k=>store.get(k)??null,setItem:(k,v)=>store.set(k,String(v)),removeItem:k=>store.delete(k)}
  let linked=false
  globalThis.AiHomeNotion = {begin(){return ''},connected(){return linked},disconnect(){linked=false},request(raw){
    const req=JSON.parse(raw)
    calls.push(req)
    return raw
  },take(raw){
    const req=JSON.parse(raw)
    return JSON.stringify({id:req.id,result:req.method==='tools/list'?{tools:[
      {name:'notion-search',inputSchema:{type:'object'}},{name:'notion-fetch',inputSchema:{type:'object'}},
      {name:'notion-update-page',inputSchema:{type:'object'}},{name:'notion-create-pages',inputSchema:{type:'object'}},
      {name:'notion-delete-pages',inputSchema:{type:'object'}},{name:'notion-connector-search',inputSchema:{type:'object'}},
    ]}:{content:[{type:'text',text:'TEST PAGE: 桔黄色纸风车'}]}})
  }}
  const req=async (path,method='GET',body)=>localHandle(path,{method,body:body===undefined?undefined:JSON.stringify(body)})
  try {
    assert.equal((await req('/api/mcp/notion','POST')).status,409)
    linked=true
    const added=await req('/api/mcp/notion','POST')
    assert.equal(added.status,200)
    const {connection}=await added.json()
    const path='/api/mcp/'+connection.id
    assert.equal(connection.provider,'notion')
    assert.equal(connection.url,'https://mcp.notion.com/mcp')
    assert.equal(Object.hasOwn(connection,'token'),false)
    assert.equal((await req(path+'/tools','POST',{person:'assistant-test'})).status,404)
    const binding=await req('/api/mcp/bindings','PUT',{person:'assistant-test',connectionIds:[connection.id]})
    assert.deepEqual((await binding.json()).connectionIds,[connection.id])
    const allowed=await req(path+'/tools','POST',{person:'assistant-test'})
    assert.deepEqual((await allowed.json()).tools.map(t=>t.name),['notion-search','notion-fetch','notion-update-page','notion-create-pages'])
    assert.equal((await req(path+'/call','POST',{person:'assistant-other',name:'notion-fetch'})).status,404)
    assert.equal((await req(path+'/call','POST',{person:'assistant-test',name:'notion-delete-pages'})).status,403)
    assert.equal((await req(path+'/call','POST',{person:'assistant-other',name:'notion-create-pages'})).status,404)
    const created=await req(path+'/call','POST',{person:'assistant-test',name:'notion-create-pages',arguments:{pages:[{properties:{title:'新想法'}}]}})
    assert.equal(created.status,200)
    const updated=await req(path+'/call','POST',{person:'assistant-test',name:'notion-update-page',arguments:{page_id:'test-page'}})
    assert.equal(updated.status,200)
    const search=await req(path+'/call','POST',{person:'assistant-test',name:'notion-search',arguments:{query:'纸风车'}})
    assert.equal(search.status,200)
    const page=await req(path+'/call','POST',{person:'assistant-test',name:'notion-fetch',arguments:{id:'test-page'}})
    assert.match((await page.json()).result.content[0].text,/桔黄色纸风车/)
    assert.equal(calls.filter(call=>call.method==='tools/call').length,4)
    assert.equal((await req(path,'PUT',{url:'https://example.com/mcp'})).status,400)
    assert.equal((await (await req('/api/mcp/notion','POST')).json()).connection.id,connection.id)
    assert.deepEqual((await (await req('/api/mcp/bindings?person=assistant-test')).json()).connectionIds,[connection.id])
    assert.equal((await req(path,'DELETE')).status,200)
    assert.equal(linked,false)
  } finally { delete globalThis.AiHomeNotion; delete globalThis.localStorage }
})

test('cloud migration excludes device-only Notion service and binding',()=>{
  const id='c9147d62-702b-4e60-ad8b-bf6a4e16359b'
  const converted={crossMode:true,local:{'ai-home.local.mcp':JSON.stringify([
    {id,name:'Notion',provider:'notion',url:'https://mcp.notion.com/mcp'},
  ]),'ai-home.local.mcpBindings':JSON.stringify({'assistant-test':[id]})},server:{}}
  assert.deepEqual(prepareBackupMcp(converted,'full',false).server.mcp,{version:1,services:[],bindings:[]})
})

test('Notion write tools default to ask approval; deny policy still blocks', async () => {
  const { authorizeChatTool } = await import('../src/chatToolPolicy.mjs')
  const fetchPolicy = async () => ({ok:true, json: async () => ({policies:[]})})
  let asked=''
  await authorizeChatTool({person:'a', tool:'notion-create-pages', fetchPolicy, confirm: async tool => {asked=tool; return true}})
  assert.equal(asked,'notion-create-pages')
  await assert.rejects(authorizeChatTool({person:'a', tool:'notion-update-page', fetchPolicy, confirm: async () => false}), /拒绝/)
  const denyFetch = async () => ({ok:true, json: async () => ({policies:[{tool:'notion-create-pages',mode:'deny'}]})})
  await assert.rejects(authorizeChatTool({person:'a', tool:'notion-create-pages', fetchPolicy:denyFetch, confirm: async () => true}), /禁止/)
  // read tools keep auto default
  await authorizeChatTool({person:'a', tool:'notion-search', fetchPolicy, confirm: async () => {throw new Error('should not ask')}})
})
