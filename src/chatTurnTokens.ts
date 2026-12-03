export const tokenLabels={system:'系统／人设提示词',world:'世界书注入',memory:'记忆上下文',injection:'信息注入',history:'历史对话记录',tools:'工具定义',user:'本轮用户输入'}
export type TurnTokens=Record<keyof typeof tokenLabels,number>
export function estimateTurnTokens(parts:Record<keyof TurnTokens,unknown>):TurnTokens{
  const encoder=new TextEncoder()
  const length=(value:unknown):number=>typeof value==='string'?encoder.encode(value).length:Array.isArray(value)?value.reduce((n,p)=>n+length(typeof p==='string'?p:p?.type==='text'?p.text:p?.content),0):0
  return Object.fromEntries(Object.entries(parts).map(([key,value])=>[key,Math.ceil(length(key==='tools'&&Array.isArray(value)?value.length?JSON.stringify(value):'':value)/4)])) as TurnTokens
}
