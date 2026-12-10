import {IconChevronRight} from './icons'
import {TOOL_STATUS_LABEL,type ToolCallRecord} from './toolCalls'
import './MessageReasoning.css'

export function MessageToolTrace({calls}:{calls:ToolCallRecord[]}){
  if(!calls.length)return null
  const running=calls.some(call=>['queued','awaiting_confirmation','running'].includes(call.status))
  return <details className="reasoning qj-model-reasoning qj-message-tool-trace">
    <summary><IconChevronRight size={10} className="qj-reasoning-chevron"/>
      <span role="status">工具调用（{calls.length}）{running?' · 进行中':''}</span>
    </summary>
    <ul className="qj-reasoning-body">
      {calls.map(call=><li key={call.key}>
        <span>{call.displayName}</span><small>{call.status==='running'?'处理中':TOOL_STATUS_LABEL[call.status]}</small>
      </li>)}
    </ul>
  </details>
}
