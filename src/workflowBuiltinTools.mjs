// 工作流第二步的内置只读工具：记忆三工具 + 联网搜索 + 天气。
// 此前工作流只能调 MCP，没绑 MCP 时「查天气/翻旧话」类任务直接失败。
// 内置工具只读免确认；结果带 summary 进工具回执，第三步回话才有事实可说。
import {parseNaturalTimeRange} from './historyIndex.mjs'

const def=(name,description,properties,required=[])=>({type:'function',function:{name,description,parameters:{type:'object',properties,required,additionalProperties:false}}})
export const workflowBuiltinToolDefs=[
  def('search_history','搜索同一助手全部可访问聊天历史（跨窗口），带证据锚点。没命中不等于没发生，可换关键词重试，禁止编造。',{query:{type:'string',description:'关键词或短句'},limit:{type:'number'},role:{type:'string',enum:['user','assistant']}},['query']),
  def('read_context','查看 search_history 命中消息前后若干轮对话；长消息用 contentOffset 定位、nextOffset 续读。',{sessionId:{type:'string'},messageId:{type:'string'},radius:{type:'number'},offset:{type:'number'}},['sessionId','messageId']),
  def('search_by_time','按时间范围查询历史，可带关键词；时间可用自然表达如昨天上午、上周。',{when:{type:'string'},until:{type:'string'},query:{type:'string'},limit:{type:'number'}},['when']),
  def('web_search','联网搜索网页，返回标题、链接和摘要。查最新信息、新闻、资料时用。',{query:{type:'string',description:'搜索词'}},['query']),
  def('web_read','自主读一个公开网页：给 URL 提取标题、正文、主链接转 Markdown；GitHub 公开仓库可读信息/README/目录/分支，按 path 读源码；长文用 offset 续读。搜索结果链接可直接喂进来跟进，不弹浏览器。',{url:{type:'string',description:'公开网页或 GitHub 仓库 URL'},offset:{type:'number'},limit:{type:'number'},path:{type:'string',description:'GitHub 仓库内路径（可选）'},ref:{type:'string',description:'GitHub 分支（可选）'}},['url']),
  def('get_weather','查某城市当前天气实况。不填城市则用用户选定的地点。',{city:{type:'string',description:'城市名，可选'}}),
]
export const isWorkflowBuiltinTool=name=>workflowBuiltinToolDefs.some(t=>t.function.name===name)

const clip=(s,n)=>String(s||'').replace(/\s+/g,' ').trim().slice(0,n)

// index: historyIndex 实例（调用方已 sync 并做隐私过滤）
// webSearch(query,signal)->{results:[{title,url,snippet}]}
// weather(city,signal)->string 实况
export function createWorkflowBuiltinExecutor({index,webSearch,webRead,weather,defaultCity='',now=Date.now,timeZone}){
  return async function executeBuiltin(name,args={},signal){
    signal?.throwIfAborted()
    if(name==='search_history'){
      const query=clip(args.query,200)
      if(!query)throw Error('搜索历史需要关键词')
      const hits=index.search(query,{limit:Number(args.limit)||6,role:args.role})
      return {ok:true,query,hits,summary:hits.length
        ?'翻了旧聊天「'+query+'」，命中 '+hits.length+' 条：'+hits.slice(0,3).map(h=>'['+(h.role==='user'?'用户':'助手')+(h.at?' '+String(h.at).slice(0,10):'')+'] '+clip(h.content,120)).join('；')
        :'翻了旧聊天「'+query+'」，没有命中（没命中不等于没发生）。'}
    }
    if(name==='read_context'){
      const rows=index.readContext(String(args.sessionId||''),String(args.messageId||''),args.radius==null?(args.offset==null?2:0):Number(args.radius),{offset:args.offset==null?undefined:Number(args.offset)})
      return {ok:true,rows,summary:rows.length?'看了命中消息前后 '+rows.length+' 条原文。':'没找到该锚点，可能已删除或受保护。'}
    }
    if(name==='search_by_time'){
      const range=parseNaturalTimeRange(String(args.when||''),now(),timeZone)||{from:Date.parse(String(args.when||'')),to:args.until?Date.parse(String(args.until)):now()}
      const hits=index.searchByTime({from:range.from,to:range.to,query:String(args.query||''),limit:Number(args.limit)||8})
      return {ok:true,range,hits,summary:hits.length
        ?'按时间翻了旧聊天，命中 '+hits.length+' 条：'+hits.slice(0,3).map(h=>'['+(h.role==='user'?'用户':'助手')+'] '+clip(h.content,120)).join('；')
        :'按时间翻了旧聊天，该范围没有命中（不等于没发生）。'}
    }
    if(name==='web_search'){
      const query=clip(args.query,200)
      if(!query)throw Error('搜索需要关键词')
      const data=await webSearch(query,signal)
      const results=Array.isArray(data?.results)?data.results.slice(0,8):[]
      return {ok:true,query,results,summary:results.length
        ?'联网搜了「'+query+'」：'+results.slice(0,3).map(r=>clip(r.title,60)+(r.snippet?'——'+clip(r.snippet,100):'')).join('；')
        :'联网搜了「'+query+'」，没有返回结果。'}
    }
    if(name==='web_read'){
      const url=clip(args.url,500)
      if(!url)throw Error('读网页需要 URL')
      if(typeof webRead!=='function')throw Error('网页阅读通道未接通')
      const data=await webRead(url,{offset:Number(args.offset)||0,limit:Number(args.limit)||6000,path:clip(args.path,300),ref:clip(args.ref,100),signal})
      return {...data,summary:'读了外部网页《'+clip(data.title,60)+'》'+(data.hasMore?'（还有 '+data.remaining+' 字未读）':'')}
    }
    if(name==='get_weather'){
      const city=clip(args.city,60)||defaultCity
      if(!city)throw Error('没有指定城市，用户也没有选定地点')
      const text=await weather(city,signal)
      return {ok:true,city,weather:text,summary:clip(text,300)}
    }
    throw Error('未知内置工具')
  }
}
