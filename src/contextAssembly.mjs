// 缓存友好的上下文组装：稳定前缀在前，动态内容放尾部。
// 稳定前缀 = system（身份/世界书常驻）+ 摘要（低频变化）+ 历史原文。
// 动态尾部 = 时间/天气/情绪/记忆召回/梦境/相册等每轮变化的内容，
// 放在历史之后、当前用户消息之前，避免每轮打断前缀缓存。
export function assembleRequestMessages({system='',summary='',history=[],dynamicTail=[],user}={}){
  const messages=[]
  if(system)messages.push({role:'system',content:system})
  if(summary)messages.push({role:'system',content:summary})
  messages.push(...history)
  // dynamicTail 条目可带 {content,priority}：priority 越高越晚被
  // 总预算守卫截断（昨天/强相关 > 弱背景），纯字符串默认 0。
  for(const entry of dynamicTail){
    const content=typeof entry==='string'?entry:entry?.content
    if(content)messages.push({role:'system',content,...(entry?.priority?{priority:entry.priority}:{})})
  }
  if(user)messages.push(user)
  return messages
}
// 工具定义按名稳定排序：同一集合每轮顺序一致，前缀不因挂载顺序抖动。
export function sortToolsStable(tools=[]){
  return [...tools].sort((a,b)=>String(a?.function?.name||'').localeCompare(String(b?.function?.name||'')))
}
// 工具原始结果只留摘要证据：超长截断并注明原始长度，细节可再查。
export function summarizeToolResult(text,limit=20000){
  const value=typeof text==='string'?text:JSON.stringify(text)
  if(value.length<=limit)return value
  return value.slice(0,limit)+'\n…[工具结果已截断，原始 '+value.length+' 字，细节可再次调用工具查看]'
}
// 两轮请求的共同前缀占比（字符级），用于夹具实测缓存命中上限估算。
export function commonPrefixRatio(a,b){
  const sa=typeof a==='string'?a:JSON.stringify(a),sb=typeof b==='string'?b:JSON.stringify(b)
  let i=0;const n=Math.min(sa.length,sb.length)
  while(i<n&&sa[i]===sb[i])i++
  return {common:i,total:sb.length,ratio:sb.length?i/sb.length:0}
}

// 世界书分区：常驻（always）条目是固定内容，进稳定前缀；关键词触发条目
// 随本轮文本变化，只能进动态尾部/原位置。排序确定性：优先级降序，
// 同优先级按 id/标题，保证同一集合每轮字节一致。
export function partitionWorldEntries(matched=[]){
  const sorted=[...(Array.isArray(matched)?matched:[])].sort((a,b)=>
    (b?.priority||0)-(a?.priority||0)||String(a?.id||a?.title||'').localeCompare(String(b?.id||b?.title||'')))
  return {stable:sorted.filter(e=>e?.always),triggered:sorted.filter(e=>!e?.always)}
}
// 触发条目单点归位：每条只进一个注入位置。system 型深度条目只走
// 深度插入，不再同时进动态尾部（旧逻辑两处都放、同一条出现两次）；
// user 型深度条目同理只走深度插入（调用方尾部已排除 depth）。
export function triggeredWorldBySlot(triggered=[]){
  // 存量条目可能缺 target/position（旧版导入）：按 system/tail 归位，
  // 否则关键词命中了也进不了任何注入槽、预览却说会命中。
  const list=(Array.isArray(triggered)?triggered:[]).map(e=>({
    ...e,
    target:['system','user','assistant'].includes(e?.target)?e.target:'system',
    position:['top','tail','depth'].includes(e?.position)?e.position:'tail',
  }))
  return {
    systemTail:list.filter(e=>e.target==='system'&&e.position!=='depth'),
    depth:['system','user'].flatMap(role=>list.filter(e=>e.target===role&&e.position==='depth').slice(0,4)),
  }
}
// 按深度插入：depth = 距请求末尾（含当前 user 消息）的消息数，
// 插入点不越过首条 system（稳定前缀不被深度条目打断）。
export function insertDepthWorldMessages(messages,entries,formatEntry,{hasSystem=false}={}){
  const inserted=[]
  for(const e of Array.isArray(entries)?entries:[]){
    const at=Math.max(hasSystem?1:0,messages.length-1-Math.max(0,Number(e?.depth)||0))
    const content=formatEntry(e)
    inserted.push(content)
    messages.splice(at,0,{role:e.target,content})
  }
  return inserted
}
// 召回去重：按原消息 ID 排除已在别处注入的命中（无 ID 的命中保留，
// 不按文本猜重复——同文不同消息是两条真实历史）。
export function excludeRecallHitsById(hits,ids){
  const seen=ids instanceof Set?ids:new Set(ids||[])
  return (Array.isArray(hits)?hits:[]).filter(h=>!h?.id||!seen.has(h.id))
}
// token 估算与界面一致：UTF-8 字节/4（中文约 0.75 token/字）。
const encoder=new TextEncoder()
export function estimateTokens(text){return Math.ceil(encoder.encode(typeof text==='string'?text:JSON.stringify(text??'')).length/4)}
// 两轮请求量测：输入 token、共同前缀（缓存命中上限）、命中率、估算费用。
// prices 为元/百万 token {input,cached}；命中按共同前缀估，真实供应商
// 按块缓存（OpenAI 最小 1024 token 起），夹具数字是上限估算不是账单。
export function measureCacheRounds(rounds,{input=10,cached=1}={}){
  const serialized=(Array.isArray(rounds)?rounds:[]).map(r=>typeof r==='string'?r:JSON.stringify(r))
  return serialized.map((text,i)=>{
    const inputTokens=estimateTokens(text)
    const common=i?commonPrefixRatio(serialized[i-1],text).common:0
    const cachedTokens=i?estimateTokens(text.slice(0,common)):0
    const cost=((inputTokens-cachedTokens)*input+cachedTokens*cached)/1e6
    return {round:i+1,inputTokens,cachedTokens,hitRate:inputTokens?cachedTokens/inputTokens:0,cost}
  })
}
