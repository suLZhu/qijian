import test from 'node:test'
import assert from 'node:assert/strict'
import {localHandle} from '../src/localBackend.mjs'
import {toolSchemaRevision} from '../src/bridgeToolSchema.mjs'
import {TOOL_LOOKUP} from '../src/chatToolMountPlan.mjs'
import {saveChatDisplay} from '../src/chatDisplayPrefs.mjs'

function memoryStorage(){
  const values=new Map()
  return {getItem:key=>values.get(key)??null,setItem:(key,v)=>values.set(key,String(v)),
    removeItem:key=>values.delete(key),key:i=>[...values.keys()][i]??null,get length(){return values.size}}
}
const schema={type:'object',properties:{value:{type:'string'}},required:['value'],additionalProperties:false}
const owner='assistant-fixture',name='opaque_fixture'
async function endpoint(path,method='GET',b){
  return localHandle(path,{method,...(b===undefined?{}:{body:JSON.stringify(b)})})
}

for(const action of ['deny-target','deny-bridge','disable-global','unbind','disable-service','change-service','abort','deny-bridge-direct','deny-other-assistant']) {
  test('MCP transport checks live authorization after delayed tools/list: '+action,async t=>{
    const oldStorage=globalThis.localStorage,oldFetch=globalThis.fetch
    t.after(()=>{globalThis.localStorage=oldStorage;globalThis.fetch=oldFetch})
    globalThis.localStorage=memoryStorage()
    const created=await endpoint('/api/mcp','POST',{name:'隔离夹具',url:'https://fixture.invalid/'+action,token:'fake'})
    assert.equal(created.status,201)
    const id=(await created.json()).connection.id
    await endpoint('/api/mcp/bindings','PUT',{person:owner,connectionIds:[id]})
    let listing,release
    const ready=new Promise(r=>{listing=r}),blocked=new Promise(r=>{release=r})
    let runs=0
    globalThis.fetch=async(url,init={})=>{
      assert.equal(String(url),'https://fixture.invalid/'+action)
      const payload=JSON.parse(init.body)
      let result
      if(payload.method==='initialize')result={protocolVersion:'2025-03-26'}
      else if(payload.method==='notifications/initialized')return new Response(null,{status:204})
      else if(payload.method==='tools/list'){listing();await blocked;result={tools:[{name,inputSchema:schema}]}}
      else if(payload.method==='tools/call'){runs++;result={content:[{type:'text',text:'EXECUTED'}]}}
      else throw new Error('unexpected method '+payload.method)
      return Response.json({jsonrpc:'2.0',id:payload.id,result},{headers:{'mcp-session-id':'fixture'}})
    }
    const controller=new AbortController()
    const request=localHandle('/api/mcp/'+id+'/call',{method:'POST',signal:controller.signal,body:JSON.stringify({
      person:owner,name,arguments:{value:'pass'},schemaRevision:await toolSchemaRevision(schema),
      context:'private',...(action==='deny-bridge'?{discovery:true}:{})
    })})
    await ready
    try {
      const changed=await (async()=>{
        if(action==='deny-target')return endpoint('/api/agent/policies','PUT',{person:owner,mode:'deny',tool:'mcp:'+id+':'+name})
        if(action==='deny-bridge'||action==='deny-bridge-direct')return endpoint('/api/agent/policies','PUT',{person:owner,mode:'deny',tool:TOOL_LOOKUP})
        if(action==='deny-other-assistant')return endpoint('/api/agent/policies','PUT',{person:'another-assistant',mode:'deny',tool:'mcp:'+id+':'+name})
        if(action==='abort'){controller.abort();return new Response(null,{status:200})}
        if(action==='disable-global'){saveChatDisplay({toolsEnabled:false});return new Response(null,{status:200})}
        if(action==='unbind')return endpoint('/api/mcp/bindings','PUT',{person:owner,connectionIds:[]})
        if(action==='disable-service')return endpoint('/api/mcp/'+id,'PUT',{enabled:false})
        return endpoint('/api/mcp/'+id,'PUT',{token:'another-fake-token'})
      })()
      assert.equal(changed.status,200)
    } finally { release() }
    const response=await request
    const result=await response.json()
    if(action==='deny-bridge-direct'||action==='deny-other-assistant'){
      assert.equal(runs,1,'无关权限不应误拦直接调用')
      assert.equal(response.status,200)
      assert.deepEqual(result.result.content,[{type:'text',text:'EXECUTED'}])
    }else{
      assert.equal(runs,0,'权限/绑定变化后不能发出工具执行')
      assert.ok([403,404,409,499].includes(response.status),JSON.stringify(result))
      assert.ok(result.error)
    }
  })
}
