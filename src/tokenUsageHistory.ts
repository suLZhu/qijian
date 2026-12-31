import type { TurnTokens } from './chatTurnTokens'

export const RECENT_TOKEN_LIMIT=5
type ReportedTokens={promptTokens?:number;completionTokens?:number;cachedTokens?:number;cacheReadTokens?:number;reasoningTokens?:number;model?:string;vendorId?:string;vendor?:string;site?:string;subscription?:boolean;rounds?:unknown[]}
export type TokenMessage={
  id?:string;role:string;at?:string;taskRunId?:string;content?:string
  usage?:ReportedTokens&{at?:string;elapsedMs?:number;reasoningMs?:number};turnTokens?:TurnTokens;reportedTurnTokens?:ReportedTokens
}
type Source={assistantId:string;conversationId:string;messages:readonly TokenMessage[]}
export type TokenUsageRecord={
  key:string;assistantId:string;at:string;time:number;total?:number;parts?:TurnTokens;model?:string
  channelKey?:string;subscription?:boolean
  promptTokens?:number;completionTokens?:number
  // cachedTokens/reasoningTokens 为 undefined 表示接口未返回（界面显示 --），
  // 与真实返回 0 区分；费用计算时未返回按 0 算并在界面标注。
  cachedTokens?:number;reasoningTokens?:number;calls:number
  estimatedPromptTokens?:number;estimatedCompletionTokens?:number
}
const valid=(n:unknown):n is number=>typeof n==='number'&&Number.isFinite(n)&&n>=0
// 225：估算不再 TextEncoder.encode 全文（大库每条都编码），按字符数估：
// 中文约 0.75 token/字、英文约 0.25，混合取 0.6，本就是标注的估算值。
const estimateTokens=(text:string)=>Math.ceil(text.length*0.6)
// 消息对象不变则记录不变：WeakMap 缓存，render 反复 collect 只剩遍历。
const recordCache=new WeakMap<object,TokenUsageRecord|null>()
export function estimatedPartsTotal(parts:TurnTokens|undefined):number|undefined{
  if(!parts)return undefined
  const rows=tokenUsageParts(parts)
  if(rows.some(row=>row.value===undefined))return undefined
  return rows.reduce((sum,row)=>sum+(row.value||0),0)
}
export function collectTokenUsage(sources:readonly Source[]):TokenUsageRecord[]{
  const entries=new Map<string,TokenUsageRecord>()
  for(const {assistantId,conversationId,messages} of sources){
    messages.forEach((message,index)=>{
      const cacheKey=message as object
      const cached=recordCache.get(cacheKey)
      if(cached!==undefined){if(cached)entries.set(cached.key,cached);return}
      const {usage,turnTokens,reportedTurnTokens}=message
      if(message.role!=='assistant'||message.taskRunId||(!usage&&!turnTokens)){recordCache.set(cacheKey,null);return}
      const key=JSON.stringify([assistantId,conversationId,message.id||index])
      const date=[usage?.at,message.at].find(value=>value&&Number.isFinite(Date.parse(value)))||''
      // The legacy per-round ledger can contain a partial sum. Modern turns use only
      // the explicitly complete reported numbers, never a sum of text estimates.
      const reported=turnTokens?reportedTurnTokens:usage
      const total=valid(reported?.promptTokens)&&valid(reported?.completionTokens)
        ? reported.promptTokens+reported.completionTokens:undefined
      if(total===undefined&&!turnTokens&&!valid(usage?.promptTokens)&&!valid(usage?.completionTokens)){recordCache.set(cacheKey,null);return}
      const promptTokens=valid(reported?.promptTokens)?reported.promptTokens:undefined
      const completionTokens=valid(reported?.completionTokens)?reported.completionTokens:undefined
      // 缓存/思考：优先 reportedTurnTokens（新记录未返回即 undefined）；
      // 旧记录 reported 里没有这两项时，回退 usage 里的正数（旧 usage 的 0
      // 分不清是真 0 还是未返回，按未返回处理，不冒充）。
      const pickReported=(primary:unknown,legacy:unknown)=>{
        if(valid(primary))return primary
        if(turnTokens)return valid(legacy)&&legacy>0?legacy:undefined
        return valid(legacy)?legacy:undefined
      }
      const cachedPrimary=Math.max(valid(reported?.cachedTokens)?reported.cachedTokens:-1,
        valid(reported?.cacheReadTokens)?reported.cacheReadTokens:-1)
      const cachedLegacy=Math.max(valid(usage?.cachedTokens)?usage.cachedTokens:-1,
        valid(usage?.cacheReadTokens)?usage.cacheReadTokens:-1)
      const cachedPicked=pickReported(cachedPrimary>=0?cachedPrimary:undefined,cachedLegacy>=0?cachedLegacy:undefined)
      const reasoningTokens=pickReported(reported?.reasoningTokens,usage?.reasoningTokens)
      const firstRound=(Array.isArray(usage?.rounds)?usage.rounds.find(r=>r&&typeof r==='object'):undefined) as ReportedTokens|undefined
      const record:TokenUsageRecord={key,assistantId,at:date,time:date?Date.parse(date):-Infinity,total,parts:turnTokens,
        model:typeof usage?.model==='string'&&usage.model.trim()?usage.model.trim():undefined,
        channelKey:typeof (firstRound?.vendorId||usage?.vendorId)==='string'?(firstRound?.vendorId||usage?.vendorId):undefined,
        subscription:firstRound?.subscription===true||usage?.subscription===true,
        promptTokens,completionTokens,
        cachedTokens:promptTokens===undefined||cachedPicked===undefined?undefined:Math.min(promptTokens,cachedPicked),
        reasoningTokens,
        estimatedPromptTokens:estimatedPartsTotal(turnTokens),
        estimatedCompletionTokens:typeof message.content==='string'&&message.content
          ?estimateTokens(message.content):undefined,
        calls:Array.isArray(usage?.rounds)&&usage.rounds.length?usage.rounds.length:1}
      recordCache.set(cacheKey,record)
      entries.set(key,record)
    })
  }
  return [...entries.values()].reverse().sort((a,b)=>a.time===b.time?0:b.time-a.time)
}

