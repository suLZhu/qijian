import {CircleReplyError,circleReplyHttpHint} from './circleReply.mjs'
import {readHttpErrorDetail} from './chatHttpError.mjs'
import {readChatStream} from './chatStream.mjs'
import {createToolExecutionBudget} from './toolExecutionBudget.mjs'
import {TOOL_LOOKUP} from './chatToolMountPlan.mjs'
import {normalizeToolArguments,requiredArgumentProblem,classifyToolFailure,toolFailurePolicy,toolCallSignature} from './toolSchema.mjs'
import {fitWebReadPayloadText} from './webRead.mjs'

// 群聊与后台工作流共用的工具轮：每轮都走私聊同一真流式解析
// （readChatStream，SSE 增量 content/reasoning/tool_calls），
// onDelta 把累计正文+本轮思考推给气泡节流上屏。回复不再有
// max_tokens/字数截断口径，防失控靠流式 idle 超时、单轮字符
// 上限与工具预算。返回 {text,reasoning,incomplete,finishReason}。
export async function runCircleToolTurn({messages,tools,request,execute,signal,roundLimit=3,maxCalls=4,plan,formatToolResult,continueAfterText,authorizeLookup,canFinishWithoutText,onDelta}){
  const budget=createToolExecutionBudget({roundLimit:Math.min(20,Math.max(1,Math.floor(Number(roundLimit)||1))),maxCalls:Math.min(12,Math.max(1,Math.floor(Number(maxCalls)||4)))})
  const rows=[...messages]
  const executed=new Set()
  const stopped=new Set()
  const failureCounts=new Map()
  let text=''
  let reasoning=''
  let finishReason=''
  const finish=()=>{
    if(!text.trim()&&!canFinishWithoutText?.())throw new CircleReplyError('模型没有返回可显示的文字，请查看诊断与维护')
    return {text,reasoning,incomplete:finishReason==='length',finishReason}
  }
  for(let round=0;round<budget.roundLimit;round++){
    signal?.throwIfAborted()
    const roundTools=(plan?.schemas(round+2<budget.roundLimit)??tools).filter(tool=>!stopped.has(tool.function.name))
    const allowed=!budget.isLastRound(round)&&budget.executedCalls<budget.maxCalls&&roundTools.length>0
    const exposed=new Set(roundTools.map(row=>row.function.name))
    const response=await request({messages:rows,...(allowed?{tools:roundTools,tool_choice:'auto'}:{})})
    if(!response.ok)throw new CircleReplyError(circleReplyHttpHint(response.status,await readHttpErrorDetail(response)))
    const before=text
    const result=await readChatStream(response,{
      onDelta:onDelta?delta=>onDelta({text:before+delta.content,reasoning:delta.reasoning}):undefined,
    })
    text=before+result.content
    reasoning=result.reasoning
    finishReason=result.finishReason
    const calls=result.toolCalls
    if(!allowed||!calls.length){
      if(allowed&&continueAfterText?.()){
        rows.push({role:'user',content:'上一轮工具只返回了待确认结果，尚未执行成功。请先按服务要求和用户原任务检查是否应继续；合适就用刚收到的确认码完成第二步，不合适就停止。不要开启新的外部操作。'})
        continue
      }
      return finish()
    }
    const seen=new Set()
    const supported=calls.slice(0,8).filter(row=>{
      if(typeof row?.id!=='string'||!/^[\w-]{1,150}$/.test(row.id)||seen.has(row.id)||
        typeof row.function?.name!=='string'||!/^[\w-]{1,64}$/.test(row.function.name))return false
      seen.add(row.id);return true
    }).map(row=>({id:row.id,type:'function',function:{name:row.function.name,arguments:typeof row.function.arguments==='string'&&row.function.arguments.length<=8000?row.function.arguments:''}}))
    if(!supported.length)return finish()
    rows.push({role:'assistant',content:result.content||null,tool_calls:supported})
    for(const call of supported){
      signal?.throwIfAborted()
      const {name,arguments:raw}=call.function
      let content
      try{
        if(!exposed.has(name))throw Error('群聊工具不可用')
        const parsed=JSON.parse(raw)
        if(!parsed||typeof parsed!=='object'||Array.isArray(parsed))throw Error('参数无效')
        const schema=roundTools.find(tool=>tool.function.name===name)?.function.parameters
        const {args}=normalizeToolArguments(parsed,schema)
        const problem=requiredArgumentProblem(args,schema,name)
        if(problem)throw Error(problem)
        const key=toolCallSignature(name,args)+(name==='coread_read'&&args.chapterIndex===undefined&&args.offset===undefined?':cursor:'+call.id:'')
        if(executed.has(key))throw Error('本轮已用相同参数调用过该工具，未重复执行')
        if(!budget.tryStartTool())throw Error('本轮工具达到上限')
        executed.add(key)
        if(name===TOOL_LOOKUP&&plan)await authorizeLookup?.()
        const result=name===TOOL_LOOKUP&&plan?plan.lookup(args.query):await execute(name,args,[...exposed])
        if(result?.isError===true||result?.ok===false)throw Error(String(result.error||result.content?.[0]?.text||'工具返回失败'))
        content=formatToolResult?formatToolResult(result):JSON.stringify(result??null)
      }catch(error){
        signal?.throwIfAborted()
        const message=error instanceof Error?error.message:String(error)
        const kind=classifyToolFailure(message,0,name)
        const counts=failureCounts.get(name)||{validation:0,transient:0}
        if(kind==='validation')counts.validation++
        if(['network','server_transient','timeout_unknown','site_blocked'].includes(kind))counts.transient++
        failureCounts.set(name,counts)
        const policy=toolFailurePolicy({kind,toolName:name,validationFailures:counts.validation,transientFailures:counts.transient})
        if(policy.stopTool)stopped.add(name)
        content=JSON.stringify({ok:false,error:message,code:kind,retry:policy.retry,
          note:policy.note+' 可继续用已有信息回答，不要绕过限制。'})
      }
      // web_read 结构化截断：续读元信息保住、nextOffset 按实际
      // 交付正文回算，群聊 4100 cap 不吞续读点（P1）。
      rows.push({role:'tool',tool_call_id:call.id,content:content.length>4100
        ? (fitWebReadPayloadText(content,4100) ?? content.slice(0,4100)) : content})
    }
  }
  throw new CircleReplyError('群聊工具请求未完成，请缩小问题后重试')
}
