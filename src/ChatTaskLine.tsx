import type {ReactNode} from 'react'
import './ChatTaskLine.css'

/** A completed task is a static trace, not the animated generating indicator. */
export function ChatTaskLine({label,children}:{label:string;children:ReactNode}){
  return <details className="qj-chat-workflow">
    <summary aria-label={label} title={label}>
      <svg viewBox="0 0 76 12" aria-hidden="true" focusable="false">
        <path d="M1 6h25l3-1 3 1 3-4 4 8 4-4h32" vectorEffect="non-scaling-stroke"/>
      </svg>
    </summary>
    <div className="qj-chat-workflow-text">{children}</div>
  </details>
}
