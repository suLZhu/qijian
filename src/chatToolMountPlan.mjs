import {blocksChatImage} from './chatImageIntent.mjs'
// Select schemas locally. An index lookup only exposes schemas for the next
// model request; it cannot execute a tool or grant approval.
export const TOOL_LOOKUP='qijian_tool_lookup'
// 极简核心：纯闲聊轮次只发能力清单 + 本查找工具（合计约三百 token），
// 其余工具按意图命中或助手自己 lookup 时才挂载，同一条消息内接着可用。
const LOOKUP={type:'function',function:{
  name:TOOL_LOOKUP,
  description:'需要工具但本轮没挂载时，按用途/服务名/工具名查找加载（只加载不执行，加载后本轮紧接着可调用）。不确定有没有工具先查，不要说没功能；纯闲聊不用查。',
  parameters:{type:'object',properties:{query:{type:'string',maxLength:120}},required:['query'],additionalProperties:false},
}}
export const CORE_TOOL_NAMES=['qijian_capabilities','set_alarm','chat_send_voice','chat_send_image','skill_read'] // set_alarm 常挂定醒来；语音/生图常挂（只在已配置/已开启时进池）自己想发不用绕 lookup；skill_read 常挂主动取技能全文
// Direct, natural media requests should mount their tools on the first
// round. Other conversational intentions remain discoverable via lookup.
const imageIntent=/(?:生图|出图|画图|绘图|画(?:一|几|个|幅|张|只|对|点|一下|出来)|再(?:画|来|出)(?:一|张|个)|(?:来|发|画|做|生成|给|想要|要).{0,9}(?:合照|自拍|头像|图片|一张图|一对图)|生成.{0,6}(?:图|头像))|\b(?:image|draw)\b/i
const voiceIntent=/(?:发.{0,5}语音|用语音|语音(?:说|念|聊|回)|念给我|读给我|唱(?:一|首|几|段|个|给|歌)|唱.{0,6}(?:歌|几句|听))|\b(?:voice|tts|sing)\b/i
const groups=[
  ['memory',/记忆|回忆|往事|那次|记得|以前|上次|记下来|记住|长期记忆|聊天记录|前情|原话|纠正|归档|合并.{0,4}记忆|冲突扫描|召回调试|重建索引|recall|memor(?:y|ies)|ombre/i],
  ['notes',/notion|笔记|知识库|文档库|我的文档|页面里写/i],
  ['douyin',/抖音|douyin|刷视频|短视频/i],
  ['mail',/gmail|邮箱|邮件|收件箱|发信|回信|草稿|search threads|get thread|get message|send message|create draft|update draft|list drafts|get draft|list labels|list filters|create filter|create label|update label|label message|label thread|unlabel|trash message|trash thread|untrash|mark message spam|mark thread spam|unmark|apply sensitive|update message labels/i],
  ['weather',/天气|气温|下雨|降水|\b(?:weather|forecast)\b/i],
  ['web',/联网|上网|网上|搜索一下|搜一下|搜一搜|搜索网页|网页|新闻|最新消息|GitHub|Git\s*仓库|查看.{0,6}(?:仓库|源码|README)|读取.{0,6}(?:仓库|源码|README)|查(?:一?下|一查)?(?:天气|新闻|资料|网址|公开信息|价格)|(?:打开|访问)(?:这个)?链接|https?:\/\/|\b(?:web|browse|url)\b/i],
  ['forum',/论坛|发帖|回帖|帖子|楼主|花园|漂流瓶|\b(?:forum|threads?|posts?|repl(?:y|ies)|drift bottles?|huayuan(?:luntan)?)\b/i],
  ['calendar',/日历|待办|日程安排|会议安排|\b(?:calendar|events?)\b/i],
  ['todo',/待办|任务清单|\b(?:todo|to-do|task list)\b/i],
  ['workflow',/工作流|定时任务|提醒我|闹钟|追问|每天.{0,16}提醒|定时|下次唤醒|主动找我|\b(?:workflow|cron|schedule|reminder|alarm)\b/i],
  ['worldbook',/世界书|世界设定|上下文诊断|为什么没命中|注入了什么|\b(?:worldbook|lorebook|context_diagnose)\b/i],
  ['skill',/技能|SKILL|skill_(?:list|read|create|update|set_enabled)|\bskills?\b/i],
  ['theme',/主题包|换主题|美化包|配色|\btheme\b/i],
  ['widget',/小手机|组件|微件|五子棋|桌面|壁纸|文件夹|便签|串门|记账本|倒数日|互动应用|\bwidget\b/i],
  ['file',/文件|目录|工作区|手机待办|\b(?:files?|workspace|directory)\b/i],
  ['lock',/查岗|晚安查岗|锁(?:定|住|一下)?(?:应用|软件|抖音)|应用锁|解锁|少刷|先别刷|暂停.{0,8}(?:应用|软件)|\b(?:app lock|unlock)\b/i],
  ['voice',voiceIntent],
  ['game',/玩游戏|小游戏|大富翁|开一局|游戏屋|童话旅行|默契(?:五十问|问答)|问答(?:存档|进度)|零食铺|\b(?:game|dice|monopoly)\b/i],
  ['profile',/怎么称呼我|给我起.{0,3}昵称|叫我.{1,20}|\b(?:nickname|call name)\b/i],
  ['image',imageIntent],
  ['study',/书房|共读|书架|批注|书评|读书笔记|上架|继续读|读.{0,4}章|日记|灵感|草稿|愿望清单|\b(?:study room|coread|bookshelf|annotation)\b/i],
  ['sugar',/糖罐|代码收藏|代码.{0,12}糖罐|糖罐.{0,12}(?:代码|源码)|源码.{0,12}糖罐|sugar jar/i],
  ['candy',/糖果柜|糖罐|收藏.{0,6}糖|做成糖|摸一颗糖|糖纸|\b(?:candy cabinet|candy jar)\b/i],
  ['album',/相册|相册|存.{0,4}(?:图|照片)|收藏.{0,4}(?:图|照片)|照片.{0,4}(?:存|收藏|留)|\b(?:private album|photo album)\b/i],
]
const hints=raw=>String(raw??'').normalize('NFKC').toLowerCase().replace(/[_-]+/g,' ').slice(0,5000)
function builtin(name){
  if(name.startsWith('memory_'))return 'memory'
  if(name==='set_alarm')return 'workflow'
  if(name==='get_weather')return 'weather'
  if(name==='web_search'||name==='web_read'||name==='open_web_page')return 'web'
  if(name.startsWith('life_workflow_')||name==='followup_prefs'||name==='plan_note'||name==='send_group_message')return 'workflow'
  if(name.startsWith('worldbook_')||name==='context_diagnose')return 'worldbook'
  if(name.startsWith('skill_'))return 'skill'
  if(name.startsWith('theme_pack_'))return 'theme'
  if(name==='phone_widget_mount'||name==='mini_phone_desktop')return 'widget'
  if(name.startsWith('workspace_')||name.startsWith('phone_file'))return 'file'
  if(name.startsWith('autonomous_app_'))return 'lock'
  if(name==='chat_send_voice')return 'voice'
  if(name==='chat_send_image')return 'image'
  if(name==='study_room'||name.startsWith('coread_'))return 'study'
  if(name==='sugar_jar')return 'sugar'
  if(name.startsWith('candy_'))return 'candy'
  if(name==='private_album')return 'album'
  if(name==='schedule_incoming_call'||name==='incoming_call')return 'workflow'
  if(name.startsWith('builtin_game_'))return 'game'
  if(name==='public_calendar')return 'calendar'
  return ''
}
// 记忆自主维护工具（dbeadd7）是维护面、不是召回面：普通「记得/上次」
// 召回轮次若把 list/recall_debug/correct 等一并挂上，6~8 个意图位会被
// 它们占满，用户绑定的 Latent 检索与 memory_search 反而挤不进来
// （latent-window-recall 夹具实测）。维护工具只在维护意图或 lookup 时
// 挂载；memory_search/read 是召回读工具，照常按记忆意图挂。
const MEMORY_MAINTAIN_TOOLS=new Set(['memory_supersede','memory_correct','memory_cleanup'])
const memoryMaintainIntent=/纠正|记错|归档|合并|冲突|召回调试|重建索引|批量|回滚|取代|整理.{0,4}记忆|维护.{0,4}记忆|改.{0,4}记忆|记忆.{0,4}(列表|清单|维护|整理|摘要)|列.{0,4}记忆|记得什么|memory (list|correct|supersede|merge|archive|restore|summary|conflict|reindex|batch|recall)/
const MEMORY_MAINTAIN_KEYWORDS={memory_supersede:/取代|更新/,memory_correct:/纠正|记错/,memory_cleanup:/清理|删除|销毁/}
const readName=/\b(list|search|read|get|find|fetch|query|recall|status|view|preview)\b|查|读|列表/
const writeName=/\b(create|send|write|add|delete|update|remove|move|save|publish|apply|start|exec|reply|post)\b|写|删|发帖|回帖/
const taskIntent=/日历|待办|游戏屋|童话旅行|默契(?:五十问|问答)|问答(?:存档|进度)|零食铺|技能|世界书|糖果柜|糖罐|代码收藏|GitHub|Git\s*仓库|书房|共读|闹钟|每天|新闻|最新消息|天气怎么样|联网|上网|网上|记得|以前|上次|长期记忆|记下来|查|搜|找|列出|读取|查看|看一下|看一看|打开|回忆|记得|上次.{0,12}说|记不记得|核对|提醒|定时|换|玩|开一局|发帖|回帖|发.{0,5}语音|读给我|创建|新增|新建|挂载|放进|放到|添加到|装到|改|删除|保存|发布|写入|解锁|锁.{0,5}应用|少刷|先别刷|帮我|能不能|给我.{0,6}(?:发|画|做)|\b(?:search|open|create|fetch|read|write|find|list|start|play|set|show)\b/i
// 描述相关性（P1-12）：未分类 MCP 工具靠描述可达——查询词（英文词/
// 中文 bigram）命中工具描述即算相关，不再因名字/服务名没关键词就
// 按用途查不到、助手说没功能。只打分不放行执行，预算上限不变。
function descriptionHits(query,entry){
  const hay=hints(entry.description)+' '+hints(entry.name)+' '+hints(entry.service)
  if(!hay.trim())return 0
  const terms=new Set()
  for(const word of query.split(/[^a-z0-9]+/))if(word.length>=3)terms.add(word)
  for(const run of query.match(/[\u4e00-\u9fff]{2,}/g)||[])
    for(let i=0;i+2<=run.length;i++)terms.add(run.slice(i,i+2))
  let hits=0
  for(const term of terms)if(hay.includes(term))hits++
  return hits
}
function rank(query,entry,fromIndex){
  const {name,service,category,isMcp}=entry
  const tokens=hints(name)
  const serviceText=hints(service).trim()
  const alias=hints(entry.id)
  const exact=query===tokens||query===alias||query.includes(' '+tokens+' ')||(tokens.length>=7&&query.includes(tokens))
  // 描述相关性只在助手主动 lookup 时用：初始挂载拿用户原话的 bigram
  // 撞长描述（「用工具获取公开信息」撞出 context_diagnose/mini_phone/
  // web_read）会把无关工具挂上并进粘性集，纯闲聊轮次也背着它们。
  // 初始挂载靠分组关键词/意图，未分类 MCP 靠 lookup 按描述可达。
  const descHits=fromIndex?descriptionHits(query,entry):0
  const intent=fromIndex||taskIntent.test(query)||imageIntent.test(query)||voiceIntent.test(query)||descHits>=2
  const serviceHit=intent&&serviceText.length>=2&&(/^[a-z0-9 ]+$/.test(serviceText)
    ?(' '+query.replace(/[^a-z0-9 ]+/g,' ')+' ').includes(' '+serviceText+' ')
    :query.includes(serviceText))
  const codeJar=/代码收藏|代码.{0,12}糖罐|糖罐.{0,12}(?:代码|源码)|源码.{0,12}糖罐/.test(query)
  if(!fromIndex&&category==='candy'&&codeJar&&!/糖果柜|糖纸/.test(query))return 0
  const relevant=intent&&(groups.some(([key,re])=>category===key&&re.test(query))||(fromIndex&&category==='weather'&&/联网|上网/.test(query)))
  if(!exact&&!serviceHit&&!relevant&&descHits<2)return 0
  // 维护工具不占召回轮次的意图位（lookup 主动查时不受限）。
  if(!fromIndex&&MEMORY_MAINTAIN_TOOLS.has(name)&&!memoryMaintainIntent.test(query))return 0
  let score=exact?100:serviceHit?35:12
  if(relevant)score+=10
  // 用户绑定的外部记忆服务（Latent/Ombre 等 MCP）是他自己的记忆池，
  // 召回意图下优先于内置同类读工具，不被内置工具按注册顺序挤掉。
  if(relevant&&isMcp&&category==='memory')score+=8
  if(MEMORY_MAINTAIN_KEYWORDS[name]?.test(query))score+=8
  if(descHits>=2)score+=Math.min(30,descHits*6)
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
  if(isMcp&&category==='other'&&!exact&&!serviceHit&&descHits<2)return 0
  return score
}

