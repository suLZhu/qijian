import test from 'node:test'
import assert from 'node:assert/strict'
import {AGGREGATE_CHAIN_TARGET,normalizeRouteState,normalizeRouteAggregate,saveRouteAggregate,selectAggregateModel,selectLogicalModel,selectedAggregate,removeRouteAggregate} from '../src/routeState.mjs'
import {normalizeVendors,syncVendorProfiles,vendorAllowsChat} from '../src/vendors.mjs'
import {buildAggregatePlan} from '../src/modelRoutes.mjs'
import {runRouteChat} from '../src/chatRouteRunner.mjs'
import {routeTraceHeader} from '../src/routeFallback.mjs'
import {observeRouteTrace,readRouteHealth,refreshRouteHealth} from '../src/routeHealth.mjs'
import {localHandle} from '../src/localBackend.mjs'
import {requestUsageSource,ledgerCallRows} from '../src/usageLedger.mjs'

const vendors=['a','b','c'].map(id=>({id,name:'站点 '+id,endpoint:'https://'+id+'.example.test/v1',keys:[{id:id+'-1',value:'key-'+id}],models:[{id:'physical-'+id,selected:true},{id:'image-c',selected:true},{id:'ProviderA/First',selected:true},{id:'ProviderB/Second',selected:true}]}))
const group=normalizeRouteAggregate({id:'daily',name:'常用中转',logicalIds:['Google/Main','Image'],nodes:vendors.map(v=>({id:v.id,vendorId:v.id,keyId:v.keys[0].id,models:{main:'physical-'+v.id,...(v.id==='c'?{image:'image-c'}:{})}}))})
const payload={model:'main',stream:false,messages:[{role:'user',content:'ping'}]}
const stream={...payload,stream:true}
const routes=buildAggregatePlan(group,'main',vendors)
const success=()=>new Response('{"choices":[{"message":{"content":"OK"}}]}',{headers:{'Content-Type':'application/json'}})
const sse=text=>new Response(text,{headers:{'Content-Type':'text/event-stream'}})
const failure=(status,message)=>new Response(JSON.stringify({error:{message,code:'fixture'}}),{status,headers:{'Content-Type':'application/json'}})
const memory=()=>{const data=new Map();return {getItem:k=>data.get(k),setItem:(k,v)=>data.set(k,v)}}

test('聚合配置独立于旧线路：勾选模型、逐节点映射、停用或缺失映射不送请求',()=>{
  assert.deepEqual(routes.map(r=>[r.model,r.apiKeys]),[['physical-a',['key-a']],['physical-b',['key-b']],['physical-c',['key-c']]])
  assert.deepEqual(buildAggregatePlan(group,'image',vendors).map(r=>r.model),['image-c'])
  assert.deepEqual(buildAggregatePlan(group,'not-selected',vendors),[])
  const disabled=vendors.map(v=>v.id==='a'?{...v,enabled:false}:v)
  assert.deepEqual(buildAggregatePlan(group,'main',disabled).map(r=>r.vendorId),['b','c'])
  const invalid={...group,nodes:[{...group.nodes[0],keyId:'b-1'}]}
  assert.deepEqual(buildAggregatePlan(invalid,'main',vendors),[])
  assert.equal(group.cooldownMs,180000)
})

test('助手级绑定与旧单站切换互不污染；删组后清除悬空模型',()=>{
  let state=saveRouteAggregate(normalizeRouteState({}),group)
  state=selectAggregateModel(state,'a',group.id,'MAIN')
  assert.equal(selectedAggregate(state,'a')?.id,group.id)
  assert.equal(selectedAggregate(state,'b'),null)
  assert.equal(selectedAggregate(selectLogicalModel(state,'a','single'),'a'),null)
  state=removeRouteAggregate(state,group.id)
  assert.equal(selectedAggregate(state,'a'),null)
  assert.deepEqual(state.active,{})
})

test('共享请求器：402/403、429、5xx 和中文余额错误都切站；每站只用自己的模型与 Key',async()=>{
  for(const [status,text] of [[401,'bad credential'],[402,'quota'],[403,'denied'],[404,'model not found'],[429,'busy'],[507,'server'],[400,'你好，余额不足'],[200,'渠道不可用'],[200,'insufficient_quota']]){
    const calls=[]
    const result=await runRouteChat({routes,body:payload,fetchImpl:async(url,init)=>{
      calls.push({url,headers:init.headers,body:JSON.parse(init.body)})
      return calls.length===1?failure(status,text):success()
    }})
    assert.equal(result.ok,true,'status '+status+' '+text)
    assert.equal(result.routeId,routes[1].routeId)
    assert.deepEqual(calls.map(item=>[item.body.model,item.headers.Authorization]),[['physical-a','Bearer key-a'],['physical-b','Bearer key-b']])
    assert.deepEqual(calls[0].body.messages,calls[1].body.messages)
  }
})