export function tokenUsageParts(parts:TurnTokens|undefined):readonly {label:string;value?:number}[]{
  const num=(n:unknown)=>valid(n)?n:undefined
  const memoryEnv=num(parts?.memory)===undefined&&num(parts?.injection)===undefined
    ?undefined:(num(parts?.memory)??0)+(num(parts?.injection)??0)
  return [
    {label:'创建组件',value:num(parts?.component)},
    {label:'世界书',value:num(parts?.world)},
    {label:'提示词',value:num(parts?.system)},
    {label:'操作工具',value:valid(parts?.tools)?parts.tools+(num(parts.toolTraffic)??0):undefined},
    {label:'历史对话（估算）',value:num(parts?.history)},
    {label:'记忆与环境（估算）',value:memoryEnv},
    {label:'本轮输入（估算）',value:num(parts?.user)},
  ]
}

// 最近 N 条只扫每会话尾部（修42）：消息按时间追加，从尾往前凑够
// 每源 N 条就停，不再全库扫描两遍。
export function collectRecentTokenUsage(sources:readonly Source[],limit=RECENT_TOKEN_LIMIT):TokenUsageRecord[]{
  const tails=sources.map(source=>{
    const messages=source.messages
    let taken=0
    let start=messages.length
    while(start>0&&taken<limit*4){
      start--
      const m=messages[start]
      if(m?.role==='assistant'&&!m.taskRunId&&(m.usage||m.turnTokens))taken++
    }
    return {...source,messages:messages.slice(start)}
  })
  return collectTokenUsage(tails).slice(0,limit)
}
