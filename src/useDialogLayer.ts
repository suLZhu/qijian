import {useLayoutEffect,useRef,type RefObject} from 'react'
import {pushBackHandler} from './backStack.mjs'
import './UiDialog.css'

const layers:HTMLElement[]=[]
const focusable='button:not(:disabled),input:not(:disabled):not([type=hidden]),textarea:not(:disabled),select:not(:disabled),a[href],[tabindex]:not([tabindex="-1"])'

/** The top lightweight modal owns focus and back; the page behind it is not remounted or scrolled. */
export function useDialogLayer<T extends HTMLElement>(ref:RefObject<T|null>,onDismiss:()=>void,
 {active=true,initialFocus='.ui-dialog-cancel',overlaySelector='.qj-dialog-overlay'}:{active?:boolean;initialFocus?:string;overlaySelector?:string}={}){
  const dismiss=useRef(onDismiss)
  dismiss.current=onDismiss
  useLayoutEffect(()=>{
    const card=ref.current
    if(!active||!card)return
    const previous=document.activeElement instanceof HTMLElement?document.activeElement:null
    const overlay=card.closest<HTMLElement>(overlaySelector)
    const viewport=window.visualViewport
    const root=document.documentElement
    let animation=0
    const syncViewport=()=>{
      if(!overlay)return
      const height=Math.min(window.innerHeight,viewport?.height??window.innerHeight)
      const top=Math.max(0,viewport?.offsetTop??0)
      const nativeHeight=root.dataset.keyboardNative==='open'
        ? window.innerHeight-(parseFloat(root.style.getPropertyValue('--app-keyboard-height'))||0):height
      overlay.style.setProperty('--dialog-top',top+'px')
      overlay.style.setProperty('--dialog-height',Math.max(0,Math.min(height,nativeHeight,window.innerHeight-top))+'px')
    }
    const queueViewport=()=>{
      cancelAnimationFrame(animation)
      animation=requestAnimationFrame(syncViewport)
    }
    layers.push(card)
    overlay?.style.setProperty('--dialog-z',String(1200 + layers.length))
    const topLayer=()=>layers.at(-1)===card
    const elements=()=>Array.from(card.querySelectorAll<HTMLElement>(focusable)).filter(el=>el.tabIndex>=0&&!el.closest('[inert]')&&el.getClientRects().length>0)
    const preferred=()=>card.querySelector<HTMLElement>(initialFocus)||elements()[0]||card
    syncViewport()
    preferred().focus({preventScroll:true})
    const onFocus=(event:FocusEvent)=>{
      if(topLayer()&&!card.contains(event.target as Node))preferred().focus({preventScroll:true})
    }
    const onKey=(event:KeyboardEvent)=>{
      if(!topLayer()||event.defaultPrevented||event.isComposing)return
      if(event.key==='Escape'){event.preventDefault();event.stopPropagation();dismiss.current();return}
      if(event.key!=='Tab')return
      const items=elements(),selected=document.activeElement as HTMLElement
      if(!items.length){event.preventDefault();card.focus({preventScroll:true});return}
      const index=items.indexOf(selected)
      if(event.shiftKey?(index<=0):(index<0||index===items.length-1)){
        event.preventDefault()
        items[event.shiftKey?items.length-1:0].focus({preventScroll:true})
      }
    }
    const unregister=pushBackHandler(()=>{if(!topLayer())return false;dismiss.current();return true})
    document.addEventListener('keydown',onKey,true)
    document.addEventListener('focusin',onFocus)
    window.addEventListener('resize',queueViewport)
    window.addEventListener('aihome:insets',queueViewport)
    viewport?.addEventListener('resize',queueViewport)
    viewport?.addEventListener('scroll',queueViewport)
    // The App measures Android IME insets separately from visualViewport.
    const observer=overlay?new MutationObserver(queueViewport):null
    observer?.observe(root,{attributes:true,attributeFilter:['data-keyboard-native','style']})
    return ()=>{
      const index=layers.lastIndexOf(card)
      if(index>=0)layers.splice(index,1)
      unregister();observer?.disconnect();cancelAnimationFrame(animation)
      document.removeEventListener('keydown',onKey,true)
      document.removeEventListener('focusin',onFocus)
      window.removeEventListener('resize',queueViewport)
      window.removeEventListener('aihome:insets',queueViewport)
      viewport?.removeEventListener('resize',queueViewport)
      viewport?.removeEventListener('scroll',queueViewport)
      overlay?.style.removeProperty('--dialog-top')
      overlay?.style.removeProperty('--dialog-height')
      overlay?.style.removeProperty('--dialog-z')
      if(previous?.isConnected&&(!layers.length||layers.at(-1)?.contains(previous)))previous.focus({preventScroll:true})
    }
  },[ref,active,initialFocus,overlaySelector])
}
