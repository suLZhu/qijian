import test from 'node:test'
import assert from 'node:assert/strict'
import {createChatToolMountPlan,TOOL_LOOKUP,TOOL_DESCRIBE,TOOL_EXECUTE,TOOL_BRIDGE_NAMES} from '../src/chatToolMountPlan.mjs'
import {runCircleToolTurn} from '../src/circleTools.mjs'
import {loadChatMcpMount,clearChatMcpCatalogCache,invalidateChatMcpCatalog} from '../src/chatMcpMount.mjs'
import {authorizeChatTool} from '../src/chatToolPolicy.mjs'
import {fullToolArgumentProblem,toolSchemaRevision} from '../src/bridgeToolSchema.mjs'

const small={type:'object',properties:{value:{type:'string'}},required:['value'],additionalProperties:false}
const def=(name,parameters=small)=>({type:'function',function:{name,description:'测试工具 '+name,parameters}})
const call=(name,id,args)=>({id,type:'function',function:{name,arguments:JSON.stringify(args)}})
const reply=message=>Response.json({choices:[{message}]})
function last(body){return JSON.parse(body.messages.findLast(row=>row.role==='tool').content)}
const actual=(name,schemaVersion,args)=>({name,schemaVersion,arguments:args})
const allow=async()=>{}
function plan(tools,options={}){return createChatToolMountPlan(tools,{text:'晚安',...options})}

test('4 distinct undiscovered tools execute through one stable bridge, model requests preserve tool list',async()=>{
 const tools=['opaque_foo','opaque_bar','opaque_baz','opaque_qux'].map(n=>def(n)),p=plan(tools)
 let requests=0;const runs=[],prefixes=[]
 const result=await runCircleToolTurn({messages:[],tools,plan:p,roundLimit:12,maxCalls:4,authorizeLookup:allow,
  request:async body=>{
   const i=requests++,tool=tools[Math.floor(i/2)]
   if(i===8)return reply({content:'完成'})
   prefixes.push(body.tools)
   if(i%2===0)return reply({tool_calls:[call(TOOL_LOOKUP,'lookup'+i,{query:tool.function.name})]})
   const r=last(body),{name,schemaVersion}=r.loaded[0]
   assert.equal(r.complete,true)
   return reply({tool_calls:[call(TOOL_EXECUTE,'execute'+i,actual(name,schemaVersion,{value:name}))]})
  },execute:async (name,args)=>{runs.push([name,args]);return {ok:true}}
 })
 assert.equal(result.text,'完成')
 assert.equal(runs.length,4)
 assert.equal(requests,9)
 assert(prefixes.every(p=>JSON.stringify(p)===JSON.stringify(prefixes[0])))
 assert.deepEqual(prefixes[0].map(t=>t.function.name),TOOL_BRIDGE_NAMES)
})

test('full >18KB JSON Schema contiguous pages, exact version scoped to tool/turn, last-page only rejected',async()=>{
 const schema={type:'object',properties:{payload:{type:'object',properties:Object.fromEntries(Array.from({length:20},(_,i)=>['k'+i,{type:'string',description:'x'.repeat(1200),minLength:2}])),required:['k19'],additionalProperties:false}},required:['payload'],additionalProperties:false}
 const big=def('large_opaque',schema),p=plan([big])
 assert(Buffer.byteLength(JSON.stringify(big))>18_000)
 assert(!p.selectedIds().includes(big.function.name))
 const r=p.lookup(big.function.name),{name,schemaVersion}=r.loaded[0]
 assert(!r.complete)
 assert.equal(p.describe({name,schemaVersion,offset:20000}).ok,false)
 assert.equal((await p.resolveExecution(actual(name,schemaVersion,{payload:{k19:'ab'}}))).ok,false)
 const nextTurn=plan([big])
 assert.equal((await nextTurn.resolveExecution(actual(name,schemaVersion,{payload:{k19:'ab'}}))).ok,false)
 let offset=0,chunks='',pages=0
 for(;;){const r=p.describe({name,schemaVersion,offset});assert.equal(r.ok,true,JSON.stringify(r));assert(JSON.stringify(r).length<4100);chunks+=r.definitionChunk;pages++;if(r.complete)break;offset=r.nextOffset}
 assert(pages>4)
 assert.deepEqual(JSON.parse(chunks).parameters,schema)
 // Same assistant turn cannot ask for the final page and execute before receiving it.
 assert.equal((await p.resolveExecution(actual(name,schemaVersion,{payload:{k19:'ab'}}))).ok,false)
 p.beginRound()
 assert.equal((await p.resolveExecution(actual(name,schemaVersion,{payload:{k19:'a'}}))).ok,false)
 assert.equal((await p.resolveExecution(actual(name,schemaVersion,{payload:{k19:'ab',unknown:''}}))).ok,false)
 assert.equal((await p.resolveExecution(actual(name,schemaVersion,{payload:{k19:'ab'}}))).ok,true)
 assert.equal((await p.resolveExecution(actual('other',schemaVersion,{payload:{k19:'ab'}}))).ok,false)
})

