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

test('纯闲聊只发极简核心（能力清单+查找），隐藏 MCP/记忆/工作流不常驻',()=>{
 const withCore=[...all,def('qijian_capabilities'),def('life_workflow_create'),def('search_history'),def('followup_prefs')]
 const plan=createChatToolMountPlan(withCore,{text:'晚安，做个好梦',routes})
 assert.deepEqual(names(plan.schemas()),['qijian_capabilities',TOOL_LOOKUP])
 assert.ok(JSON.stringify(plan.schemas()).length<JSON.stringify(withCore).length/10)
 assert.deepEqual(names(plan.schemas(false)),['qijian_capabilities'])
 assert.deepEqual(names(createChatToolMountPlan(withCore,{text:'今天下雨了，论坛也挺热闹。',routes}).schemas()),['qijian_capabilities',TOOL_LOOKUP])
 // 命中关键词/意图才挂载对应工具
 assert(names(createChatToolMountPlan(withCore,{text:'帮我查一下天气',routes}).schemas()).includes('web_search'))
 assert(names(createChatToolMountPlan(withCore,{text:'帮我定个每天提醒我的工作流',routes}).schemas()).includes('life_workflow_create'))
 assert(names(createChatToolMountPlan(withCore,{text:'你记得我们上次聊的吗，帮我查一下',routes}).schemas()).includes('search_history'))
 assert(names(createChatToolMountPlan(all,{text:'在桌面挂载一个五子棋，并放进这条聊天',routes}).schemas()).includes('phone_widget_mount'))
 assert(names(createChatToolMountPlan(all,{text:'帮我把抖音锁一下，少刷一会儿',routes}).schemas()).includes('autonomous_app_lock'))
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
 assert.deepEqual(names(plan.schemas()),['mcp_a_latent_session_start',TOOL_LOOKUP])
 complete=true
 assert.deepEqual(names(plan.schemas()),[TOOL_LOOKUP])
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
 assert.deepEqual(seen[0],[TOOL_LOOKUP])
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
 // 粘性只在仍有任务意图时带回；纯闲聊不带，工具集自然衰减。
 const next=createChatToolMountPlan(all,{text:'继续帮我查一下',routes,remembered:loadedIds})
 assert(names(next.schemas()).includes('mcp_a_weather_fetch'))
 // 滞回：刚挂载的工具保留 3 轮纯闲聊（防工具集切换打碎历史缓存），
 // 之后衰减回极简核心。
 let remembered=first.nextRemembered()
 for(let i=0;i<3;i++){
   const idle=createChatToolMountPlan(all,{text:'晚安，做个好梦',routes,remembered})
   assert(names(idle.schemas()).includes('mcp_a_weather_fetch'),'滞回第'+(i+1)+'轮应保留')
   remembered=idle.nextRemembered()
 }
 const decayed=createChatToolMountPlan(all,{text:'晚安，做个好梦',routes,remembered})
 assert(!names(decayed.schemas()).includes('mcp_a_weather_fetch'))
 const stale=createChatToolMountPlan(all,{text:'晚安',routes,remembered:['mcp_ghost_tool']})
 assert(!names(stale.schemas()).some(name=>name.includes('ghost')))
})

test('web_read 走工具发现：纯闲聊不常驻，lookup 按用途加载',()=>{
 const tools=[def('qijian_capabilities'),
  {type:'function',function:{name:'web_read',description:'自主读一个公开网页，提取标题正文主链接，GitHub 公开仓库可读 README 目录源码，长文续读',parameters:{type:'object'}}},
  {type:'function',function:{name:'context_diagnose',description:'诊断上下文结构，挂载工具及公开参数，世界书条目',parameters:{type:'object'}}},
  {type:'function',function:{name:'mini_phone_desktop',description:'查看布置小手机私人房间，你用工具写进配置',parameters:{type:'object'}}}]
 const idle=createChatToolMountPlan(tools,{text:'晚安，睡个好觉'})
 assert.deepEqual(names(idle.schemas()),['qijian_capabilities',TOOL_LOOKUP])
 // 通用话术撞长描述 bigram 不在初始挂载期误挂无关工具进粘性集
 const generic=createChatToolMountPlan(tools,{text:'用工具获取公开信息'})
 assert(!names(generic.schemas()).includes('context_diagnose'))
 assert(!names(generic.schemas()).includes('mini_phone_desktop'))
 const plan=createChatToolMountPlan(tools,{text:'晚安'})
 assert(plan.lookup('读网页正文').loaded.some(row=>row.name==='web_read'))
 assert(names(plan.schemas()).includes('web_read'))
})

test('自然生图、语音请求首轮挂载；明确拒绝时连粘性和 lookup 都不开放生图',()=>{
 const tools=[def('qijian_capabilities'),def('chat_send_image'),def('chat_send_voice')]
 for(const text of ['来张合照','哥，我想让你画一对头像','给我生成个头像'])assert(names(createChatToolMountPlan(tools,{text}).schemas()).includes('chat_send_image'),text)
 for(const text of ['用语音说晚安','唱一首歌给我听','念给我听'])assert(names(createChatToolMountPlan(tools,{text}).schemas()).includes('chat_send_voice'),text)
 const refused=createChatToolMountPlan(tools,{text:'别真的出图，先聊聊天',remembered:['chat_send_image']})
 assert(!names(refused.schemas()).includes('chat_send_image'))
 assert(!refused.lookup('chat_send_image').loaded.some(row=>row.name==='chat_send_image'))
})

test('记忆维护工具不占召回意图位：Latent 检索与历史搜索照常挂载，维护意图才挂维护工具',()=>{
 // 注册顺序复刻 App：记忆自维护工具在前、内置历史读工具居中、MCP 最后。
 const maintain=['memory_list','memory_search','memory_read','memory_correct','memory_supersede','memory_merge','memory_archive','memory_restore','memory_summary_edit','memory_conflict_scan','memory_reindex','memory_batch_edit','memory_recall_debug'].map(name=>def(name,400))
 const history=['conversation_search','search_history','read_context','search_by_time'].map(name=>def(name,300))
 const tools=[def('qijian_capabilities'),...maintain,...history,def('mcp_a_latent_search',300),def('mcp_a_latent_append',300)]
 const recall=names(createChatToolMountPlan(tools,{text:'我刚进来，还记得上次说的灯塔吗？',routes}).schemas())
 assert(recall.includes('mcp_a_latent_search'),recall.join(','))
 assert(recall.includes('search_history'),recall.join(','))
 assert(recall.includes('memory_search'),recall.join(','))
 for(const name of ['memory_list','memory_recall_debug','memory_correct','memory_batch_edit'])
   assert(!recall.includes(name),name+' 不应占召回意图位')
 const upkeep=names(createChatToolMountPlan(tools,{text:'这条记忆记错了，帮我纠正，重复的合并掉，旧的归档',routes}).schemas())
 for(const name of ['memory_correct','memory_merge','memory_archive'])
   assert(upkeep.includes(name),name+' 应在维护意图挂载：'+upkeep.join(','))
 // lookup 主动查维护工具不受召回排除影响。
 const plan=createChatToolMountPlan(tools,{text:'还记得上次吗',routes})
 assert(plan.lookup('memory_batch_edit 批量整理记忆').loaded.some(row=>row.name==='memory_batch_edit'))
})
