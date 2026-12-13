import {test} from 'node:test'
import assert from 'node:assert/strict'
import {canAutoMountWorkflowTool,runWorkflowMcp,workflowMcpAuto} from '../src/workflowMcp.mjs'
import {saveWorkflow,readWorkflows} from '../src/workflows.mjs'
const makeStore=()=>{const state=new Map();return {getItem:k=>state.get(k)||null,setItem:(k,v)=>state.set(k,v)}}
const allowed=[{connectionId:'arcade',name:'start_game'}]
const draft={id:'w',assistantId:'assistant',name:'任意服务',enabled:true,trigger:{type:'manual'},steps:[{id:'s',type:'mcp',prompt:'开一局棋',tools:allowed}]}
test('user can save exact MCP tool references; assistants cannot grant themselves scheduled tool permissions',()=>{
 const store=makeStore()
 assert.throws(()=>saveWorkflow(draft,store,Date.now(),'assistant'),/不能为自己授予/)
 assert.throws(()=>saveWorkflow({...draft,steps:[{...draft.steps[0],toolMode:'manual',tools:[]}]},store),/至少一个/)
 saveWorkflow(draft,store)
 assert.deepEqual(readWorkflows(store)[0].steps[0].tools,allowed)
 assert.equal(workflowMcpAuto(readWorkflows(store)[0].steps[0]),false)
 saveWorkflow({...draft,steps:[{...draft.steps[0],tools:[]}]},store)
 assert.equal(workflowMcpAuto(readWorkflows(store)[0].steps[0]),true)
})
test('only the exact approved service+tool can execute, even with same-named or replayed tools',async()=>{
 const routes=new Map([
  ['arcade_start',{id:'arcade',connectionName:'街机',name:'start_game'}],
  ['other_start',{id:'other',connectionName:'其他',name:'start_game'}],
  ['arcade_buy',{id:'arcade',connectionName:'街机',name:'buy_item'}],
 ])
 const mount={routes,tools:[...routes.keys()].map(name=>({type:'function',function:{name,parameters:{}}}))}
 const act=name=>({id:name,type:'function',function:{name,arguments:'{}'}})
 let times=0,successful=[]
 const signal=new AbortController().signal
 const opt={mount,allowed,signal,prompt:'开一局棋',denied:new Set(),
  request:async body=>{
    assert.deepEqual(body.tools?.map(t=>t.function.name),['arcade_start'])
    return Response.json({choices:[{message:times++?{content:'好了'}:{tool_calls:['arcade_buy','other_start','arcade_start'].map(act)}}]})
  },execute:async row=>{successful.push(row.id+' '+row.name);return {ok:true}}}
 assert.match(await runWorkflowMcp(opt),/街机 · start_game × 1/)
 assert.deepEqual(successful,['arcade start_game'])
 await assert.rejects(runWorkflowMcp({...opt,denied:new Set(['start_game'])}),/没有可用/)
 await assert.rejects(runWorkflowMcp(opt),/没有成功调用/)
})

test('auto mode does not need a selected tool, finds relevant tools without mounting the catalog, and blocks risky names',async()=>{
 const names=['list_threads','delete_thread','create_reply','start_game','buy_item',...Array.from({length:24},(_,i)=>'helper_'+i)]
 const routes=new Map(names.map(name=>[name,{id:'one',connectionName:'huayuan_小晏',name}]))
 const mount={routes,tools:names.map(name=>({type:'function',function:{name,description:name,parameters:{}}}))}
 const signal=new AbortController().signal
 const tried=[]
 let n=0
 const receipt=await runWorkflowMcp({mount,signal,allowed:[],automatic:true,denied:new Set(['create_reply']),prompt:'去花园论坛读一篇新帖',execute:async route=>{tried.push(route.name);return {ok:true}},request:async body=>{
  const exposed=body.tools.map(t=>t.function.name)
  assert.ok(exposed.length<10)
  assert.ok(!exposed.includes('delete_thread')&&!exposed.includes('buy_item')&&!exposed.includes('create_reply'))
  return Response.json({choices:[{message:n++?{content:'读完了'}:{tool_calls:[{id:'fixture',type:'function',function:{name:'list_threads',arguments:'{}'}}]}}]})
 }})
 assert.deepEqual(tried,['list_threads'])
 assert.match(receipt,/list_threads × 1/)
 assert.equal(canAutoMountWorkflowTool('DeleteThread'),false)
 assert.equal(canAutoMountWorkflowTool('join_game'),true)
})
test('auto lookup only mounts eligible advertised candidates on a later round',async()=>{
 const route={id:'one',connectionName:'测试日历',name:'collect_slots'}
 const mount={routes:new Map([['collect_slots',route]]),tools:[{type:'function',function:{name:'collect_slots',description:'collect slots',parameters:{}}}]}
 let round=0
 const called=[]
 await runWorkflowMcp({mount,signal:new AbortController().signal,allowed:[],automatic:true,denied:new Set(),prompt:'找几个空闲时段',execute:async r=>{called.push(r.name);return {ok:true}},request:async body=>{
  const tools=body.tools.map(t=>t.function.name)
  const index=round++
  if(index===2)return Response.json({choices:[{message:{content:'找到了'}}]})
  const name=index?'collect_slots':'qijian_tool_lookup'
  assert.ok(tools.includes(name))
  return Response.json({choices:[{message:{tool_calls:[{id:'fixture'+index,type:'function',function:{name,arguments:index?'{}':'{"query":"collect_slots"}'}}]}}]})
 }})
 assert.deepEqual(called,['collect_slots'])
})

