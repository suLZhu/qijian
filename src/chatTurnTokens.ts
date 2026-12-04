export const tokenLabels={system:'系统／人设提示词',world:'世界书注入',memory:'记忆上下文',injection:'信息注入',history:'历史对话记录',tools:'工具定义',user:'本轮用户输入'}
export type TurnTokens=Record<keyof typeof tokenLabels,number>&{component?:number;toolTraffic?:number}
const encoder=new TextEncoder()
export const estimateTokenText=(text:string)=>Math.ceil(encoder.encode(text).length/4)

type ToolCall={id:string;function:{name:string}}
type ToolMessage={role?:string;tool_call_id?:string;tool_calls?:readonly ToolCall[];content?:unknown}
export function estimateToolFollowup(messages:readonly ToolMessage[]){
  const components=new Set<string>()
  let component=0,toolTraffic=0
  for(const message of messages){
    if(message.role==='assistant'&&Array.isArray(message.tool_calls)){
      for(const call of message.tool_calls){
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
export function estimateTurnTokens(parts:Record<keyof typeof tokenLabels,unknown>):TurnTokens{
  const length=(value:unknown):number=>typeof value==='string'?encoder.encode(value).length:Array.isArray(value)?value.reduce((n,p)=>n+length(typeof p==='string'?p:p?.type==='text'?p.text:p?.content),0):0
  return Object.fromEntries(Object.entries(parts).map(([key,value])=>[key,Math.ceil(length(key==='tools'&&Array.isArray(value)?value.length?JSON.stringify(value):'':value)/4)])) as TurnTokens
}
