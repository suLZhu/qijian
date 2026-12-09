import {Capacitor} from '@capacitor/core'
import {useRef, type PointerEvent} from 'react'
import {IconGear, IconSmartphone, IconStar} from './icons'
import {useDialogLayer} from './useDialogLayer'
import {QijianWordmark} from './QijianWordmark'
import './HomeShade.css'

export type ShadeDestination = 'phone' | 'circle' | 'settings'

// Limit the vertical gesture to the small in-app handle, below the OS safe area.
function useHandleSwipe(direction: 1 | -1, activate: () => void) {
  const start=useRef<{id:number;x:number;y:number}|null>(null)
  return {
    onPointerDown(event:PointerEvent<HTMLButtonElement>) {
      if(!event.isPrimary||event.button!==0)return
      start.current={id:event.pointerId,x:event.clientX,y:event.clientY}
      event.currentTarget.setPointerCapture?.(event.pointerId)
    },
    onPointerCancel(){start.current=null},
    onLostPointerCapture(){start.current=null},
    onPointerUp(event:PointerEvent<HTMLButtonElement>) {
      const origin=start.current
      start.current=null
      if(!origin||event.pointerId!==origin.id)return
      const dx=event.clientX-origin.x,dy=event.clientY-origin.y
      if(dy*direction>=22&&Math.abs(dy)>Math.abs(dx)*1.2){
        if(direction===1)event.currentTarget.focus({preventScroll:true})
        activate()
      }
    },
  }
}

export function HomeShadeTrigger({open,onOpen}:{open:boolean;onOpen:()=>void}) {
  const swipe=useHandleSwipe(1,onOpen)
  return <button type="button" className="qj-shade-handle qj-shade-trigger" aria-label="打开快捷栏"
    aria-haspopup="dialog" aria-expanded={open} aria-controls={open?'qj-home-shade':undefined}
    onClick={event=>{event.currentTarget.focus({preventScroll:true});onOpen()}} {...swipe}><span aria-hidden="true"/></button>
}

export function HomeShade({onClose,onNavigate}:{onClose:()=>void;onNavigate:(page:ShadeDestination)=>void}) {
  const dialog=useRef<HTMLElement>(null)
  useDialogLayer(dialog,onClose,{initialFocus:'.qj-shade-close',overlaySelector:'.qj-shade-overlay'})
  const swipe=useHandleSwipe(-1,onClose)
  return <div className="qj-shade-overlay" onClick={event=>{if(event.target===event.currentTarget)onClose()}}>
    <section id="qj-home-shade" ref={dialog} className="qj-home-shade" data-stable-paint={Capacitor.getPlatform()==='android'||undefined} role="dialog" aria-modal="true" aria-label="快捷栏" tabIndex={-1}>
      <div className="qj-shade-brand"><QijianWordmark/></div>
      <div className="qj-shade-actions">
        <button type="button" data-icon-action="" aria-label="小手机" onClick={()=>onNavigate('phone')}><IconSmartphone size={25}/></button>
        <button type="button" data-icon-action="" aria-label="第二屏" onClick={()=>onNavigate('circle')}><IconStar size={25}/></button>
        <button type="button" data-icon-action="" aria-label="设置" onClick={()=>onNavigate('settings')}><IconGear size={25}/></button>
      </div>
      <button type="button" className="qj-shade-handle qj-shade-close" aria-label="收起快捷栏" onClick={onClose} {...swipe}><span aria-hidden="true"/></button>
    </section>
  </div>
}
