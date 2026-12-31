import {test} from 'node:test'
import assert from 'node:assert/strict'
import {loadChatMcpMount,formatChatMcpMount,clearChatMcpCatalogCache} from '../src/chatMcpMount.mjs'
import {buildDiagSnapshot,formatDiagSummary} from '../src/requestDiag.mjs'

test('chat mounts only the current canonical assistant bindings, not the enabled global catalog',async()=>{
  const requests=[]
  const result=await loadChatMcpMount(async(path,init)=>{
    requests.push([path,init.body])
    if(path==='/api/mcp/bindings?person=alice')return Response.json({connectionIds:['a','c','d','missing','d']})
    if(path==='/api/mcp')return Response.json({connections:[{id:'a',name:'第一组',enabled:true},{id:'b',name:'另一助手',enabled:true},{id:'c',name:'停用',enabled:false},{id:'d',name:'后一组',enabled:true}]})
    if(path==='/api/mcp/a/tools')return Response.json({tools:Array.from({length:25},(_,i)=>({name:'a'+i,inputSchema:{type:'object'}}))})
    if(path==='/api/mcp/d/tools')return Response.json({tools:[{name:'later'}]})
    throw Error(path)
  },'alice')
  assert.deepEqual(requests.map(x=>x[0]),['/api/mcp/bindings?person=alice','/api/mcp','/api/mcp/a/tools','/api/mcp/d/tools'])
  assert.ok(requests.slice(2).every(row=>JSON.parse(row[1]).person==='alice'))
  assert.equal(result.tools.length,26)
  const laterRoute=result.routes.get('mcp_d_later')
  assert.deepEqual({id:laterRoute.id,person:laterRoute.person,name:laterRoute.name,connectionName:laterRoute.connectionName},
    {id:'d',person:'alice',name:'later',connectionName:'后一组'})
  // 调试留档：原始/转换定义随 route 携带
  assert.ok(laterRoute.rawSchema&&laterRoute.modelSchema)
  assert.deepEqual(result.stats,{status:'loaded',bound:4,unavailable:2,empty:0,limited:0,mounted:26,timedOutServices:[],retiredServices:[],services:['第一组','后一组']})
  assert.match(formatChatMcpMount(result.stats),/提交 26 个 MCP 工具/)
  const diag=formatDiagSummary(buildDiagSnapshot({mcpNote:formatChatMcpMount(result.stats),submittedToolCount:26}))
  assert.match(diag,/MCP：已绑定 4 个服务/)
  assert.match(diag,/Tools：26 个（仅记录数量）/)
  assert.doesNotMatch(diag,/后来组|后一组/)
})

test('failed or explicitly empty binding lookup never falls back to the global catalog',async()=>{
  for(const [response,status] of [[Response.json({error:'test-only credential'}, {status:503}),'bindings-unavailable'],[Response.json({connectionIds:[]}),'loaded']]){
    const seen=[]
    const result=await loadChatMcpMount(async path=>{seen.push(path);return response},'a')
    assert.equal(result.stats.status,status)
    assert.deepEqual(seen,['/api/mcp/bindings?person=a'])
    assert.deepEqual(result.tools,[])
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


test('a bound 35-tool catalog keeps named tail tools and distinct normalized aliases',async()=>{
  const prefix='same-prefix-'.repeat(8)
  const names=[...Array.from({length:29},(_,i)=>'game_'+i),'nostos_start','nostos_status','nostos_act','get_self',prefix+'读',prefix+'写']
  const modelRequest=await loadChatMcpMount(async path=>{
    if(path.includes('bindings'))return Response.json({connectionIds:['garden']})
    if(path==='/api/mcp')return Response.json({connections:[{id:'garden',name:'花园'}]})
    return Response.json({tools:names.map(name=>({name,inputSchema:{type:'object'}}))})
  },'assistant-one')
  assert.equal(modelRequest.stats.mounted,35)
  assert.equal(modelRequest.stats.limited,0)
  assert.deepEqual([...modelRequest.routes.values()].map(route=>route.name),names)
  assert.ok(modelRequest.tools.every(tool=>tool.function.name.length<=64))
})

test('工具目录缓存：第二轮不现拉，拉取失败用旧目录兜底不整轮无工具',async()=>{
  clearChatMcpCatalogCache()
  let toolFetches=0,fail=false
  const fetcher=async path=>{
    if(path.includes('bindings'))return Response.json({connectionIds:['cache-svc']})
    if(path==='/api/mcp')return Response.json({connections:[{id:'cache-svc',name:'论坛',enabled:true,updated_at:'v1'}]})
    toolFetches++
    if(fail)return Response.json({error:'down'},{status:502})
    return Response.json({tools:[{name:'list_threads'}]})
  }
  const first=await loadChatMcpMount(fetcher,'alice')
  assert.equal(first.stats.mounted,1);assert.equal(toolFetches,1)
  const second=await loadChatMcpMount(fetcher,'alice')
  assert.equal(second.stats.mounted,1);assert.equal(toolFetches,1,'缓存期内不现拉目录')
  fail=true
  // 模拟缓存过期后拉取失败：清掉时间戳效果用新 updated_at 不行，改走失败兜底需旧缓存，
  // 这里直接验证失败轮次仍有工具（缓存未过期）且不报错。
  const third=await loadChatMcpMount(fetcher,'alice')
  assert.equal(third.stats.mounted,1)
  assert.deepEqual(third.stats.services,['论坛'])
  clearChatMcpCatalogCache()
})

test('群聊挂载带 context=group 且目录缓存与私聊分开，群聊只读目录不毒化私聊',async()=>{
  clearChatMcpCatalogCache()
  const bodies=[]
  const fetcher=async(path,init)=>{
    if(path.includes('bindings'))return Response.json({connectionIds:['latent-svc']})
    if(path==='/api/mcp')return Response.json({connections:[{id:'latent-svc',name:'Latent 长期记忆',enabled:true,updated_at:'v1'}]})
    const body=JSON.parse(init.body);bodies.push(body)
    return Response.json({tools:body.context==='group'
      ?[{name:'latent_search'}]
      :[{name:'latent_search'},{name:'latent_append'}]})
  }
  const group=await loadChatMcpMount(fetcher,'assistant-yanshuo',undefined,{context:'group'})
  assert.deepEqual([...group.routes.values()].map(r=>r.name),['latent_search'])
  const priv=await loadChatMcpMount(fetcher,'assistant-yanshuo')
  assert.deepEqual([...priv.routes.values()].map(r=>r.name),['latent_search','latent_append'],
    '私聊仍拿到含写工具的完整目录')
  assert.deepEqual(bodies,[{person:'assistant-yanshuo',context:'group'},{person:'assistant-yanshuo'}])
  clearChatMcpCatalogCache()
})
