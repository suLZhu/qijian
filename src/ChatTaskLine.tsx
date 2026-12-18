import type {ReactNode} from 'react'
import './ChatTaskLine.css'

/** A completed task is a static trace: one long thin line, centred, tap to see the task. */
export function ChatTaskLine({label,children}:{label:string;children:ReactNode}){
  return <details className="qj-chat-workflow qj-no-chevron">
    {/* 时间线分割线只留长细线：qj-no-chevron 供 CSS 路压掉 summary::after 的多余箭头 */}
    <summary className="qj-no-chevron" data-no-chevron="" aria-label={label} title={label}/>
    <div className="qj-chat-workflow-text">{children}</div>
  </details>
}
