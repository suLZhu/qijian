import {test} from 'node:test'
import assert from 'node:assert/strict'
import {createChatToolMountPlan,TOOL_LOOKUP} from '../src/chatToolMountPlan.mjs'
import {runCircleToolTurn} from '../src/circleTools.mjs'
import {normalizeChatDisplay} from '../src/chatDisplayPrefs.mjs'

const def=(name,length=0)=>({type:'function',function:{name,description:'x'.repeat(length),parameters:{type:'object'}}})
const names=tools=>tools.map(x=>x.function.name)
const local=['web_search','open_web_page','theme_pack_apply','phone_file_write','worldbook_search_entries','workflow_create','autonomous_app_lock','conversation_search','phone_widget_mount'].map(name=>def(name))
const routes=new Map([
 ['mcp_a_forum_search',{name:'forum_search',connectionName:'论坛'}],
 ['mcp_a_post_reply',{name:'post_reply',connectionName:'论坛'}],
 ['mcp_a_latent_session_start',{name:'latent_session_start',connectionName:'Latent'}],
 ['mcp_a_latent_search',{name:'latent_search',connectionName:'Latent'}],
 ['mcp_a_weather_fetch',{name:'weather_fetch',connectionName:'天气站'}],
])
const all=[...local,...[...routes.keys()].map(name=>def(name,1500))]

test('a plain chat sends one small lookup schema, not other built-in or MCP tool definitions',()=>{
 const plan=createChatToolMountPlan(all,{text:'晚安，做个好梦',routes})
 assert.deepEqual(names(plan.schemas()),['web_search','open_web_page','phone_file_write','autonomous_app_lock',TOOL_LOOKUP])
 assert.ok(JSON.stringify(plan.schemas()).length<JSON.stringify(all).length/10)
 assert.deepEqual(names(plan.schemas(false)),['web_search','open_web_page','phone_file_write','autonomous_app_lock'])
 assert.deepEqual(names(createChatToolMountPlan(all,{text:'今天下雨了，论坛也挺热闹。',routes}).schemas()),['web_search','open_web_page','phone_file_write','autonomous_app_lock',TOOL_LOOKUP])
 assert(names(createChatToolMountPlan(all,{text:'在桌面挂载一个五子棋，并放进这条聊天',routes}).schemas()).includes('phone_widget_mount'))
 assert(names(createChatToolMountPlan(all,{text:'别锁待锁定示例 10 分钟',routes}).schemas()).includes('autonomous_app_lock'))
 assert.equal(normalizeChatDisplay({}).toolMountMode,'adaptive')
 assert.equal(normalizeChatDisplay({toolMountMode:'full'}).toolMountMode,'full')
})

test('routing keeps capabilities separate and expands only permitted, matching tools',()=>{
 const plan=createChatToolMountPlan(all,{text:'去论坛搜一下帖子',routes})
 assert(names(plan.schemas()).includes('mcp_a_forum_search'))
 assert(!names(plan.schemas()).includes('mcp_a_latent_search'))
 assert.deepEqual(plan.lookup('不在绑定中的 ghost').loaded,[])
 assert.deepEqual(plan.lookup('weather_fetch').loaded,[{name:'mcp_a_weather_fetch',category:'weather'}])
 assert(names(plan.schemas()).includes('mcp_a_weather_fetch'))
 plan.lookup('forum_search')
 assert(!names(plan.schemas()).includes(TOOL_LOOKUP))
})

test('note intent mounts bound Notion read tools without naming the service',()=>{
 const notionRoutes=new Map([
  ['mcp_n_notion_search',{name:'notion-search',connectionName:'Notion'}],
  ['mcp_n_notion_fetch',{name:'notion-fetch',connectionName:'Notion'}],
 ])
 const tools=[...local,...[...notionRoutes.keys()].map(name=>def(name,800))]
 const plan=createChatToolMountPlan(tools,{text:'帮我查一下我的笔记里写了什么',routes:notionRoutes})
 assert(names(plan.schemas()).includes('mcp_n_notion_search'))
 const idle=createChatToolMountPlan(tools,{text:'晚安，做个好梦',routes:notionRoutes})
 assert(!names(idle.schemas()).some(name=>name.includes('notion')))
})

