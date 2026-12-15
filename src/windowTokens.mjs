// 本窗 token 量：本地估算整个窗口累计内容（正文+附件文本），不是模型上报用量。
// 每轮实际发送仍是最近消息+记忆注入；这个数字只用来提醒换窗归档，避免单窗无限长。
export const WINDOW_TOKEN_THRESHOLD_KEY='ai-home.windowTokenThreshold.v1'
export const WINDOW_TOKEN_DISMISSED_KEY='ai-home.windowTokenDismissed.v1'
export const WINDOW_TOKEN_THRESHOLDS=[30000,60000,100000,200000,0]
export const DEFAULT_WINDOW_TOKEN_THRESHOLD=60000
// 稍后提醒后，再涨这么多才重新提醒
export const WINDOW_TOKEN_REMIND_STEP=10000

const messageCache=new WeakMap()
function estimateText(text){
  if(typeof text!=='string'||!text)return 0
  let ascii=0,wide=0
  for(let i=0;i<text.length;i++) (text.charCodeAt(i)<128?ascii++:wide++)
  // 英文约 4 字符/token，中文约 1 字 0.75 token（与既有 bytes/4 估算同口径）
  return Math.ceil(ascii/4+wide*0.75)
}
function estimateMessage(message){
  if(!message||typeof message!=='object')return 0
  const cached=messageCache.get(message)
  if(cached!==undefined)return cached
  let total=estimateText(message.content)+estimateText(message.contextNote)
  for(const attachment of message.attachments||[]){
    total+=estimateText(attachment?.textContent)+estimateText(attachment?.voiceTranscript)
    if(typeof attachment?.type==='string'&&attachment.type.startsWith('image/'))total+=800
  }
  messageCache.set(message,total)
  return total
}
export function estimateWindowTokens(messages){
  let total=0
  for(const message of messages||[])total+=estimateMessage(message)
  return total
}
export function formatWindowTokens(value){
  const n=Math.max(0,Math.round(Number(value)||0))
  if(n<1000)return String(n)
  const k=n/1000
  return (k>=100?String(Math.round(k)):k.toFixed(1).replace(/\.0$/,''))+'k'
}
export function normalizeWindowTokenThreshold(value){
  if(value==null||(typeof value==='string'&&!value.trim()))return DEFAULT_WINDOW_TOKEN_THRESHOLD
  const n=Number(value)
  return WINDOW_TOKEN_THRESHOLDS.includes(n)?n:DEFAULT_WINDOW_TOKEN_THRESHOLD
}
export function readWindowTokenThreshold(storage){
  try{return normalizeWindowTokenThreshold(storage?.getItem(WINDOW_TOKEN_THRESHOLD_KEY))}catch{return DEFAULT_WINDOW_TOKEN_THRESHOLD}
}
export function windowTokenState(tokens,threshold,dismissedAt=0){
  const total=Math.max(0,Math.round(Number(tokens)||0))
  const limit=normalizeWindowTokenThreshold(threshold)
  if(!limit)return {tokens:total,threshold:0,ratio:0,over:false,remind:false}
  const over=total>=limit
  const remind=over&&total>=(Number(dismissedAt)||0)+ (dismissedAt?WINDOW_TOKEN_REMIND_STEP:0)
  return {tokens:total,threshold:limit,ratio:Math.min(1,total/limit),over,remind}
}
