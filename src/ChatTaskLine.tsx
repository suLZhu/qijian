import type {ReactNode} from 'react'
import './ChatTaskLine.css'

/**
 * 触发线是真实 DOM 元素 + CSS 虚线，不用内联 SVG（Android WebView
 * 渲染不稳定、真机可能隐形），也不靠 summary::before（全局
 * qj-no-chevron 规则会杀掉伪元素）。就是一串虚线连着小风筝，
 * 透明底、简短题字、无底块痕迹，点开看任务与工具轨迹。
 */
export function ChatTaskLine({label,caption,children,kiteKey}:{label:string;caption?:string;children:ReactNode;kiteKey?:string}){
  const kite=kiteKey!==undefined
  return <details className={'qj-chat-workflow qj-no-chevron'+(kite?' qj-chat-workflow-kite':'')}>
    <summary className="qj-no-chevron" data-no-chevron="" aria-label={kite&&caption?caption+"，"+label:label} title={caption||label}>
      <span className="qj-task-line-visual">
        {kite?<><span className="qj-task-line-caption">{caption||label}</span><span className="qj-kite-thread" aria-hidden="true"/><span className="qj-kite-tail" aria-hidden="true"><i/></span></>
        :<><span className="qj-task-line-rule" aria-hidden="true"/>
        <span className="qj-task-line-caption">{caption||label}</span>
        <span className="qj-task-line-rule" aria-hidden="true"/></>}
      </span>
    </summary>
    <div className="qj-chat-workflow-text">{children}</div>
  </details>
}
