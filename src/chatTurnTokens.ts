export const tokenLabels={system:'系统／人设提示词',world:'世界书注入',memory:'记忆上下文',injection:'信息注入',history:'历史对话记录',tools:'工具定义',user:'本轮用户输入'}
export type TurnTokens=Record<keyof typeof tokenLabels,number>&{component?:number;toolTraffic?:number}
const encoder=new TextEncoder()
export const estimateTokenText=(text:string)=>Math.ceil(encoder.encode(text).length/4)

type ToolCall={id:string;function:{name:string}}
type ToolMessage={role?:string;tool_call_id?:string;tool_calls?:readonly ToolCall[];content?:unknown}
export function estimateToolFollowup(messages:readonly ToolMessage[],knownComponents=new Set<string>()){
  const components=knownComponents
  let component=0,toolTraffic=0
  for(const message of messages){
    if(message.role==='assistant'){
      // 工具轮之间助手自己的正文也会随下一轮请求重发，计入操作往返。
      if(typeof message.content==='string'&&message.content)toolTraffic+=estimateTokenText(message.content)
      if(Array.isArray(message.tool_calls))for(const call of message.tool_calls){
        const cost=estimateTokenText(JSON.stringify(call))
        if(call.function.name==='phone_widget_mount'){components.add(call.id);component+=cost}
        else toolTraffic+=cost
      }
    }else if(message.role==='tool'&&typeof message.content==='string'){
      const cost=estimateTokenText(message.content)
      if(components.has(message.tool_call_id||''))component+=cost
      else toolTraffic+=cost
    }
  }
  return {component,toolTraffic}
}
// 多轮工具请求每轮都会把基础上下文整份重发，接口 prompt_tokens 也是
// 各轮之和；估算分项同样按轮累加，才能与实际输入大体对齐（单轮即一份）。
export function zeroTurnTokens():TurnTokens{
  return {system:0,world:0,memory:0,injection:0,history:0,tools:0,user:0,component:0,toolTraffic:0}
}
export function addTurnTokens(target:TurnTokens,base:TurnTokens){
  for(const key of Object.keys(tokenLabels) as (keyof typeof tokenLabels)[])target[key]+=base[key]||0
  return target
}
export function estimateTurnTokens(parts:Record<keyof typeof tokenLabels,unknown>):TurnTokens{
  const length=(value:unknown):number=>typeof value==='string'?encoder.encode(value).length:Array.isArray(value)?value.reduce((n,p)=>n+length(typeof p==='string'?p:p?.type==='text'?p.text:p?.content),0):0
  return Object.fromEntries(Object.entries(parts).map(([key,value])=>[key,Math.ceil(length(key==='tools'&&Array.isArray(value)?value.length?JSON.stringify(value):'':value)/4)])) as TurnTokens
}