test('one-time Latent recall stays available on opening and drops after success without blocking recall later',()=>{
 let complete=false
 const plan=createChatToolMountPlan(all,{text:'早',routes,allowOpening:true,isCompleted:n=>complete&&n.endsWith('latent_session_start')})
 assert.deepEqual(names(plan.schemas()),['web_search','open_web_page','phone_file_write','autonomous_app_lock','mcp_a_latent_session_start',TOOL_LOOKUP])
 complete=true
 assert.deepEqual(names(plan.schemas()),['web_search','open_web_page','phone_file_write','autonomous_app_lock',TOOL_LOOKUP])
 assert(plan.lookup('记忆').loaded.some(row=>row.name==='mcp_a_latent_search'))
 assert(!names(plan.schemas()).includes('mcp_a_latent_session_start'))
})

test('caps total serialized schema bytes even when a service has many large tools',()=>{
 const entries=Array.from({length:40},(_,i)=>['mcp_a_forum_'+i,{name:'forum_'+i,connectionName:'论坛'}])
 const plan=createChatToolMountPlan(entries.map(([n])=>def(n,6000)),{text:'论坛',routes:new Map(entries)})
 assert(names(plan.schemas()).length<4)
 plan.lookup('论坛')
 assert(Buffer.byteLength(JSON.stringify(plan.schemas()))<19_000)
})

test('adaptive group lookup adds only matching schemas, never executes an unadvertised/replayed tool',async()=>{
 const plan=createChatToolMountPlan(all,{text:'问个问题',routes})
 const seen=[],executed=[]
 const call=(name,id,arguments_)=>({id,function:{name,arguments:JSON.stringify(arguments_)}})
 const steps=[
  [call(TOOL_LOOKUP,'look',{query:'weather_fetch'}),call('mcp_a_post_reply','replay',{})],
  [call('mcp_a_weather_fetch','go',{city:'测试'})],
  [],
 ]
 const answer=await runCircleToolTurn({messages:[],tools:all,plan,roundLimit:5,
  request:async body=>{
   const n=seen.length;seen.push(names(body.tools||[]))
   return Response.json({choices:[{message:{content:n===2?'完成':null,tool_calls:steps[n]}}]})
  },
  execute:async (name,args)=>{executed.push([name,args]);return {ok:true}},
 })
 assert.equal(answer,'完成')
 assert.deepEqual(executed,[['mcp_a_weather_fetch',{city:'测试'}]])
 assert.deepEqual(seen[0],['web_search','open_web_page','phone_file_write','autonomous_app_lock',TOOL_LOOKUP])
 assert(seen[1].includes('mcp_a_weather_fetch'))
 assert(!seen[1].includes('mcp_a_post_reply'))
})

test('用户问工具/MCP 时直接挂上 MCP 工具，不让助手说看不到',()=>{
 const plan=createChatToolMountPlan(all,{text:'你看得到工具吗？MCP 还在吗',routes})
 const mounted=names(plan.schemas())
 assert.ok(mounted.some(name=>name.startsWith('mcp_a_')),mounted.join(','))
})

test('lookup 加载的工具下一条消息直接挂上，文案不让模型等用户下一句',()=>{
 const first=createChatToolMountPlan(all,{text:'为什么会这样',routes})
 const found=first.lookup('weather_fetch')
 assert.match(found.message,/同一条消息内/)
 assert.match(found.message,/不需要等用户再发消息/)
 const loadedIds=found.loaded.map(row=>row.name)
 const next=createChatToolMountPlan(all,{text:'为什么会这样',routes,remembered:loadedIds})
 assert(names(next.schemas()).includes('mcp_a_weather_fetch'))
 const stale=createChatToolMountPlan(all,{text:'晚安',routes,remembered:['mcp_ghost_tool']})
 assert(!names(stale.schemas()).some(name=>name.includes('ghost')))
})