test('permission revocation of actual service and bridge after describe cannot dispatch; live read failure stops',async()=>{
 for(const revocation of ['target','bridge','failure']){
  const tool=def('mcp_aaaa_opaque'),r=new Map([[tool.function.name,{id:'svc',name:'opaque',connectionName:'fixture'}]])
  const p=plan([tool],{routes:r})
  let step=0,ran=0,denies=[],readError=false
  const fetchPolicy=async()=>readError?new Response(null,{status:503}):Response.json({policies:denies.map(tool=>({tool,mode:'deny'}))})
  const auth=(tool,serviceId,requiredTools=[])=>authorizeChatTool({person:'a',tool,serviceId,requiredTools,fetchPolicy})
  await runCircleToolTurn({messages:[],tools:[tool],plan:p,roundLimit:5,
   authorizeLookup:name=>auth(name,undefined,TOOL_BRIDGE_NAMES),
   request:async body=>{
    if(step++===0)return reply({tool_calls:[call(TOOL_LOOKUP,'look',{query:'opaque'})]})
    if(step===2){const {name,schemaVersion}=last(body).loaded[0]
      if(revocation==='target')denies=['mcp:svc:opaque'];if(revocation==='bridge')denies=[TOOL_LOOKUP];if(revocation==='failure')readError=true
      return reply({tool_calls:[call(TOOL_EXECUTE,'go',actual(name,schemaVersion,{value:'x'}))]})
    }
    assert.equal(last(body).ok,false)
    return reply({content:'没有执行'})
   },execute:async(name,args)=>{await auth(r.get(name).name,r.get(name).id);ran++;return {ok:true}}
  })
  assert.equal(ran,0,revocation)
 }
})

test('catalogue filters denied/other assistant/unconfigured/image refusals, and rejects fake identity',async()=>{
 const tools=['mcp_a_read','mcp_b_read','chat_send_image'].map(n=>def(n))
 const routes=new Map([['mcp_a_read',{name:'read',id:'a',connectionName:'甲'}],['mcp_b_read',{name:'read',id:'b',connectionName:'乙'}]])
 const p=plan(tools,{text:'不要真的出图，先聊聊',routes,deniedNames:new Set(['mcp:a:read'])})
 const result=p.lookup('read')
 assert.equal(result.loaded.length,1)
 assert.equal(result.loaded[0].name,'mcp_b_read')
 assert.equal(p.lookup('chat_send_image').loaded.length,0)
 assert.equal(p.lookup('not_configured').loaded.length,0)
 assert.equal((await p.resolveExecution(actual('mcp_a_read',result.loaded[0].schemaVersion,{value:'x'}))).ok,false)
 for(const name of TOOL_BRIDGE_NAMES){const disabled=plan(tools,{deniedNames:new Set([name])})
  assert(!disabled.schemas().some(t=>TOOL_BRIDGE_NAMES.includes(t.function.name)))
  assert.equal(disabled.lookup('read').ok,false)}
})

