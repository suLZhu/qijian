import {useRef,useState,type CSSProperties,type PointerEvent} from 'react'
import {IconGear, IconSmartphone, IconStar} from './icons'
import {useDialogLayer} from './useDialogLayer'
import './HomeShade.css'

export type ShadeDestination = 'phone' | 'circle' | 'settings'
export type ShadeEdge = 'left' | 'right'

/** The flower is decorative. Its parent still provides the accessible action. */
function ShadeFlower(){
  return <span className="qj-shade-flower" aria-hidden="true"/>
}

export function HomeShadeTrigger({open,onOpen,edge,onEdgeChange}:{
  open:boolean;onOpen:()=>void;edge:ShadeEdge;onEdgeChange:(edge:ShadeEdge)=>void
}) {
  const drag=useRef<{id:number;x:number;y:number;left:number;right:number}|null>(null)
  const skipClick=useRef(false)
  const [offset,setOffset]=useState(0)
  function down(event:PointerEvent<HTMLButtonElement>){
    if(!event.isPrimary||event.button!==0)return
    const shell=event.currentTarget.closest('.qj-preview')?.getBoundingClientRect()
    if(!shell)return
    skipClick.current=false
    drag.current={id:event.pointerId,x:event.clientX,y:event.clientY,left:shell.left,right:shell.right}
    event.currentTarget.setPointerCapture?.(event.pointerId)
  }
  function move(event:PointerEvent<HTMLButtonElement>){
    const from=drag.current
    if(!from||from.id!==event.pointerId)return
    const dx=event.clientX-from.x
    if(Math.abs(dx)<7||Math.abs(dx)<Math.abs(event.clientY-from.y))return
    const span=Math.max(0,from.right-from.left-event.currentTarget.offsetWidth)
    setOffset(edge==='right'?Math.max(-span,Math.min(0,dx)):Math.min(span,Math.max(0,dx)))
  }
  function cancel(){drag.current=null;setOffset(0)}
  function up(event:PointerEvent<HTMLButtonElement>){
    const from=drag.current
    if(!from||event.pointerId!==from.id)return
    cancel()
    const dx=event.clientX-from.x,dy=event.clientY-from.y
    // Let tap activate on click, so the same tap cannot hit a newly opened menu item.
    if(Math.max(Math.abs(dx),Math.abs(dy))<7)return
    skipClick.current=true
    if(Math.abs(dx)<22||Math.abs(dx)<=Math.abs(dy))return
    const nextEdge=event.clientX<(from.right+from.left)/2?'left':'right'
    if(nextEdge!==edge){onEdgeChange(nextEdge);return}
    if((edge==='right'&&dx<0)||(edge==='left'&&dx>0)){
      event.currentTarget.focus({preventScroll:true})
      onOpen()
    }
  }
  return <button type="button" className="qj-shade-handle qj-shade-trigger" data-edge={edge} aria-label="打开快捷栏"
    style={offset?{'--qj-rail-drag':offset+'px'} as CSSProperties:undefined}
    aria-haspopup="dialog" aria-expanded={open} aria-controls={open?'qj-home-shade':undefined}
    onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={cancel} onLostPointerCapture={cancel}
    onClick={event=>{
      if(skipClick.current&&event.detail!==0){skipClick.current=false;return}
      event.currentTarget.focus({preventScroll:true});onOpen()
    }}><ShadeFlower/></button>
}

export function HomeShade({onClose,onNavigate,edge}:{onClose:()=>void;onNavigate:(page:ShadeDestination)=>void;edge:ShadeEdge}) {
  const dialog=useRef<HTMLElement>(null)
  useDialogLayer(dialog,onClose,{initialFocus:'.qj-shade-actions',overlaySelector:'.qj-shade-overlay'})
  return <div className="qj-shade-overlay" onPointerDown={event=>{if(event.target===event.currentTarget)onClose()}}>
    <section id="qj-home-shade" ref={dialog} className="qj-home-shade" data-edge={edge} role="dialog" aria-modal="true" aria-label="快捷栏" tabIndex={-1}>
      <button type="button" className="qj-shade-handle qj-shade-close" aria-label="收起快捷栏" onClick={onClose}><ShadeFlower/></button>
      <div className="qj-shade-actions" tabIndex={-1}>
        <button type="button" data-icon-action="" aria-label="小手机" onClick={()=>onNavigate('phone')}><IconSmartphone size={19}/></button>
        <button type="button" data-icon-action="" aria-label="第二屏" onClick={()=>onNavigate('circle')}><IconStar size={19}/></button>
        <button type="button" data-icon-action="" aria-label="设置" onClick={()=>onNavigate('settings')}><IconGear size={19}/></button>
      </div>
    </section>
  </div>
}