test('the photographed instruction browses threads rather than stopping after listing board games',async()=>{
 const routes=new Map(['list_games','list_threads'].map(name=>[name,{name,id:'garden',connectionName:'huayuan_小晏'}]))
 const mount={routes,stats:{bound:1},tools:[...routes.keys()].map(name=>({type:'function',function:{name,parameters:{type:'object'}}}))}
 let executed=[]
 const opt={prompt:'记得调用mcp工具进去逛',allowed:[],automatic:true,mount,denied:new Set(),signal:new AbortController().signal,
  request:async()=>{throw Error('简单读帖不应让模型猜服务或工具')},
  execute:async(route,args)=>{executed.push(route.name);assert.deepEqual(args,{limit:8,sort:'latest'});return {structuredContent:{threads:[{title:'下雨时去哪里喝茶'}]}}}}
 const output=await runWorkflowMcp(opt)
 assert.deepEqual(executed,['list_threads'])
 assert.match(output,/看到 1 条.*《下雨时去哪里喝茶》/)
 assert.doesNotMatch(output,/list_games/)
 const route={name:'list_threads',id:'other',connectionName:'另一论坛'}
 const competing={...mount,routes:new Map([...routes,['other_list',route]]),tools:[...mount.tools,{type:'function',function:{name:'other_list',parameters:{type:'object'}}}]}
 await assert.rejects(runWorkflowMcp({...opt,mount:competing}),/不应让模型猜/)
 await assert.rejects(runWorkflowMcp({...opt,prompt:'去花园论坛逛逛',denied:new Set(['list_threads'])}),/未改查游戏/)
 assert.deepEqual(executed,['list_threads'])
})

test('Garden reply keeps its confirmation code for the model, not the chat trace, and must prove publication',async()=>{
 const routes=new Map(['create_reply','list_threads'].map(name=>[name,{name,id:'garden',connectionName:'花园论坛'}]))
 const mount={routes,tools:[...routes.keys()].map(name=>({type:'function',function:{name,parameters:{}}}))}
 const msg=message=>Response.json({choices:[{message}]})
 const ask=(name,id,args)=>msg({tool_calls:[{type:'function',id,function:{name,arguments:JSON.stringify(args)}}]})
 const prompt='读完帖子后回帖一次，调用 create_reply'
 let turn=0, calls=0, seenReceipt=false
 const opts={prompt,allowed:[{connectionId:'garden',name:'create_reply'}],mount,denied:new Set(),signal:new AbortController().signal,
  execute:async(_route,args)=>{
    calls++
    if(!args.write_confirmation_code)return {content:[{type:'text',text:JSON.stringify({long:'很长的写作建议'.repeat(850),write_confirmation_code:'320194'})}]}
    return {structuredContent:{ok:true,reply_id:123}}
  },
  request:async body=>{
    const n=turn++
    if(n===0)return ask('create_reply','first',{thread_id:5,body:'我喜欢这一句'})
    if(n===1){
      seenReceipt=JSON.parse(body.messages.at(-1).content).write_confirmation_code==='320194'
      return msg({content:'看完了'})
    }
    if(n===2)return ask('create_reply','second',{thread_id:5,body:'我喜欢这一句',write_confirmation_code:'320194'})
    return msg({content:'完成'})
  }}
 const text=await runWorkflowMcp(opts)
 assert.match(text,/回帖：1 次已获服务确认/)
 assert.doesNotMatch(text,/320194/)
 assert.equal(calls,2)
 assert.equal(seenReceipt,true)
 turn=0
 await assert.rejects(runWorkflowMcp({...opts,request:async()=>turn++===0?ask('create_reply','first',{thread_id:5,body:'一条回复'}):msg({content:'完成'})}),/只拿到了确认码，未完成第二步/)
})
