import type {ReactNode} from 'react'
import './ChatTaskLine.css'

const kiteShapes = [
  ['M0 12 C42 2 63 23 117 12 S172 5 200 11','M0 11 C52 7 72 20 128 14 Q166 10 200 4'],
  ['M0 12 C34 22 74 19 87 10 C97 2 76 -1 78 8 C80 22 147 17 200 10','M0 11 C37 7 85 18 105 14 C122 11 115 1 105 5 C92 15 149 23 200 4'],
  ['M0 14 C41 20 72 4 106 8 S153 19 200 11','M0 11 C39 18 65 16 104 10 S155 13 200 4'],
] as const
const pixelShapes = ['M0 12H24V15H49V18H76V15H106V12H137V9H169V12H200','M0 11H35V14H67V17H99V15H134V12H163V9H185V4H200']
function kiteVariant(key:string){
  let hash=0
  for(const char of key) hash=(hash*31+char.codePointAt(0)!)>>>0
  return hash%kiteShapes.length
}
function KiteThread({side,variant}:{side:0|1;variant:number}){
  return <svg className={'qj-kite-thread qj-kite-thread-'+side} viewBox="0 0 200 24" preserveAspectRatio="none" aria-hidden="true" focusable="false">
    {kiteShapes.map(([left,right],index)=><g className={'qj-kite-path qj-kite-path-'+index} key={index}>
      <path className="qj-kite-stroke" d={side===0?left:right}/>
      <path className="qj-kite-stroke-alt" d={side===0?left:right}/>
    </g>)}
    <path className="qj-kite-pixel qj-kite-stroke" d={pixelShapes[side]}/>
    <path className="qj-kite-pixel qj-kite-stroke-alt" d={pixelShapes[side]}/>
    {variant===2&&side===0&&<path className="qj-kite-spool" d="M11 8h14l-3 4 3 5H11l3-5-3-4Zm3 4h8m-9 2h10"/>}
  </svg>
}
function KiteTail(){
  return <svg className="qj-kite-tail" viewBox="0 0 40 29" aria-hidden="true" focusable="false">
    <g className="qj-kite-paper">
      <path className="qj-kite-sail" d="M21 4 36 2 34 17 19 21Z"/>
      <path d="m21 4 13 13M36 2 19 21M19 21c-2 4-7 0-9 3s-5 3-7 2m11-4-5-3 2 5-4 2m11-5 4 4 1-3"/>
    </g>
    <g className="qj-kite-crayon">
      <path fill="#f7ce65" d="M20 5 35 2 33 17 17 22Z"/><path fill="#83bbd2" stroke="#367d99" d="M35 2 33 17 26 12Z"/>
      <path fill="#ef9d8d" stroke="#ad5a4d" d="M20 5 26 12 17 22Z"/><path d="M17 22c-8 7-8-5-12-1-2 2 1 6 5 6" stroke="#517fab"/>
    </g>
    <g className="qj-kite-pig">
      <path d="M13 21c-6 7-6 0-10 3m2-9 1 2 2 .3-1.4 1.4.3 2-1.9-1-1.9 1 .3-2L2 17.3 4 17z"/>
      <path fill="#ffd6df" d="m15 9 1-5c.2-.8 1.2-.9 2-.4l4 3 6-1 4-3c.8-.4 1.8 0 1.7 1l-.5 5c5 4 5 9 1 12-4 3-13 4-18 1-4-2-5-8-1-13Z"/>
      <ellipse cx="25" cy="17" rx="5.1" ry="2.8" fill="#f7a6b5"/><path d="M23 16v2m4-2v2m-8-6h.1m11-.7h.1"/>
    </g>
    <g className="qj-kite-digital" shapeRendering="crispEdges">
      <path fill="#e3fbff" d="M21 5H28V2H37V12H34V19H29V23H20V15H21Z"/>
      <path stroke="none" fill="#da7bad" d="M24 5H29V3H35V5H32V8H29V11H26V14H23V17H20V13H23Z"/>
      <path stroke="none" fill="#50bac6" d="M31 9H35V12H32V16H30V19H26V21H22V18H25V15H28V12H31Z"/>
      <path d="M18 22H13V25H8V28H4M24 6l9 9"/>
      <path stroke="none" fill="#da7bad" d="M11 20h4v2h-4zM4 24h3v2H4z"/>
    </g>
  </svg>
}

/**
 * 触发线必须是真实 DOM 元素，不能只靠 summary::before 伪元素画线：
 * 全局 .qj-no-chevron::before{content:none!important}（base-layout）会把
 * 伪元素线整条杀掉，真机上只剩看不见的可点空白、点开才是文字块
 * （2026-12-19 真机清单 14 根因）。风筝内联 SVG 在部分 Android WebView
 * 也不稳定渲染，只作装饰。224：不要「工作流·触发」题字与底色块，
 * 就是一串虚线连着小风筝，透明底无边缘痕迹（顾惟真机反馈）。
 */
export function ChatTaskLine({label,caption,children,kiteKey}:{label:string;caption?:string;children:ReactNode;kiteKey?:string}){
  const kite=kiteKey!==undefined
  const variant=kite?kiteVariant(kiteKey):0
  return <details className={'qj-chat-workflow qj-no-chevron'+(kite?' qj-chat-workflow-kite':'')}>
    <summary className="qj-no-chevron" data-no-chevron="" aria-label={label} title={label} data-kite-path={kite?variant:undefined}>
      <span className="qj-task-line-visual">
        {kite?<><KiteThread side={0} variant={variant}/><KiteTail/></>
        :<><span className="qj-task-line-rule" aria-hidden="true"/>
        <span className="qj-task-line-caption">{caption||label}</span>
        <span className="qj-task-line-rule" aria-hidden="true"/></>}
      </span>
    </summary>
    <div className="qj-chat-workflow-text">{children}</div>
  </details>
}

// 224 出包重触发（CI assemble 失败重试）