test('successful bridge execution and raw direct same signature dedupe; failures never turn into success',async()=>{
 const tools=[def('web_search'),def('opaque_read')],p=createChatToolMountPlan(tools,{text:'帮我联网搜索'})
 let step=0,ran=0
 await runCircleToolTurn({messages:[],tools,plan:p,authorizeLookup:allow,roundLimit:7,request:async body=>{
  if(step++===0)return reply({tool_calls:[call('web_search','direct',{value:'x'}),call(TOOL_LOOKUP,'find',{query:'web_search'})]})
  if(step===2){const {name,schemaVersion}=last(body).loaded[0];return reply({tool_calls:[call(TOOL_EXECUTE,'dup',actual(name,schemaVersion,{value:'x'}))]})}
  assert.equal(last(body).ok,false)
  assert.match(last(body).error,/未重复执行/)
  return reply({content:'完成已有操作'})
 },execute:async()=>{ran++;return {ok:true}}})
 assert.equal(ran,1)

 const p2=plan([def('different')]);step=0;ran=0
 await runCircleToolTurn({messages:[],tools:[def('different')],plan:p2,authorizeLookup:allow,roundLimit:5,request:async body=>{
  if(step++===0)return reply({tool_calls:[call(TOOL_LOOKUP,'f',{query:'different'})]})
  if(step===2){const {name,schemaVersion}=last(body).loaded[0];return reply({tool_calls:[call(TOOL_EXECUTE,'call',actual(name,schemaVersion,{value:'x'}))]})}
  assert.equal(last(body).ok,false);assert.match(last(body).error,/上游失败/)
  return reply({content:'没做成'})
 },execute:async()=>{ran++;return {ok:false,message:'上游失败'}}})
 assert.equal(ran,1)
})

test('discoverable MCP pool keeps long definitions and tools beyond old mount cap, caches per assistant and scene',async()=>{
 clearChatMcpCatalogCache()
 const long={type:'object',properties:{payload:{type:'string',description:'字'.repeat(12000)}},required:['payload']}
 let person=''
 const fetcher=async(path,init)=>{
  if(path.includes('bindings'))return Response.json({connectionIds:['s']})
  if(path==='/api/mcp')return Response.json({connections:[{id:'s',name:'S'}]})
  const b=JSON.parse(init.body);person=b.person
  return Response.json({tools:b.person==='a'?Array.from({length:75},(_,i)=>({name:'tool_'+i,inputSchema:i===74?long:small})): [{name:'private_b',inputSchema:small}]})
 }
 const a=await loadChatMcpMount(fetcher,'a',undefined,{discoverable:true})
 assert.equal(a.tools.length,75)
 const route=a.routes.get('mcp_s_tool_74')
 assert.deepEqual(route.rawSchema,long)
 const p=plan(a.tools,{routes:a.routes});assert.equal(p.lookup('tool_74').loaded[0].name,'mcp_s_tool_74')
 const b=await loadChatMcpMount(fetcher,'b',undefined,{discoverable:true})
 assert.equal(person,'b');assert.deepEqual(b.tools.map(t=>t.function.name),['mcp_s_private_b'])
 clearChatMcpCatalogCache()
})

test('full schema validation includes $ref/anyOf, nested constraints, null/empty legal and revision deterministic',async()=>{
 const schema={$schema:'https://json-schema.org/draft/2020-12/schema',type:'object',$defs:{row:{type:'object',properties:{n:{type:'integer',minimum:1}},required:['n'],additionalProperties:false}},properties:{value:{anyOf:[{type:'null'},{$ref:'#/$defs/row'}]},empty:{type:'array',items:{type:'integer'},maxItems:0}},required:['value','empty'],additionalProperties:false}
 assert.equal(fullToolArgumentProblem({value:null,empty:[]},schema),'')
 assert.match(fullToolArgumentProblem({value:{n:0},empty:[]},schema),/校验失败/)
 assert.match(fullToolArgumentProblem({value:{n:2,extra:1},empty:[]},schema),/校验失败/)
 assert.equal(await toolSchemaRevision(schema),await toolSchemaRevision(Object.fromEntries(Object.entries(schema).reverse())))
 assert.notEqual(await toolSchemaRevision(schema),await toolSchemaRevision({...schema,required:['value']}))
 assert.match(fullToolArgumentProblem({},{$ref:'https://evil.invalid/schema.json'}),/远端 Schema/)
})

