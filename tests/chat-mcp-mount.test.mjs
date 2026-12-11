import {test} from 'node:test'
import assert from 'node:assert/strict'
import {loadChatMcpMount,formatChatMcpMount,recordMcpToolUse,readMcpToolUsage} from '../src/chatMcpMount.mjs'
import {buildDiagSnapshot,formatDiagSummary} from '../src/requestDiag.mjs'

const memoryStorage=()=>{const map=new Map();return {getItem:k=>map.has(k)?map.get(k):null,setItem:(k,v)=>map.set(k,String(v))}}

test('chat mounts only the current canonical assistant bindings, not the enabled global catalog',async()=>{
  const requests=[]
  const storage=memoryStorage()
  const result=await loadChatMcpMount(async(path,init)=>{
    requests.push([path,init.body])
    if(path==='/api/mcp/bindings?person=alice')return Response.json({connectionIds:['a','c','d','missing','d']})
    if(path==='/api/mcp')return Response.json({connections:[{id:'a',name:'第一组',enabled:true},{id:'b',name:'另一助手',enabled:true},{id:'c',name:'停用',enabled:false},{id:'d',name:'后一组',enabled:true}]})
    if(path==='/api/mcp/a/tools')return Response.json({tools:Array.from({length:25},(_,i)=>({name:'a'+i,inputSchema:{type:'object'}}))})
    if(path==='/api/mcp/d/tools')return Response.json({tools:[{name:'later'}]})
    throw Error(path)
  },'alice',undefined,{},storage)
  assert.deepEqual(requests.map(x=>x[0]),['/api/mcp/bindings?person=alice','/api/mcp','/api/mcp/a/tools','/api/mcp/d/tools'])
  assert.ok(requests.slice(2).every(row=>JSON.parse(row[1]).person==='alice'))
  // 24 个候选超过热度上限：12 个完整定义随请求发送，其余只进索引；外加两个展开元工具。
  assert.equal(result.tools.length,14)
  assert.equal(result.stats.hot,12)
  assert.equal(result.stats.cold,12)
  const names=result.tools.map(tool=>tool.function.name)
  assert.ok(names.includes('mcp_tool_show')&&names.includes('mcp_tool_call'))
  // 冷工具仍可路由（mcp_tool_call 转发用），且索引列出其说明。
  assert.ok(result.routes.get('mcp_d_later'))
  assert.deepEqual(result.routes.get('mcp_d_later'),{id:'d',person:'alice',name:'later',connectionName:'后一组'})
  assert.match(result.indexText,/mcp_tool_show/)
  assert.match(result.indexText,/mcp_a_a11（第一组）/)
  // 完整定义照存不删：definitions 覆盖全部候选。
  assert.equal(result.definitions.size,24)
  assert.deepEqual(result.stats,{status:'loaded',bound:4,unavailable:2,empty:0,limited:2,mounted:14,hot:12,cold:12})
  assert.match(formatChatMcpMount(result.stats),/提交 14 个 MCP 工具/)
  const diag=formatDiagSummary(buildDiagSnapshot({mcpNote:formatChatMcpMount(result.stats),submittedToolCount:16}))
  assert.match(diag,/MCP：已绑定 4 个服务/)
  assert.doesNotMatch(diag,/后来组|后一组/)
})

test('recently used tools stay fully mounted, cold ones degrade to the index',async()=>{
  const storage=memoryStorage()
  const fetcher=async path=>{
    if(path==='/api/mcp/bindings?person=a')return Response.json({connectionIds:['s1']})
    if(path==='/api/mcp')return Response.json({connections:[{id:'s1',name:'记忆库',enabled:true}]})
    if(path==='/api/mcp/s1/tools')return Response.json({tools:Array.from({length:20},(_,i)=>({name:'t'+i,description:'工具'+i,inputSchema:{type:'object'}}))})
    throw Error(path)
  }
  // 先空跑一次拿到 safeName，再记录两次使用，重跑验证置顶。
  const first=await loadChatMcpMount(fetcher,'a',undefined,{},storage)
  assert.equal(first.stats.hot,12)
  const hotName=first.tools[0].function.name
  recordMcpToolUse(hotName,storage)
  recordMcpToolUse(hotName,storage)
  assert.equal(readMcpToolUsage(storage)[hotName].count,2)
  const second=await loadChatMcpMount(fetcher,'a',undefined,{},storage)
  assert.equal(second.tools[0].function.name,hotName)
  assert.equal(second.stats.hot,12)
  assert.ok(second.indexText)
})

test('small catalogs keep the legacy shape: no meta tools, no index text',async()=>{
  const result=await loadChatMcpMount(async path=>{
    if(path.includes('bindings'))return Response.json({connectionIds:['down','ok','empty']})
    if(path==='/api/mcp')return Response.json({connections:['down','ok','empty'].map(id=>({id,name:id,enabled:true}))})
    if(path.includes('/down/'))return Response.json({tools:[]})
    if(path.includes('/empty/'))return Response.json({tools:[]})
    return Response.json({tools:[{name:'ping'}]})
  },'a')
  assert.equal(result.stats.mounted,1)
  assert.equal(result.stats.hot,1)
  assert.equal(result.stats.cold,0)
  assert.equal(result.indexText,'')
  assert.equal(result.definitions.size,1)
  assert.ok(!result.tools.some(tool=>tool.function.name.startsWith('mcp_tool_')))
})

test('failed or explicitly empty binding lookup never falls back to the global catalog',async()=>{
  for(const [response,status] of [[Response.json({error:'test-only credential'}, {status:503}),'bindings-unavailable'],[Response.json({connectionIds:[]}),'loaded']]){
    const seen=[]
    const result=await loadChatMcpMount(async path=>{seen.push(path);return response},'a')
    assert.equal(result.stats.status,status)
    assert.deepEqual(seen,['/api/mcp/bindings?person=a'])
    assert.deepEqual(result.tools,[])
    assert.equal(result.indexText,'')
    assert.doesNotMatch(formatChatMcpMount(result.stats),/credential/)
  }
})

test('unresponsive service body does not block successful bound peers, even if fetch ignores AbortSignal',async()=>{
  const body=new ReadableStream({start(){}})
  const result=await loadChatMcpMount(async path=>{
    if(path.includes('bindings'))return Response.json({connectionIds:['down','ok','empty']})
    if(path==='/api/mcp')return Response.json({connections:['down','ok','empty'].map(id=>({id,name:id,enabled:true}))})
    if(path.includes('/down/'))return new Response(body)
    if(path.includes('/empty/'))return Response.json({tools:[]})
    return Response.json({tools:[{name:'ping'}]})
  },'a',undefined,{toolTimeoutMs:50})
  assert.equal(result.stats.unavailable,1)
  assert.equal(result.stats.empty,1)
  assert.equal(result.stats.mounted,1)
})