test('冷却基于每条线路最终结果，成功换站也记录失败站；过期后重新参与',async()=>{
  const storage=memory()
  let calls=0
  const result=await runRouteChat({routes,body:payload,fetchImpl:async()=>++calls===1?failure(402,'key-a secret'):success()})
  const now=Date.now()
  const trace=routeTraceHeader(result.report)
  assert.match(observeRouteTrace(storage,trace,routes,now),/站点 a.*HTTP 402.*站点 b：成功/)
  assert(!trace.includes('key-a'))
  assert(!JSON.stringify(result.report).includes('key-a'))
  const planned=refreshRouteHealth(routes,storage,now+15)
  const attempted=[]
  const next=await runRouteChat({routes:planned,body:payload,fetchImpl:async url=>{attempted.push(url);return success()}})
  assert.equal(next.report.attempts[0].kind,'cooldown')
  assert.deepEqual(attempted,['https://b.example.test/v1/chat/completions'])
  assert.deepEqual(readRouteHealth(storage,now+180001),{})
})

test('首帧错误可换站；已开始输出后不得换站，原字节完整保留',async()=>{
  const first='data: {"choices":[{"delta":{"role":"assistant"}}]}\n\ndata: {"error":{"message":"quota exhausted"}}\n\n'
  const valid=': heartbeat\n\ndata: {"choices":[{"delta":{"content":"好"}}]}\n\ndata: {"error":"额度耗尽"}\n\n'
  const calls=[]
  const out=await runRouteChat({routes,body:stream,fetchImpl:async url=>{calls.push(url);return sse(calls.length===1?first:valid)}})
  assert.equal(out.routeId,routes[1].routeId)
  assert.equal(await out.upstream.text(),valid)
  assert.equal(calls.length,2)
})

test('失联有上限，真正的用户取消不重试；普通 400 非额度错误不重放',async()=>{
  let n=0
  const out=await runRouteChat({routes,body:payload,aggregateTimeoutMs:12,fetchImpl:async()=>++n===1?new Promise(()=>{}):success()})
  assert.equal(out.routeId,routes[1].routeId)
  assert.equal(out.report.attempts[0].kind,'timeout')
  const c=new AbortController();n=0
  const cancelled=await runRouteChat({routes,body:payload,signal:c.signal,fetchImpl:async()=>{n++;c.abort();return new Promise(()=>{})}})
  assert.equal(n,1)
  assert.equal(cancelled.status,499)
  n=0
  const invalid=await runRouteChat({routes,body:payload,fetchImpl:async()=>{n++;return failure(400,'invalid request schema')}})
  assert.equal(n,1)
  assert.equal(invalid.status,400)
})

test('超过三个节点按显式顺序尝试；全部冷却不撞站并给出 503',async()=>{
  const list=Array.from({length:8},(_,i)=>({...routes[0],routeId:'aggregate:daily:a'+i,label:'站 '+i}))
  let calls=0
  const exhausted=await runRouteChat({routes:list,body:payload,fetchImpl:async()=>{calls++;return failure(500,'failed')}})
  assert.equal(calls,8)
  assert.equal(exhausted.status,503)
  assert.equal(exhausted.report.attempts.length,8)
  const cooled=await runRouteChat({routes:list.map(r=>({...r,cooldownUntil:Date.now()+180000})),body:payload,fetchImpl:async()=>{calls++;return success()}})
  assert.equal(calls,8)
  assert.equal(cooled.status,503)
  assert.match(cooled.error,/冷却中/)
})

