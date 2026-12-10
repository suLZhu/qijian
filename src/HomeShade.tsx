import {useRef,useState,type CSSProperties,type PointerEvent} from 'react'
import {IconGear, IconSmartphone, IconStar} from './icons'
import {useDialogLayer} from './useDialogLayer'
import './HomeShade.css'

export type ShadeDestination = 'phone' | 'circle' | 'settings'
export type ShadeEdge = 'left' | 'right'
export type ShadePosition = {x:number;y:number|null}
const percent=(n:number)=>Math.max(0,Math.min(100,n))
export function readShadePosition():ShadePosition{
  try{
    const saved=JSON.parse(localStorage.getItem('qijian.quick-actions.position')||'null')
    const valid=(n:unknown):n is number=>typeof n==='number'&&Number.isFinite(n)&&n>=0&&n<=100
    if(valid(saved?.x)&&valid(saved?.y))return {x:saved.x,y:saved.y}
    const edge=localStorage.getItem('qijian.quick-actions.edge')
    const oldY=localStorage.getItem('qijian.quick-actions.y')
    return {x:edge==='left'?0:100,y:oldY!==null&&valid(Number(oldY))?Number(oldY):null}
  }catch{return {x:100,y:null}}
}


/** The flower is decorative. Its parent still provides the accessible action. */
function ShadeFlower(){
  return <span className="qj-shade-flower" aria-hidden="true"/>
}

export function HomeShadeTrigger({open,onOpen,edge,onPositionChange}:{
  open:boolean;onOpen:()=>void;edge:ShadeEdge;onPositionChange:(position:ShadePosition)=>void
}) {
  const drag=useRef<{id:number;x:number;y:number;centerX:number;centerY:number;width:number;height:number;left:number;top:number;moved:boolean}|null>(null)
  const skipClick=useRef(false)
  const [position,setPosition]=useState<{x:number;y:number}|null>(null)
  function down(event:PointerEvent<HTMLButtonElement>){
    if(!event.isPrimary||event.button!==0)return
    const shell=event.currentTarget.closest('.qj-quick-surface')?.getBoundingClientRect()
    if(!shell?.width||!shell.height)return
    const box=event.currentTarget.getBoundingClientRect()
    skipClick.current=false
    drag.current={id:event.pointerId,x:event.clientX,y:event.clientY,centerX:box.x+box.width/2,centerY:box.y+box.height/2,
      width:shell.width,height:shell.height,left:shell.left,top:shell.top,moved:false}
    event.currentTarget.setPointerCapture?.(event.pointerId)
  }
  function point(from:NonNullable<typeof drag.current>,dx:number,dy:number){
    return {x:percent(100*(from.centerX+dx-from.left)/from.width),y:percent(100*(from.centerY+dy-from.top)/from.height)}
  }
  function move(event:PointerEvent<HTMLButtonElement>){
    const from=drag.current
    if(!from||from.id!==event.pointerId)return
    const dx=event.clientX-from.x,dy=event.clientY-from.y
    if(!from.moved&&Math.hypot(dx,dy)<7)return
    from.moved=true
    setPosition(point(from,dx,dy))
  }
  function cancel(){drag.current=null;setPosition(null)}
  function up(event:PointerEvent<HTMLButtonElement>){
    const from=drag.current
    if(!from||event.pointerId!==from.id)return
    cancel()
    const dx=event.clientX-from.x,dy=event.clientY-from.y
    // A tap opens the menu, a drag only saves the drop point.
    if(!from.moved&&Math.hypot(dx,dy)<7)return
    skipClick.current=true
    onPositionChange(point(from,dx,dy))
  }
  return <button type="button" className="qj-shade-handle qj-shade-trigger" data-edge={edge} aria-label="打开快捷栏"
    data-dragging={!!position||undefined}
    style={position?{'--qj-rail-x':position.x+'%','--qj-rail-y':position.y+'%'} as CSSProperties:undefined}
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
