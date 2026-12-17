// Select schemas locally. An index lookup only exposes schemas for the next
// model request; it cannot execute a tool or grant approval.
export const TOOL_LOOKUP='qijian_tool_lookup'
const LOOKUP={type:'function',function:{
  name:TOOL_LOOKUP,
  description:'本轮没有合适工具、但任务可能需要外部服务时，按用途、服务名或工具名查找并加载。用户提到工具/MCP、让你去某服务做事、或你不确定有没有工具时，先查再回答，不要直接说看不到工具。只加载不执行；纯闲聊不用查。',
  parameters:{type:'object',properties:{query:{type:'string',maxLength:120,description:'工具名、服务名或本次要做的事'}},required:['query'],additionalProperties:false},
}}
const groups=[
  ['memory',/记忆|回忆|往事|那次|记得|以前|上次|记下来|记住|长期记忆|聊天记录|前情|原话|recall|memor(?:y|ies)|latent|ombre/i],
  ['notes',/notion|笔记|知识库|文档库|我的文档|页面里写/i],
  ['douyin',/抖音|douyin|刷视频|短视频/i],
  ['mail',/gmail|邮箱|邮件|收件箱|发信|回信|草稿|search threads|get thread|get message|send message|create draft|update draft|list drafts|get draft|list labels|list filters|create filter|create label|update label|label message|label thread|unlabel|trash message|trash thread|untrash|mark message spam|mark thread spam|unmark|apply sensitive|update message labels/i],
  ['weather',/天气|气温|下雨|降水|\b(?:weather|forecast)\b/i],
  ['web',/联网|上网|网上|搜索一下|搜一下|搜一搜|搜索网页|网页|查(?:一?下|一查)?(?:天气|新闻|资料|网址|公开信息|价格)|(?:打开|访问)(?:这个)?链接|https?:\/\/|\b(?:web|browse|url)\b/i],
  ['forum',/论坛|发帖|回帖|帖子|楼主|花园|漂流瓶|\b(?:forum|threads?|posts?|repl(?:y|ies)|drift bottles?|huayuan(?:luntan)?)\b/i],
  ['workflow',/工作流|定时任务|提醒我|日程|每天.{0,16}提醒|定时|\b(?:workflow|cron|schedule|reminder)\b/i],
  ['worldbook',/世界书|世界设定|上下文诊断|为什么没命中|注入了什么|\b(?:worldbook|lorebook|context_diagnose)\b/i],
  ['theme',/主题包|换主题|美化包|配色|\btheme\b/i],
  ['widget',/小手机|组件|微件|五子棋|\bwidget\b/i],
  ['file',/文件|目录|工作区|手机待办|\b(?:files?|workspace|directory)\b/i],
  ['lock',/锁(?:定|住|一下)?(?:应用|软件|抖音)|应用锁|解锁|少刷|先别刷|暂停.{0,8}(?:应用|软件)|\b(?:app lock|unlock)\b/i],
  ['voice',/发.{0,5}语音|语音回复|念给我|读给我|\b(?:voice|tts)\b/i],
  ['game',/玩游戏|小游戏|大富翁|开一局|\b(?:game|dice|monopoly)\b/i],
  ['profile',/怎么称呼我|给我起.{0,3}昵称|叫我.{1,20}|\b(?:nickname|call name)\b/i],
  ['image',/生图|画.{0,5}(?:图|画|头像)|生成.{0,5}(?:图片|头像)|\b(?:image|draw)\b/i],
]
const hints=raw=>String(raw??'').normalize('NFKC').toLowerCase().replace(/[_-]+/g,' ').slice(0,5000)
function builtin(name){
  if(['conversation_search','search_history','read_context','search_by_time','memory_store_candidate','set_alarm'].includes(name))return 'memory'
  if(name==='web_search'||name==='open_web_page')return 'web'
  if(name.startsWith('workflow_')||name.startsWith('life_workflow_')||name==='followup_prefs'||name==='proactive_plan_update')return 'workflow'
  if(name.startsWith('worldbook_')||name==='context_diagnose')return 'worldbook'
  if(name.startsWith('theme_pack_'))return 'theme'
  if(name==='phone_widget_mount')return 'widget'
  if(name.startsWith('workspace_')||name.startsWith('phone_file_'))return 'file'
  if(name.startsWith('autonomous_app_'))return 'lock'
  if(name==='chat_send_voice')return 'voice'
  if(name==='chat_send_image')return 'image'
  if(name==='user_choose_call_name')return 'profile'
  return ''
}
const readName=/\b(list|search|read|get|find|fetch|query|recall|status|view|preview)\b|查|读|列表/
const writeName=/\b(create|send|write|add|delete|update|remove|move|save|publish|apply|start|exec|reply|post)\b|写|删|发帖|回帖/
const taskIntent=/联网|上网|网上|记得|以前|上次|长期记忆|记下来|查|搜|找|列出|读取|查看|看一下|看一看|打开|回忆|记得|上次.{0,12}说|记不记得|核对|提醒|定时|换|玩|开一局|发帖|回帖|发.{0,5}语音|读给我|创建|新增|新建|挂载|放进|放到|添加到|装到|改|删除|保存|发布|写入|解锁|锁.{0,5}应用|少刷|先别刷|帮我|能不能|给我.{0,6}(?:发|画|做)|\b(?:search|open|create|fetch|read|write|find|list|start|play|set|show)\b/i
function rank(query,entry,fromIndex){
  const {name,service,category,isMcp}=entry
  const tokens=hints(name)
  const serviceText=hints(service).trim()
  const alias=hints(entry.id)
  const exact=query===tokens||query===alias||query.includes(' '+tokens+' ')||(tokens.length>=7&&query.includes(tokens))
  const intent=fromIndex||taskIntent.test(query)
  const serviceHit=intent&&serviceText.length>=2&&(/^[a-z0-9 ]+$/.test(serviceText)
    ?(' '+query.replace(/[^a-z0-9 ]+/g,' ')+' ').includes(' '+serviceText+' ')
    :query.includes(serviceText))
  const relevant=intent&&groups.some(([key,re])=>category===key&&re.test(query))
  if(!exact&&!serviceHit&&!relevant)return 0
  let score=exact?100:serviceHit?35:12
  if(relevant)score+=10
  // Within a matching forum service, bring specific requested tools forward.
  if(category==='forum'&&/漂流瓶|捞瓶|拾瓶|drift bottles?/.test(query)&&/drift bottles?/.test(tokens))score+=37
  if(category==='forum'&&/删.{0,14}(?:帖|回复)|delete thread|delete reply/.test(query)&&/delete (?:thread|reply)/.test(tokens))score+=37
  const words=query.split(/[^a-z0-9]+/).filter(s=>s.length>=3&&!['the','and','with','tool'].includes(s))
  if(words.some(word=>tokens.split(' ').includes(word)))score+=7
  if(/发帖|回帖|发.{0,5}语音|创建|修改|新增|删除|保存|发布|写入|发消息|发.{0,4}图/.test(query)){
    if(writeName.test(tokens))score+=4
  }else if(readName.test(tokens))score+=4
  // A generic product category isn't grounds to load unrelated tools from a
  // mixed MCP service. Exact service/name lookup remains a way to find them.
  if(isMcp&&category==='other'&&!exact&&!serviceHit)return 0
  return score
}

