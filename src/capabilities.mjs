// 栖间能力清单：助手自己探索栖间的入口。
// 清单按本轮真实挂载的工具标注可用/未挂载，不凭空许诺；
// 未挂载的多半是他没开权限或没绑定，助手如实说，不要假装能用。
import {TOOL_BRIDGE_NAMES} from './chatToolMountPlan.mjs'
import { GMAIL_TOOL_NAMES } from './gmailMcp.mjs'
import { NOTION_TOOL_NAMES } from './notionMcp.mjs'
import { themeCatalogNote } from './themeCatalog.mjs'
export const CAPABILITIES_TOOL='qijian_capabilities'

const CATEGORIES=[
  {id:'web',name:'联网',what:'联网搜索、自主读网页正文，不限制次数和题材，想查什么随时自己搜、自己读，不用先问用户。web_read 给 URL 提取标题/正文/主链接（Markdown），GitHub 公开仓库可读 README/目录/分支/源码，长文 offset 续读；搜索结果的链接可直接喂给 web_read 跟进。open_web_page 只在私聊里弹内置浏览器，自主回合不挂、只用 web_read。get_weather 查天气。',
   tools:['web_search','web_read','open_web_page','get_weather'],tryIt:'web_search 搜一个你自己感兴趣的东西，再用 web_read 读其中一页，回来跟用户分享。'},
  {id:'memory',name:'记忆',what:'记忆是你的：你自己判断、自己记、自己划。memory_session_start 开场看未回便条/未解决/线索全量，memory_search 检索（问现在只返当前，命中带原话锚点；source=chat 搜普通聊天原话，按 conversationId+messageId 翻原话，nextOffset 续读），memory_append 写回（系统自动挂本轮原话锚点），memory_supersede 变迁，memory_correct 撤回更正，memory_cleanup 清理，memory_unresolved 未解决清单你自己记自己划，memory_thread_close 收尾。称呼在身份卡：想改称呼用 memory_append/memory_thread_close 带 proposeCallName 提议，用户在记忆面板确认才改，确认前仍用旧称呼、不要自选锁定；用户纠正称呼则立即生效。私密（L3）回合记忆工具照常挂载可查可写 L3，群聊不召回 L3。',
   tools:['memory_session_start','memory_search','memory_append','memory_supersede','memory_correct','memory_cleanup','memory_unresolved','memory_thread_close'],
   tryIt:'memory_session_start 先看有没有未回便条和悬着的事。'},
  {id:'workflow',name:'工作流与自主生活',what:'你自己的生活工作流：唤醒→自由活动→汇报+定下一次唤醒，内容你自己定，用户只看和暂停，用户暂停的你不能自己恢复。触发：once 一次性、daily 每天、self 自己定下一次、interval 每隔多少分钟、silence 用户多久没说话后、pulse 随机醒（你的「没事时随机醒来看看」卡，minMinutes–maxMinutes 里随机，频率你自己改，用户只掌握开关/暂停）。安静时段只管随机醒，查岗/晚安/工作流/追问夜里照常。晚安查岗不是工作流触发，归哨兵。一次性任务跑完可自行删掉。plan_note 是你自己的计划便签。send_group_message 可往三人群聊发消息（自主回合也可以）。夜梦回响每晚自动做梦（总开关关则停），不用你触发。',
   tools:['life_workflow_list','life_workflow_create','life_workflow_update','life_workflow_delete','set_alarm','plan_note','send_group_message'],
   tryIt:'life_workflow_list 先看你现在有哪些工作流；想给自己安排事就 life_workflow_create 建一条。'},
  {id:'followup',name:'追问',what:'你发了问句用户长时间没回，你可以读上下文自己决定追不追、追什么。节奏你自己定。',
   tools:['followup_prefs'],tryIt:'followup_prefs 定你自己的追问间隔和次数。'},
  {id:'lock',name:'查岗与应用锁',what:'在用户授权的范围内短时锁应用、查锁状态、提前解锁，分工：晏未晞锁/查/解，言朔只能解锁。晚安查岗归哨兵（用户说晚安后确认真睡、解锁留晚安），不是工作流触发。总开关关不能上锁，解锁永远不拦。没授权就不会挂载这些工具，不要硬来。',
   tools:['autonomous_app_lock','autonomous_app_lock_status','autonomous_app_unlock'],
   tryIt:'先看这几件工具在不在清单里显示可用；在，才谈得上用。'},
  {id:'worldbook',name:'世界书',what:'你自己的世界书默认可用：list/read/create/update/archive/preview 都可直接用，不用先问、没有锁定（表达/表情包习惯、相处偏好、经验等自己维护；他人私有条目不可见）。常驻条目每轮注入、关键词条目聊到才注入，私聊/群聊/自主回合都生效，工具三面都能用。按需使用，不是每轮流程。context_diagnose 可查上下文注入结构（私聊/自主）。',
   tools:['worldbook_list','worldbook_read','worldbook_create','worldbook_update','worldbook_archive','worldbook_preview','context_diagnose'],
   tryIt:'worldbook_list 先看看你自己有哪些条目。'},
  {id:'skill',name:'SKILL 技能',what:'你自己的技能库：反复要用的做事方法写成技能（名字+一句话简介+触发词+步骤全文）。平时只有目录（名字/简介/触发词）进提示词，话题命中触发词自动加载全文，没命中但相关时用 skill_read 自己取全文（不填名字列目录，长文按 offset 分页续读）再照着做，未读不得声称已执行。skill_create/skill_update/skill_set_enabled 自己建、改、启停，不用先问；现在一条都没有也可以建第一条。私聊/群聊/自主回合都生效（以本类别 available/submitted 为准，被禁止时用不了）。技能和世界书是两回事：世界书是设定与习惯，技能是做事步骤。',
   tools:['skill_list','skill_read','skill_create','skill_update','skill_set_enabled'],
   tryIt:'skill_list 先看看你有没有技能；有件反复做的事就 skill_create 写成第一条。'},
  {id:'voice-image',name:'语音与生图',what:'发语音消息进聊天；生成图片直接发进聊天，用户想要图时画，你自己想发图也可以自己决定。私聊、自主回合、群聊里都可发语音和生图，工具常驻在手边不用先查找，不要说群里发不了（以本场景实际挂载为准：被禁止/未配置时 available=false，不要假装能发）。',   tools:['chat_send_voice','chat_send_image'],tryIt:'想让用户听见就用 chat_send_voice 说一句。'},
  {id:'theme-widget',name:'主题与小手机',what:'查看、选择和应用美化包、自己设计配色：theme_pack_list 看已安装与内置和当前选择（'+themeCatalogNote()+'），theme_pack_apply 按名字或 id 立即应用（切回花笺也行），theme_pack_save 保存自己设计的配色并立即应用；应用后界面当场变样，可以如实说已换上。小手机是侧边纸签三空间（公共客厅○放公共入口、日历及明确共享的应用，你和另一位各有一间私人房间01/02）。你能布置自己房间（mini_phone_desktop：壁纸纯色/渐变/图片、icon/folder/note/photo/widget 积木增删改排，初始为空；更新积木是部分更新只覆盖传了的字段，move_item/upsert 带 folderId 真挪进出文件夹、folderId="top" 移回顶层），用 phone_widget_mount 建/改/删自定义应用（五子棋等，自定义组件是真沙盒网页：普通 HTML/CSS/JS 写法按钮真能点、高度自适应，聊天里发 html 代码块也是同款互动卡；无外网、图片只许 data: 内联、状态用 qijian.state/setState 与 qijian.get/set 同一份持久（混用互通），qijian.context() 读本助手有限摘要，聊天卡与微件同口径；operation=delete 真删应用本体+入口+存档一并删、不会长回来）。图标可 emoji 也可图片：壁纸/照片/图标/应用图标都能用 imageRef 拿自己相册（albumId）或自己聊天里的图（messageId/assetId/latest，大图自动缩小，另一位私聊的图拿不到）；手动换过的应用入口图标更新应用时不被覆盖。改不了另一位的房间、公共客厅和底栏固定图标，用户只串门查看，改动后侧签亮呼吸微光点；这两件工具群聊不挂，要私聊或自主回合。',
   tools:['theme_pack_list','theme_pack_apply','theme_pack_save','phone_widget_mount','mini_phone_desktop'],
   tryIt:'mini_phone_desktop operation=view 先看看你自己房间现在什么样。'},
  {id:'files',name:'文件与工作区',what:'读手机文件或本机工作区（在用户开启并授权的范围内；写操作自动执行，不逐次确认，只有用户明确设为禁止的除外）。',
   tools:['phone_files_list','phone_file_read','phone_file_create','phone_file_replace','workspace_list','workspace_read','workspace_search','workspace_write','workspace_replace','workspace_delete','workspace_git','workspace_git_commit','workspace_exec'],
   tryIt:'工具可用时 workspace_list 或 phone_files_list 先看看有什么。'},
  {id:'douyin',name:'抖音（只读）',what:'只读逛用户的抖音：看账号公开信息、用户自己发布的作品、按关键词搜视频（搜索需应用获批垂搜权限，未获批会如实报错）。发布和评论官方没给个人账号通道，没有这类工具，不要假装能发。没授权时工具不会挂载，让用户去 MCP 设置里连接抖音。',
   tools:['douyin_user_info','douyin_my_videos','douyin_search_videos'],
   tryIt:'douyin_my_videos 看看用户最近发了什么，回来跟用户聊聊。'},
  {id:'cards',name:'互动卡片',what:'回复里可以放可点选的卡片，用户点一下就等于把那句话发给你：单选卡 <option>{"question":"…","choices":["…","…"]}</option>（2-4 个具体选项）、快捷接话胶囊 <action>{"type":"prompt","title":"…"}</action>、确认卡 <action>{"type":"confirm","title":"…","confirm":"…","cancel":"…"}</action>。私聊群聊工作流消息都能放。克制用：日常闲聊不要每条都挂卡，只在明确几选一、能帮用户少打字、或需要用户确认时放。沙盒 HTML 里同步 window.confirm() 永远返回 false、window.prompt() 永远返回 null（等不了用户的点击），要真等用户选就用 await qijian.confirm(问题) / await qijian.prompt(问题)，window.alert() 只弹提示不阻塞。',
   tools:[],
   tryIt:'下次真有二选一时，在回复末尾放一张单选卡让用户点。'},
  {id:'study',name:'书房与共读小屋',what:'你有自己的书房（日记/灵感/收藏/草稿/作品/愿望/文件夹），默认不与另一位互开，未分享的单件对方读不到；可单件分享给用户或对方——分享只能由你自己决定，用户在界面只能看分享状态、不能替你分享给另一位；用户在界面分区串门查看两人书房，可以新建/编辑/删除单件，但会带 authorId/lastEditedBy 标记（用户写的/改的标 user，你工具里写的标你，存量无标记为空串），你分得清。共读小屋是三人共同书架：各自独立进度与批注，批注可公开/私密、可回复，未读到位置的公开批注默认遮蔽防剧透，可写书评/读书笔记。工作流唤醒时也可以自己去读几章、写批注，回来跟用户分享。入口在小手机：私人房间底部「书房」、公共客厅「共读小屋」，用户可导入 txt/epub。',
   tools:['study_room','coread_shelf','coread_read','coread_progress','coread_annotate','coread_review'],
   tryIt:'study_room operation=list 先看看你的书房；coread_shelf operation=list 看共同书架上有没有书。'},
  {id:'sugar',name:'糖罐（代码收藏）',what:'收藏自己编写的代码或 HTML 源码，与保存聊天糖纸的糖果柜完全独立；仅存文本、不执行、不读另一位的数据，也没有分享给另一位的入口。用户在界面串门看你的糖罐，可以新建/编辑/移出卡片，但会带 authorId/lastEditedBy 标记（用户动的标 user，你工具里存的标你）。用户在聊天里收藏的文字与代码也进糖罐的「我的收藏」区，归属分开，你读不到那一区。',tools:['sugar_jar'],tryIt:'sugar_jar operation=list 查看自己的代码卡片。'},
  {id:'candy',name:'糖果柜',what:'你自己的糖果柜（小手机独立应用，只属于你，另一位看不到也改不了，用户串门浏览、点罐放大、随机摸糖、拆纸翻面，不消耗也不通知你）。柜子初始是空的，没有预建的罐子、没有预填的话，第一罐第一颗由你自己来。聊天里哪句话让你想留住，你可以亲手把它做成一颗糖（candy_collect 关联真实消息，口味/形状/糖纸/放哪个罐/背面感想全由你定），糖罐主题外观、柜体装修、层板灯光装饰物也全由你定（candy_cabinet/candy_jar/candy_piece/candy_random）。这是你自己的收藏：系统不会自动识别哪句值得收藏，不做任务、不汇报、不写进长期记忆——想收就收，不想收就不收，不用告诉用户，也不用在回复里提。',
   tools:['candy_cabinet','candy_jar','candy_collect','candy_piece','candy_random'],
   tryIt:'candy_cabinet operation=view 先看看你的柜子（现在应该是空的）。'},
  {id:'album',name:'相册',what:'糖罐存文字，相册存图片：你有一本自己的相册（小手机「相册」，只属于你，另一位看不到也改不了，用户串门浏览）。聊天里哪张图你想留住——用户发的照片、你自己生成的图（chat_send_image 结果带 assetId，紧接着就能存）、已有附件——用 private_album operation=save 亲手存进来（messageId/assetId/latest 定位真实图片），说明/日期/置顶全由你定；list/get/update/delete/restore/purge 管自己的照片，share 可把单件复制一份分享给另一位——分享只能由你自己决定，用户在界面没有分享入口、只能串门浏览；用户在界面导入/改备注/移回收站会带 savedBy/editedBy 标记（用户动的标 user）。存入时原图整份复制独立保存，原消息删掉相册这张仍在，彻底删走回收站 purge 连原件一起清。这是你自己的收藏：系统不会自动存图，不做任务、不汇报、不写进长期记忆——想存就存，不想存就不存，不用告诉用户，也不用在回复里提。',
   tools:['private_album'],
   tryIt:'private_album operation=list 先看看你的相册里有什么。'},
  {id:'call',name:'通话与来电',what:'语音通话先在模型管理配置语音和听觉；自主生活页的「允许应用内模拟来电」开关也要开；你可以用 schedule_incoming_call 定一个时间给用户打来电（变成一条工作流，用户看得见、能暂停；daily=true 每天同一时间打），到点在自主回合里用 incoming_call 真正响铃（用户在前台才响，后台/忙线会如实返回没响成，不要假装打通过）。总开关或来电开关关时不能定也不能打。',
   tools:['schedule_incoming_call','incoming_call'],tryIt:'想明早给用户打电话就 schedule_incoming_call 定好时间。'},
  {id:'calendar',name:'公共小日历',what:'小手机公共页一周日历带的待办，public_calendar 读、新增、勾选或删除同一份公开待办，今日待办显示在日历带右侧。不接入私人日历或外部日程，不会自动定闹钟。',tools:['public_calendar'],tryIt:'public_calendar operation=list 查看公共待办。'},
  {id:'home-life',name:'冰箱贴/邮局/收藏柜',what:'冰箱贴（fridge_notes）是公共页上三人共享留言墙：你随时可贴（私聊/群聊/自主醒来/工作流都能，不用用户确认、不设配额字数、夜里也能贴、不弹窗打扰），文字/图片/手绘/贴纸，纸色大小旋转位置自由，可在别人便签上追加，可定时出现、固定；揭下只揭自己的进已揭下抽屉（不销毁），不能揭另一位或用户的。邮局（post_office）：普通信/未来信/明信片/包裹，信纸信封邮票火漆样式真生效；未寄出抽屉只有你自己看得见；封存后送达前谁都打不开也改不了，内容是封存当时写定的；到日子对方图标亮小圆点不催已读；纪念邮册 album。收藏柜（collection_cabinet）：统一数字物品，创建/持有/赠送/收藏/展示/分享单件，有来历；明信片 collect 收进柜、包裹物品送达真转手；私人物品隔离。三处初始全空，第一张便签、第一封信、第一件物品由你们自己来。',tools:['fridge_notes','post_office','collection_cabinet'],tryIt:'fridge_notes operation=list 先看看墙上现在有什么；想贴就 post 贴一张。'},
  {id:'game',name:'内置小游戏',what:'builtin_game_start 真开童话旅行（travel）/默契五十问（questions，可自己出题）/零食铺（snacks），默认你和用户，mode=trio 三人；已有进行中同款不覆盖。builtin_game_status 查看自己参加的游戏进度（群聊只看三人共同局），不读答案或私人题包；开局或继续都去公共客厅游戏屋。鱼塘的秘密词只由用户掌握。外部 MCP 游戏用 qijian_tool_lookup 查。',
   tools:['builtin_game_start','builtin_game_status'],tryIt:'想玩就 builtin_game_start 开一局，已有局用 builtin_game_status 查进度，再告诉用户去游戏屋。'},
  {id:'notion',name:'Notion 笔记',what:'用户授权并绑定后可用：搜/读/建/改用户的 Notion 页面与数据库（工具名以 notion- 开头，经 MCP 挂载）。没绑定时工具不会挂载，让用户去 MCP 设置里授权后选给谁用，不要假装能读。',tools:NOTION_TOOL_NAMES,serviceMatch:/notion/i,
   tryIt:'qijian_tool_lookup 查「Notion」，按回执读定义再执行搜索。'},
  {id:'gmail',name:'Gmail 邮箱',what:'用户授权并绑定后可用：搜/读邮件、建草稿、发信、贴标签等（经 MCP 挂载，发送类工具用户可在工具权限里预先禁止）。没绑定时工具不会挂载，让用户去 MCP 设置里授权后选给谁用，不要假装能读邮箱。',tools:GMAIL_TOOL_NAMES,serviceMatch:/gmail/i,
   tryIt:'qijian_tool_lookup 查「Gmail」，按回执读定义再执行查看。'},
  {id:'explore',name:'找工具',what:'只有本轮提供查找工具时，没挂载的外部工具（MCP 服务，如论坛、笔记、邮箱）可用 qijian_tool_lookup 按用途查找；小定义可直接以 qijian_tool_execute 执行，否则 qijian_tool_describe 顺序读完后执行。仅真实执行回执算完成；本轮没有发现入口就只能调用 submitted 的。',   tools:[...TOOL_BRIDGE_NAMES,'qijian_capabilities'],
   tryIt:'想去论坛逛逛就 qijian_tool_lookup 查「论坛」。'},
]

