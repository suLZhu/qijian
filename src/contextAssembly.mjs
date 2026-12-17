// 缓存友好的上下文组装：稳定前缀在前，动态内容放尾部。
// 稳定前缀 = system（身份/世界书常驻）+ 摘要（低频变化）+ 历史原文。
// 动态尾部 = 时间/天气/情绪/记忆召回/梦境/相册等每轮变化的内容，
// 放在历史之后、当前用户消息之前，避免每轮打断前缀缓存。
export function assembleRequestMessages({system='',summary='',history=[],dynamicTail=[],user}={}){
  const messages=[]
  if(system)messages.push({role:'system',content:system})
  if(summary)messages.push({role:'system',content:summary})
  messages.push(...history)
  for(const content of dynamicTail)if(content)messages.push({role:'system',content})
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