export function createChatToolMountPlan(tools,{text='',routes=new Map(),isCompleted=()=>false,allowOpening=false,remembered=[]}={}){
  const entries=[]
  for(const tool of tools){
    const id=tool?.function?.name
    if(typeof id!=='string'||id===TOOL_LOOKUP)continue
    const route=routes.get(id)
    const name=route?.name||id
    const service=route?.connectionName||''
    const category=route?(groups.find(([,re])=>re.test(hints(name)))?.[0]||
      groups.find(([,re])=>re.test(hints(service)))?.[0]||'other'):builtin(name)||'other'
    entries.push({tool,id,name,service,category,isMcp:!!route})
  }
  const selected=new Set()
  const encoder=new TextEncoder()
  let schemaBytes=0
  const add=(row,maxBytes=18_000,countBytes=true)=>{
    const bytes=encoder.encode(JSON.stringify(row.tool)).length+1
    if(selected.has(row.id)||(countBytes&&schemaBytes+bytes>maxBytes))return false
    selected.add(row.id)
    // 常驻工具反正每轮都发，不占按需预算，免得把意图命中的 MCP 工具挤掉。
    if(countBytes)schemaBytes+=bytes
    return true
  }
  const select=(raw,limit,fromIndex=false)=>{
    const query=hints(raw).trim()
    const exact=entries.filter(row=>query===hints(row.name)||query===hints(row.id))
    const ranked=(exact.length?exact:entries).filter(row=>!selected.has(row.id)&&!isCompleted(row.id)&&row.name!=='latent_session_start')
      .map((row,index)=>({row,index,score:rank(query,row,fromIndex)})).filter(row=>row.score>0)
      .sort((a,b)=>b.score-a.score||a.index-b.index)
    const added=[]
    for(const {row} of ranked){
      if(added.length>=limit||selected.size>=20)break
      if(add(row,fromIndex?18_000:9_000))added.push(row)
    }
    // Lookup output is curated metadata, not untrusted MCP descriptions.
    return added.map(row=>fromIndex?{name:row.id,category:row.category}:row.id)
  }
  if(allowOpening){
    const start=entries.find(row=>row.name==='latent_session_start'&&!isCompleted(row.id))
    if(start)add(start,18_000,false)
  }
  for(const row of entries)if(['search_history','read_context','search_by_time','memory_store_candidate','set_alarm','get_weather','web_search','open_web_page','life_workflow_list','life_workflow_create','life_workflow_update','life_workflow_delete','followup_prefs','qijian_capabilities'].includes(row.id))add(row,18_000,false) // 常驻挂载不靠话术触发：自主回忆、联网搜索（不限制）、生活工作流与追问都是助手自己的能力，按需模式挡住会让它误以为没有联网/定不了工作流
  for(const row of entries)if(row.id==='chat_send_image'||row.id==='autonomous_app_lock'||row.id==='autonomous_app_unlock'||row.id.startsWith('phone_file_')||row.id==='phone_files_list')add(row,18_000,false) // Already gated by authorization/state before entering the plan.
  // 上一条消息里 lookup 加载过的工具直接带上：计划每条消息重建，
  // 不记住的话助手每轮都要重新找、还会误以为要等用户下一句才挂载。
  let rememberedCount=0
  for(const id of remembered){if(rememberedCount>=8)break;const row=entries.find(e=>e.id===id);if(row&&!isCompleted(row.id)&&row.name!=='latent_session_start'&&add(row,18_000))rememberedCount++}
  select(text,6)
  if(/看得到|看不到|有哪些工具|什么工具|工具还在|mcp\s*还在/i.test(text)){
    let added=0
    for(const row of entries){if(added>=6)break;if(row.isMcp&&add(row,18_000))added++}
  }
  let lookups=0
  return {
    // 本轮实际选中的工具 id：调用方持久化后下一轮作 remembered 带回，
    // 工具集只增不减趋于稳定，不因每轮意图词不同换一套打断前缀缓存。
    selectedIds(){return [...selected]},
    schemas(includeLookup=true){
      const result=entries.filter(row=>selected.has(row.id)&&!isCompleted(row.id)).map(row=>row.tool)
      if(includeLookup&&lookups<3&&selected.size<20&&entries.some(row=>!selected.has(row.id)&&!isCompleted(row.id)&&row.name!=='latent_session_start'))result.push(LOOKUP)
      return result
    },
    lookup(query){
      if(typeof query!=='string'||!query.trim()||query.length>120||lookups>=3)return {loaded:[],message:'查找已达上限或查询无效。请用已有信息回复。'}
      lookups++
      const loaded=select(query,6,true)
      return {loaded,message:loaded.length?'工具已加载：紧接着的下一次请求（同一条消息内）就能直接调用，不需要等用户再发消息，也不要回复说下一轮才能用。现在就调用需要的工具。尚未执行任何工具。':'没有匹配到新工具。请用已有信息回复，不要猜测工具名。'}
    },
  }
}