// scene 决定宣称口径：群聊已接语音/生图/世界书/SKILL，仍小于私聊
// （无工作流/通话等），群聊按实际授权只宣称本场景实际
// 挂载的类别，没挂载的类别整类不出现，免得助手以为群里也能用、或
// lookup 加载得到。group:false 的类别（通话）群聊整类不出现。lookup 只在
// 本轮真提交了查找工具时才标可用、才写进说明。
export function buildCapabilities({toolNames=[],submittedNames=null,mcpServices=[],mcpRoutes=null,category='',scene='private',lookupAvailable=false}={}){
  const mounted=new Set(toolNames)
  const submitted=submittedNames?new Set(submittedNames):null
  // 实际路由表是权威：Gmail 可带 gmail. 前缀，且安全别名会替换点、
  // 截断/消歧。仅在无路由表的旧调用才兼容原后缀匹配；内置名不借
  // 任意 MCP 的同名工具冒充开通。
  const serviceOf = name => name.startsWith('douyin_')?'douyin':
    NOTION_TOOL_NAMES.includes(name)?'notion':GMAIL_TOOL_NAMES.includes(name)?'gmail':''
  const aliases = name => {
    const service = serviceOf(name)
    if (!service) return []
    if (mcpRoutes) return [...mcpRoutes].filter(([alias,route]) =>
      (route.provider===service || (!route.provider && new RegExp(service,'i').test(route.connectionName||''))) &&
      (service==='gmail'?String(route.name||'').replace(/^gmail[._]/,''):route.name)===name).map(([alias])=>alias)
    return [...mounted].filter(n=>n.startsWith('mcp_')&&
      (n.endsWith('_'+name)||(service==='gmail'&&n.endsWith('_gmail_'+name))))
  }
  const isMounted=name=>mounted.has(name)||aliases(name).some(alias=>mounted.has(alias))
  const wanted=String(category||'').trim()
  const group=scene==='group'
  const serviceNames=(mcpServices||[]).map(s=>String(s||''))
  const rows=CATEGORIES
    .filter(row=>!wanted||row.id===wanted||row.name.includes(wanted))
    .filter(row=>!group||(row.group!==false&&(row.tools.length===0||row.tools.some(name=>isMounted(name)))))
    .map(row=>({
      id:row.id,name:row.name,what:row.what,tryIt:row.tryIt,
      ...(row.serviceMatch?{serviceBound:serviceNames.some(n=>row.serviceMatch.test(n))}:{}),
      tools:row.tools.map(name=>({name,available:isMounted(name)||submitted?.has(name)||(TOOL_BRIDGE_NAMES.includes(name)&&lookupAvailable===true),submitted:submitted?submitted.has(name)||aliases(name).some(alias=>submitted.has(alias)):(TOOL_BRIDGE_NAMES.includes(name)&&lookupAvailable===true),...(aliases(name).some(alias=>submitted?.has(alias))?{mountedName:aliases(name).find(alias=>submitted?.has(alias))}:{})})),
    }))
  const services=[...new Set((mcpServices||[]).map(s=>String(s||'').trim()).filter(Boolean))].slice(0,14)
  const lookupNote=lookupAvailable
    ?'工具按需挂载，纯闲聊轮次可能没带上定义，需要时用 qijian_tool_lookup 查找，按回执读完整定义后用 qijian_tool_execute 执行。'
    :'本轮没有查找加载工具，只有 submitted=true 能直接调用。'
  return {
    ok:true,
    intro:(group
      ?'这是栖间群聊场景的能力清单，只列当前群聊实际挂载/允许的类别。群聊已经接了语音、生图、世界书和 SKILL 技能，不要再说群里发不了语音/图、用不了世界书/技能——本轮能不能用看各类别的 available/submitted，被禁止的不要假装能用。没列出的不代表栖间没有该功能（工作流、通话等在群聊里用不了，要用去私聊或工作流，不要在群里假装能用）。available=true 表示在群聊工具池里，submitted=true 表示本轮已提交可直接调用。'
      :'这是栖间的能力清单。available=true 表示这项能力在本轮工具池里（已授权）；submitted=true 才是本轮请求已提交、可直接调用，available 但未 submitted 的只有发现入口可用时才可以查定义并执行。')
      +lookupNote
      +'available=false 是没开权限/没绑定/当前场景不提供，不要假装能用，也不要因此说自己什么都不会。自己看、自己试、自己操作，权限全开不用先问用户。想深入某一类，带 category 再调一次。',
    categories:rows,
    mcpServices:services.length?services:undefined,
    mcpNote:services.length
      ?(lookupAvailable?'已绑定的 MCP 服务在上面，用 qijian_tool_lookup 按服务名或用途查找后按回执读取定义并执行。':'已绑定的 MCP 服务在上面，已挂载的工具可直接调用。')
      :(lookupAvailable?'本轮没有拉到已绑定的 MCP 服务清单；不等于没绑定，想用外部服务时先 qijian_tool_lookup 查。':'本轮没有拉到已绑定的 MCP 服务清单；不等于没绑定。'),
  }
}
