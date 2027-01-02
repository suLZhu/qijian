import type {ReactNode} from 'react'
import './ChatTaskLine.css'
import kiteArt from './assets/flower-notes/workflow-kite.svg?no-inline'

/**
 * 工作流收起时只显示弯曲虚线与纸风筝；图形使用独立资源和真实 DOM，
 * 不用 WebView 曾隐形的内联 SVG 或被全局规则隐藏的 summary 伪元素。
 * 整条 summary 仍是原生点击/键盘展开入口，详细内容保持不变。
 */
export function ChatTaskLine({label,caption,children,kiteKey}:{label:string;caption?:string;children:ReactNode;kiteKey?:string}){
  const kite=kiteKey!==undefined
  return <details className={'qj-chat-workflow qj-no-chevron'+(kite?' qj-chat-workflow-kite':'')}>
    <summary className="qj-no-chevron" data-no-chevron="" aria-label={kite&&caption?caption+"，"+label:label} title={kite?undefined:caption||label}>
      <span className="qj-task-line-visual">
        {kite?<><span className="qj-kite-thread" aria-hidden="true"/><img className="qj-kite-tail" src={kiteArt} alt="" aria-hidden="true" draggable={false}/></>
        :<><span className="qj-task-line-rule" aria-hidden="true"/>
        <span className="qj-task-line-caption">{caption||label}</span>
        <span className="qj-task-line-rule" aria-hidden="true"/></>}
      </span>
    </summary>
    <div className="qj-chat-workflow-text">
      {kite&&<div className="qj-workflow-note-heading">{label==='工作流指令'?label:'工作流记录'}</div>}
      {children}
      {kite&&<span className="qj-workflow-note-sprig" aria-hidden="true"/>}
    </div>
  </details>
}
