import {useEffect,useRef,type RefObject} from 'react'

const skip='input,textarea,select,[contenteditable],[data-phone-icon-slot],[data-no-page-swipe]'

/** Root screens only. Ignore vertical scrolling, Android edge gestures and icon dragging. */
export function useShellSwipe(main:RefObject<HTMLElement|null>,active:boolean,go:(delta:-1|1)=>void,animate=true){
  const navigate=useRef(go)
  navigate.current=go
  useEffect(()=>{
    const node=main.current
    if(!active||!node)return
    let start:{x:number;y:number;id:number}|undefined
    let mode:'x'|'y'|null=null
    let suppressClickUntil=0
    const reset=()=>{
      start=undefined;mode=null
      node.classList.remove('qj-swiping')
      node.style.removeProperty('--qj-swipe-offset')
    }
    const down=(event:TouchEvent)=>{
      reset();suppressClickUntil=0
      if(event.touches.length!==1||!(event.target instanceof Element)||event.target.closest(skip))return
      const touch=event.touches[0],bounds=node.getBoundingClientRect()
      if(touch.clientX-bounds.left<18||bounds.right-touch.clientX<18)return
      start={x:touch.clientX,y:touch.clientY,id:touch.identifier}
    }
    const move=(event:TouchEvent)=>{
      if(!start)return
      if(event.touches.length!==1||event.touches[0].identifier!==start.id){reset();return}
      const dx=event.touches[0].clientX-start.x,dy=event.touches[0].clientY-start.y
      if(!mode&&Math.max(Math.abs(dx),Math.abs(dy))>10)mode=Math.abs(dx)>Math.abs(dy)*1.2?'x':'y'
      if(mode==='x'){
        if(event.cancelable)event.preventDefault()
        if(animate&&!window.matchMedia('(prefers-reduced-motion: reduce)').matches){
          const limit=node.clientWidth*.18
          node.style.setProperty('--qj-swipe-offset',Math.max(-limit,Math.min(limit,dx*.45))+'px')
          node.classList.add('qj-swiping')
        }
      }
    }
    const up=(event:TouchEvent)=>{
      const origin=start
      const horizontal=mode==='x'
      reset()
      if(!origin||!horizontal)return
      const touch=Array.from(event.changedTouches).find(point=>point.identifier===origin.id)
      if(!touch)return
      const dx=touch.clientX-origin.x
      suppressClickUntil=performance.now()+350
      if(event.cancelable)event.preventDefault()
      if(Math.abs(dx)>=Math.max(48,node.clientWidth*.18))navigate.current(dx<0?1:-1)
    }
    const click=(event:MouseEvent)=>{
      if(event.detail!==0&&performance.now()<suppressClickUntil){event.preventDefault();event.stopPropagation()}
    }
    node.addEventListener('touchstart',down,{passive:true})
    node.addEventListener('touchmove',move,{passive:false})
    node.addEventListener('touchend',up,{passive:false})
    node.addEventListener('touchcancel',reset)
    node.addEventListener('click',click,true)
    return ()=>{
      reset()
      node.removeEventListener('touchstart',down);node.removeEventListener('touchmove',move)
      node.removeEventListener('touchend',up);node.removeEventListener('touchcancel',reset);node.removeEventListener('click',click,true)
    }
  },[main,active,animate])
}