test('mixed bridge preserves long previously allowed group JSON args and invalidates only stale service catalogue',async()=>{
 const tool=def('opaque_long'),p=plan([tool])
 const value='甲'.repeat(12_000)
 let step=0,runs=[]
 await runCircleToolTurn({messages:[],tools:[tool],plan:p,authorizeLookup:allow,roundLimit:5,request:async body=>{
  if(step++===0)return reply({tool_calls:[call(TOOL_LOOKUP,'l',{query:tool.function.name})]})
  if(step===2){const {name,schemaVersion}=last(body).loaded[0];return reply({tool_calls:[call(TOOL_EXECUTE,'e',actual(name,schemaVersion,{value}))]})}
  assert.equal(last(body).ok,true);return reply({content:'完成'})
 },execute:async(name,args)=>{runs.push(args.value);return {ok:true}}})
 assert.deepEqual(runs,[value])
 clearChatMcpCatalogCache()
 let listCalls=0,version=0
 const fetcher=async(path,init)=>{
  if(path.includes('bindings'))return Response.json({connectionIds:['s']})
  if(path==='/api/mcp')return Response.json({connections:[{id:'s',name:'test'}]})
  listCalls++
  return Response.json({tools:[{name:'tool',inputSchema:{...small,description:'version'+version}}]})
 }
 await loadChatMcpMount(fetcher,'a',undefined,{discoverable:true})
 await loadChatMcpMount(fetcher,'b',undefined,{discoverable:true})
 version=1
 invalidateChatMcpCatalog('a','s')
 const a=await loadChatMcpMount(fetcher,'a',undefined,{discoverable:true})
 const b=await loadChatMcpMount(fetcher,'b',undefined,{discoverable:true})
 assert.equal(a.routes.get('mcp_s_tool').rawSchema.description,'version1')
 assert.equal(b.routes.get('mcp_s_tool').rawSchema.description,'version0')
 assert.equal(listCalls,3)
 clearChatMcpCatalogCache()
})

test('circle default limit permits complete long schema discovery without adding actual execution rounds',async()=>{
 const schema={...small,properties:{...small.properties,...Object.fromEntries(Array.from({length:28},(_,i)=>['k'+i,{type:'string',description:'x'.repeat(1200)}]))}}
 const tool=def('opaque_big',schema),tools=[tool],p=plan(tools)
 let requests=0,runs=0
 await runCircleToolTurn({messages:[],tools,plan:p,roundLimit:3,maxCalls:1,authorizeLookup:allow,
  request:async body=>{
   requests++
   if(requests===1)return reply({tool_calls:[call(TOOL_LOOKUP,'look',{query:'opaque_big'})]})
   const r=last(body)
   if(r.loaded){const {name,schemaVersion}=r.loaded[0];return reply({tool_calls:[call(TOOL_DESCRIBE,'page0',{name,schemaVersion,offset:0})]})}
   if(r.definitionChunk){
    const {name,schemaVersion}=r
    if(!r.complete)return reply({tool_calls:[call(TOOL_DESCRIBE,'page'+requests,{name,schemaVersion,offset:r.nextOffset})]})
    const chunks=body.messages.filter(m=>m.role==='tool').map(m=>JSON.parse(m.content)).filter(m=>m.definitionChunk).map(m=>m.definitionChunk)
    assert.deepEqual(JSON.parse(chunks.join('')).parameters,schema)
    return reply({tool_calls:[call(TOOL_EXECUTE,'actual',actual(name,schemaVersion,{value:'pass'}))]})
   }
   assert.equal(body.tools,undefined,'actual-call cap must remain enforced')
   return reply({content:'完成'})
  },execute:async()=>{runs++;return {ok:true}}
 })
 assert(requests>12)
 assert.equal(runs,1)
})

test('repeated or empty lookup does not earn extra request rounds',async()=>{
 const tools=[def('opaque_small')],p=plan(tools)
 let requests=0,runs=0
 await runCircleToolTurn({messages:[],tools,plan:p,roundLimit:3,maxCalls:4,authorizeLookup:allow,
  request:async body=>{
   requests++
   if(!body.tools)return reply({content:'停止'})
   return reply({tool_calls:[call(TOOL_LOOKUP,'lookup'+requests,{query:'opaque_small'})]})
  },execute:async()=>{runs++;return {ok:true}}
 })
 assert.equal(requests,4,'only first lookup counts as progress')
 assert.equal(runs,0)
})