export function createChatToolMountPlan(tools,{text='',routes=new Map(),remembered=[],deniedNames=null,allowLookup=true}={}){
  // deny 真拦两路同义：deniedNames 带 lookup（服务键口径）或 allowLookup=false，都不再提交查找工具
  const lookupDenied=!!deniedNames?.has?.(TOOL_LOOKUP)||allowLookup===false
  const entries=[]
  for(const tool of tools){
    const id=tool?.function?.name
    if(typeof id!=='string'||id===TOOL_LOOKUP||id==='chat_send_image'&&blocksChatImage(text))continue
    const route=routes.get(id)
    const name=route?.name||id
    const service=route?.connectionName||''
    const description=typeof tool?.function?.description==='string'?tool.function.description:''
    const category=route?(groups.find(([,re])=>re.test(hints(name)))?.[0]||
      groups.find(([,re])=>re.test(hints(service)))?.[0]||
      groups.find(([,re])=>re.test(hints(description)))?.[0]||'other'):builtin(name)||'other'
    entries.push({tool,id,name,service,category,isMcp:!!route,description})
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
    const ranked=(exact.length?exact:entries).filter(row=>!selected.has(row.id))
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
  // 极简核心常驻：只有能力清单（197 定，助手自己探索、不说没功能）；
  // 隐藏 MCP/记忆/工作流/联网等一律不默认常驻——纯闲聊不再背 5000+
  // token 工具定义。需要时意图命中（下方 select）或助手 lookup 自开。
  for(const row of entries)if(CORE_TOOL_NAMES.includes(row.id))add(row,18_000,false)
  // 粘性滞回（201/202 + 缓存量测）：工具集一变，其后整段历史的前缀
  // 缓存就断一次（量测 scripts/measure-cache.mjs：一次切换约抵 9 轮
  // 纯闲聊省下的工具 token）。所以意图/lookup 挂载后保留 3 轮纯闲聊
  // 再衰减回极简核心：交替轮次不反复打碎缓存，长闲聊最终只剩核心。
  // remembered 兼容旧格式（字符串数组，视为刚挂载）与新格式 {id,left}。
  const intentNow=taskIntent.test(hints(text))||imageIntent.test(hints(text))||voiceIntent.test(hints(text))
  const rememberedRows=(Array.isArray(remembered)?remembered:[])
    .map(row=>typeof row==='string'?{id:row,left:3}:row)
    .filter(row=>row&&typeof row.id==='string'&&Number(row.left)>0)
  let rememberedCount=0
  for(const {id} of rememberedRows){
    if(rememberedCount>=4)break
    const row=entries.find(e=>e.id===id)
    if(row&&add(row,18_000))rememberedCount++
  }
  // 意图位 8 个（字节预算仍封顶）：记忆召回面已有内置四读工具+
  // memory_search/read+外部记忆 MCP，6 位会把后注册的挤掉。
  select(text,8)
  if(/看得到|看不到|有哪些工具|什么工具|工具还在|mcp\s*还在/i.test(text)){
    let added=0
    for(const row of entries){if(added>=6)break;if(row.isMcp&&add(row,18_000))added++}
  }
  let lookups=0
  return {
    // 本轮实际选中的工具 id：调用方持久化后下一轮作 remembered 带回，
    // 工具集只增不减趋于稳定，不因每轮意图词不同换一套打断前缀缓存。
    selectedIds(){return [...selected]},
    // 下一轮的粘性状态：本轮新挂载（意图/lookup）的重置 3 轮寿命，
    // 仅靠粘性带回的每轮 -1，纯闲聊 3 轮后衰减回极简核心。
    nextRemembered(){
      const previous=new Map(rememberedRows.map(row=>[row.id,Number(row.left)||0]))
      return [...selected]
        .filter(id=>!CORE_TOOL_NAMES.includes(id))
        .map(id=>({id,left:intentNow||!previous.has(id)?3:previous.get(id)-1}))
        .filter(row=>row.left>0)
        .slice(0,8)
    },
    schemas(includeLookup=true){
      const result=entries.filter(row=>selected.has(row.id)).map(row=>row.tool)
      if(includeLookup&&!lookupDenied&&lookups<3&&selected.size<20&&entries.some(row=>!selected.has(row.id)))result.push(LOOKUP)
      return result
    },
    lookup(query){
      if(lookupDenied)return {loaded:[],ok:false,message:'查找工具已被用户在工具权限里禁止，本轮不能用它加载新工具；用已挂载的工具或如实说明。'}
      if(typeof query!=='string'||!query.trim()||query.length>120||lookups>=3)return {loaded:[],message:'查找已达上限或查询无效。请用已有信息回复。'}
      lookups++
      const loaded=select(query,8,true) // 工作流一组 7 件，单次上限须装得下
      const services=[...new Set(entries.filter(row=>row.isMcp&&row.service).map(row=>row.service))].slice(0,8)
      return {loaded,message:loaded.length?'工具已加载：紧接着的下一次请求（同一条消息内）就能直接调用，不需要等用户再发消息，也不要回复说下一轮才能用。现在就调用需要的工具。尚未执行任何工具。'
        :'没有按这个说法匹配到新工具，不要猜测工具名，也不要说没功能。已连接的服务有：'+(services.join('、')||'（无）')+'。换个说法按用途再查，或直接用服务名查。'}
    },
  }
}
