import {CircleReplyError,circleReplyHttpHint,circleReplyText} from './circleReply.mjs'
import {readHttpErrorDetail} from './chatHttpError.mjs'
import {createToolExecutionBudget} from './toolExecutionBudget.mjs'
import {TOOL_LOOKUP} from './chatToolMountPlan.mjs'

export async function runCircleToolTurn({messages,tools,request,execute,signal,roundLimit=3,maxCalls=4,plan,formatToolResult,continueAfterText}){
  const budget=createToolExecutionBudget({roundLimit:Math.min(20,Math.max(1,Math.floor(Number(roundLimit)||1))),maxCalls:Math.min(12,Math.max(1,Math.floor(Number(maxCalls)||4)))})
  const rows=[...messages]
  const executed=new Set()
  for(let round=0;round<budget.roundLimit;round++){
    signal?.throwIfAborted()
    const roundTools=plan?.schemas(round+2<budget.roundLimit)??tools
    const allowed=!budget.isLastRound(round)&&budget.executedCalls<budget.maxCalls&&roundTools.length>0
    const exposed=new Set(roundTools.map(row=>row.function.name))
    const response=await request({messages:rows,...(allowed?{tools:roundTools,tool_choice:'auto'}:{})})
    if(!response.ok)throw new CircleReplyError(circleReplyHttpHint(response.status,await readHttpErrorDetail(response)))
    const data=await response.json().catch(()=>null)
    const message=data?.choices?.[0]?.message
    const calls=Array.isArray(message?.tool_calls)?message.tool_calls:[]
    if(!allowed||!calls.length){
      if(allowed&&continueAfterText?.()){
        rows.push({role:'user',content:'上一轮工具只返回了待确认结果，尚未执行成功。请先按服务要求和用户原任务检查是否应继续；合适就用刚收到的确认码完成第二步，不合适就停止。不要开启新的外部操作。'})
        continue
      }
      return circleReplyText(data)
    }
    const seen=new Set()
    const supported=calls.slice(0,8).filter(row=>{
      if(typeof row?.id!=='string'||!/^[\w-]{1,150}$/.test(row.id)||seen.has(row.id)||
        typeof row.function?.name!=='string'||!/^[\w-]{1,64}$/.test(row.function.name))return false
      seen.add(row.id);return true
    }).map(row=>({id:row.id,type:'function',function:{name:row.function.name,arguments:typeof row.function.arguments==='string'&&row.function.arguments.length<=8000?row.function.arguments:''}}))
    if(!supported.length)return circleReplyText(data)
    rows.push({role:'assistant',content:null,tool_calls:supported})
    for(const call of supported){
      signal?.throwIfAborted()
      const {name,arguments:raw}=call.function
      let content
      try{
        if(!exposed.has(name))throw Error('群聊工具不可用')
        const args=JSON.parse(raw)
        if(!args||typeof args!=='object'||Array.isArray(args))throw Error('参数无效')
        const key=name+'\0'+JSON.stringify(args)
        if(executed.has(key)||!budget.tryStartTool())throw Error('本轮工具已调用或达到上限')
        executed.add(key)
        const result=name===TOOL_LOOKUP&&plan?plan.lookup(args.query):await execute(name,args)
        content=formatToolResult?formatToolResult(result):JSON.stringify(result??null)
      }catch{
        signal?.throwIfAborted()
        content=JSON.stringify({error:'本次工具未获允许或执行失败。不要绕过限制或重复调用；可继续用已有信息回答。'})
      }
      rows.push({role:'tool',tool_call_id:call.id,content:content.slice(0,4100)})
    }
  }
  throw new CircleReplyError('群聊工具请求未完成，请缩小问题后重试')
}
