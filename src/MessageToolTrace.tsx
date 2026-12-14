import {IconChevronRight} from './icons'
import {TOOL_STATUS_LABEL,type ToolCallRecord} from './toolCalls'
import {summarizeTraceResult,traceDetailText,toolTraceTitle} from './toolTracePresentation.mjs'
import {confirmDialog} from './uiDialog'
import './MessageReasoning.css'

const ACTIVE=new Set(['queued','awaiting_confirmation','running'])

export function MessageToolTrace({calls}:{calls:ToolCallRecord[]}){
  if(!calls.length)return null
  const current=calls.findLast(call=>ACTIVE.has(call.status))
  return <details className="reasoning qj-model-reasoning qj-message-tool-trace">
    <summary><IconChevronRight size={10} className="qj-reasoning-chevron"/>
      <span role="status">工具调用（{calls.length} 次 · {new Set(calls.map(c=>c.round||1)).size} 轮）{current?<span className="qj-tool-trace-active"> · 进行中：{toolTraceTitle(current)}</span>:null}</span>
    </summary>
    <ul className="qj-reasoning-body">
      {calls.map(call=>{
        const active=ACTIVE.has(call.status)
        const title=toolTraceTitle(call)
        const result=active?'':summarizeTraceResult(call.resultSummary,call.toolName)
        // A business denial/confirmation is not success just because HTTP returned 200.
        const status=call.status==='running'?'处理中'
          :result.startsWith('待确认')?'待确认':result==='工具返回了错误'?'失败':TOOL_STATUS_LABEL[call.status]
        const hasDetails=call.arguments!=null||call.resultSummary!=null||Boolean(call.errorMessage)
        return <li key={call.key}>
          <div className="qj-tool-trace-row"><span>第 {call.round||1} 轮 · {title}</span><span role="status">{status}</span></div>
          {result&&<div className="qj-tool-trace-result">↳ {result}</div>}
          {hasDetails&&<button type="button" className="qj-tool-trace-detail" onClick={()=>{
            const message=traceDetailText(call)
            void confirmDialog({title,message:message||'没有可展示的详情。',confirmLabel:'关闭',hideCancel:true,layout:'tool-detail'})
          }}>详情</button>}
        </li>
      })}
    </ul>
  </details>
}
