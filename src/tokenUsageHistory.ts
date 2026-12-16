import type { TurnTokens } from './chatTurnTokens'

export const RECENT_TOKEN_LIMIT=5
type ReportedTokens={promptTokens?:number;completionTokens?:number;cachedTokens?:number;cacheReadTokens?:number;model?:string;rounds?:unknown[]}
export type TokenMessage={
  id?:string;role:string;at?:string;taskRunId?:string
  usage?:ReportedTokens&{at?:string};turnTokens?:TurnTokens;reportedTurnTokens?:ReportedTokens
}
type Source={assistantId:string;conversationId:string;messages:readonly TokenMessage[]}
export type TokenUsageRecord={
  key:string;assistantId:string;at:string;time:number;total?:number;parts?:TurnTokens;model?:string;promptTokens?:number;completionTokens?:number;cachedTokens?:number;calls:number
}
const valid=(n:unknown):n is number=>typeof n==='number'&&Number.isFinite(n)&&n>=0
export function collectTokenUsage(sources:readonly Source[]):TokenUsageRecord[]{
  const entries=new Map<string,TokenUsageRecord>()
  for(const {assistantId,conversationId,messages} of sources){
    messages.forEach((message,index)=>{
      const {usage,turnTokens,reportedTurnTokens}=message
      if(message.role!=='assistant'||message.taskRunId||(!usage&&!turnTokens))return
      const key=JSON.stringify([assistantId,conversationId,message.id||index])
      const date=[usage?.at,message.at].find(value=>value&&Number.isFinite(Date.parse(value)))||''
      // The legacy per-round ledger can contain a partial sum. Modern turns use only
      // the explicitly complete reported numbers, never a sum of text estimates.
      const reported=turnTokens?reportedTurnTokens:usage
      const total=valid(reported?.promptTokens)&&valid(reported?.completionTokens)
        ? reported.promptTokens+reported.completionTokens:undefined
      if(total===undefined&&!turnTokens&&!valid(usage?.promptTokens)&&!valid(usage?.completionTokens))return
      const promptTokens=valid(reported?.promptTokens)?reported.promptTokens:undefined
      const completionTokens=valid(reported?.completionTokens)?reported.completionTokens:undefined
      const cachedRaw=Math.max(valid(usage?.cachedTokens)?usage.cachedTokens:0,valid(usage?.cacheReadTokens)?usage.cacheReadTokens:0)
      entries.set(key,{key,assistantId,at:date,time:date?Date.parse(date):-Infinity,total,parts:turnTokens,
        model:typeof usage?.model==='string'&&usage.model.trim()?usage.model.trim():undefined,
        promptTokens,completionTokens,
        cachedTokens:promptTokens===undefined?undefined:Math.min(promptTokens,cachedRaw),
        calls:Array.isArray(usage?.rounds)&&usage.rounds.length?usage.rounds.length:1})
    })
  }
  return [...entries.values()].reverse().sort((a,b)=>a.time===b.time?0:b.time-a.time)
}

export function tokenUsageParts(parts:TurnTokens|undefined):readonly {label:string;value?:number}[]{
  const num=(n:unknown)=>valid(n)?n:undefined
  return [
    {label:'创建组件',value:num(parts?.component)},
    {label:'世界书',value:num(parts?.world)},
    {label:'提示词',value:num(parts?.system)},
    {label:'操作工具',value:valid(parts?.tools)?parts.tools+(num(parts.toolTraffic)??0):undefined},
  ]
}