test('本地 /api/chat：非流式记忆/辅助请求保留换线报告，次选站映射照常返回',async(t)=>{
  const old=globalThis.fetch;let count=0
  globalThis.fetch=async()=>++count===1?failure(403,'配额耗尽'):success()
  t.after(()=>{globalThis.fetch=old})
  const response=await localHandle('/api/chat',{method:'POST',body:JSON.stringify({routes,body:payload})})
  assert.equal(response.status,200)
  assert.equal(response.headers.get('X-Route-Used'),routes[1].routeId)
  assert.match(observeRouteTrace(memory(),response.headers.get('X-Route-Trace'),routes),/HTTP 403/)
  assert.equal((await response.json()).choices[0].message.content,'OK')
  const source = requestUsageSource(response.headers,{routed:true,routes,vendors,direct:{model:'常用中转',subscription:false}})
  const rows = ledgerCallRows({conversationsByAssistant:{a:[{messages:[{role:'assistant',usage:{at:'2026-12-23T10:00:00Z',model:group.name,rounds:[{...source,promptTokens:10,completionTokens:5}]}}]}]},vendors})
  assert.deepEqual(rows.map(r=>[r.vendorName,r.model,r.site,r.promptTokens+r.completionTokens]),[['站点 b','physical-b','b.example.test',15]])
})


test('勾选模型组合是一个可持久化目标，同家多 Key 先换 Key 再换线',async()=>{
  const target=AGGREGATE_CHAIN_TARGET
  const sources=[
    {...vendors[0],keys:[{id:'main',value:'main-a',role:'primary'},{id:'backup',value:'backup-a',role:'backup'}]},
    vendors[1],
  ]
  const chain={id:'one-chain',name:'我的组合',chain:true,logicalIds:[target],
    nodes:[
      {id:'first',vendorId:'a',enabled:true,keyId:'',models:{[target]:'ProviderA/First'}},
      {id:'second',vendorId:'b',enabled:true,keyId:'',models:{[target]:'ProviderB/Second'}},
    ]}
  let state=saveRouteAggregate(normalizeRouteState({aggregates:[group]}),chain)
  state=selectAggregateModel(state,'a',chain.id,target)
  state=normalizeRouteState(JSON.parse(JSON.stringify(state)))
  assert.equal(selectedAggregate(state,'a')?.chain,true)
  assert.equal(selectedAggregate(state,'b'),null)
  assert.deepEqual(state.aggregates.find(row=>row.id===group.id),group)
  const plan=buildAggregatePlan(selectedAggregate(state,'a'),target,sources)
  assert.deepEqual(plan.map(row=>row.apiKeys),[['backup-a','main-a'],['key-b']])
  const attempts=[]
  const out=await runRouteChat({routes:plan,body:{...payload,model:target},fetchImpl:async (_url,init)=>{
    attempts.push([JSON.parse(init.body).model,init.headers.Authorization])
    return attempts.length<2?failure(402,'余额不足'):success()
  }})
  assert.equal(out.ok,true)
  assert.deepEqual(attempts.map(a=>a[0]),['ProviderA/First','ProviderA/First'])
})


test('非聚合单线路保留备用优先，备用额度耗尽可换主号',async()=>{
  const route={...routes[0],aggregate:false,apiKeys:['backup-a','main-a']}
  const attempts=[]
  const result=await runRouteChat({routes:[route],body:payload,fetchImpl:async (_url,init)=>{
    attempts.push(init.headers.Authorization)
    return attempts.length===1?failure(402,'余额不足'):success()
  }})
  assert.equal(result.ok,true)
  assert.deepEqual(attempts,['Bearer backup-a','Bearer main-a'])
})


test('供应商用途默认聊天，功能站点不参与聊天聚合但保留完整功能模型目录',()=>{
  const input=vendors.map((v,i)=>({...v,...(i===0?{usage:'function'}:i===1?{usage:'unknown'}:{}),models:[{id:'audio-test',selected:true},{id:'physical-'+v.id,selected:true}]}))
  const loaded=normalizeVendors(JSON.parse(JSON.stringify(normalizeVendors(input))))
  assert.deepEqual(loaded.map(v=>v.usage),['function','chat','chat'])
  assert.deepEqual(loaded.map(vendorAllowsChat),[false,true,true])
  assert.deepEqual([...new Set(syncVendorProfiles(loaded,[]).map(profile=>profile.vendorId))],['b','c'],'功能专用不进聊天模型池')
  assert.deepEqual(buildAggregatePlan(group,'main',loaded).map(route=>route.vendorId),['b','c'])
  assert.deepEqual(buildAggregatePlan(group,'main',loaded.map(v=>({...v,usage:'function'}))),[])
  assert.deepEqual(buildAggregatePlan(group,'main',loaded.map(v=>({...v,usage:'chat'}))).map(route=>route.vendorId),['a','b','c'])
})
