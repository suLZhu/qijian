import type {ReactNode} from 'react'
import './ChatTaskLine.css'

/** A completed task is a static trace: one long thin line, centred, tap to see the task. */
export function ChatTaskLine({label,children}:{label:string;children:ReactNode}){
  return <details className="qj-chat-workflow">
    <summary aria-label={label} title={label}/>
    <div className="qj-chat-workflow-text">{children}</div>
  </details>
}
