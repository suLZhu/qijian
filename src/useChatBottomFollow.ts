import {useLayoutEffect,useRef,type HTMLAttributes,type RefObject} from 'react'

/** Keep the tail pinned until the reader explicitly scrolls up. Native focus
 * reveal, streaming updates and IME relayout don't count as history gestures. */
export function useChatBottomFollow<T extends HTMLElement>({
  viewport,content,active,scope,rows,onFollowChange,
}:{
  viewport:RefObject<T|null>;content:RefObject<HTMLElement|null>;active:boolean;scope:string;
  rows:string;onFollowChange:(following:boolean)=>void;
}){
  const following=useRef(true)
  const intentUntil=useRef(0)
  const touch=useRef<{x:number;y:number}|null>(null)
  const last=useRef({top:0,viewport:0,height:0})
  const anchor=useRef<{element:HTMLElement;offset:number}|null>(null)
  const changed=useRef(onFollowChange)
  changed.current=onFollowChange
  const intent=()=>{intentUntil.current=performance.now()+1100}
  const capture=(node:T)=>{last.current={top:node.scrollTop,viewport:node.clientHeight,height:node.scrollHeight}}
  const remember=(node:T)=>{
    const top=node.getBoundingClientRect().top
    const element=Array.from(node.querySelectorAll<HTMLElement>(rows)).find(row=>row.getBoundingClientRect().bottom>top)
    anchor.current=element?{element,offset:element.getBoundingClientRect().top-top}:null
  }
  function settle(node:T){
    if(following.current)node.scrollTop=node.scrollHeight
    else{
      const saved=anchor.current
      if(saved&&node.contains(saved.element)){
        const top=node.getBoundingClientRect().top
        const delta=saved.element.getBoundingClientRect().top-top-saved.offset
        if(Math.abs(delta)>.5)node.scrollTop+=delta
        saved.offset=saved.element.getBoundingClientRect().top-top
      }else remember(node)
    }
    capture(node)
  }
  function jump(){
    following.current=true;intentUntil.current=0;touch.current=null;anchor.current=null
    changed.current(true)
    if(viewport.current)settle(viewport.current)
  }
  function pause(){
    const node=viewport.current
    if(!node)return
    following.current=false;remember(node);changed.current(false)
  }
  useLayoutEffect(()=>{
    const node=viewport.current,items=content.current
    if(!active||!node||!items)return
    jump()
    const observer=typeof ResizeObserver==='undefined'?null:new ResizeObserver(()=>settle(node))
    observer?.observe(node);observer?.observe(items)
    const endIntent=(event:Event)=>{
      if(event.target instanceof Node&&!node.contains(event.target))intentUntil.current=0
    }
    document.addEventListener('pointerdown',endIntent,true)
    document.addEventListener('focusin',endIntent,true)
    return ()=>{
      observer?.disconnect()
      document.removeEventListener('pointerdown',endIntent,true)
      document.removeEventListener('focusin',endIntent,true)
    }
  },[active,scope])
  // 225：高度没变不 settle，避免每渲染强制布局读；ResizeObserver 仍兜底。
  useLayoutEffect(()=>{
    const node=viewport.current
    if(!active||!node)return
    if(node.scrollHeight===last.current.height&&node.clientHeight===last.current.viewport)return
    settle(node)
  })
  const events:HTMLAttributes<T>=active?{
    tabIndex:0,
    onWheel:event=>{if(Math.abs(event.deltaY)>Math.abs(event.deltaX))intent()},
    onPointerDown:event=>{
      // A native desktop scrollbar drag is reader intent, too.
      const node=event.currentTarget
      if(event.pointerType==='mouse'&&node.scrollHeight>node.clientHeight){
        const x=event.clientX-node.getBoundingClientRect().left-node.clientLeft
        if(x<0||x>=node.clientWidth)intent()
      }
    },
    onTouchStart:event=>{
      const start=event.touches.length===1?event.touches[0]:null
      touch.current=start?{x:start.clientX,y:start.clientY}:null
    },
    onTouchMove:event=>{
      const origin=touch.current,current=event.touches.length===1?event.touches[0]:null
      if(!origin||!current)return
      const dy=current.clientY-origin.y
      if(Math.abs(dy)>5&&Math.abs(dy)>Math.abs(current.clientX-origin.x))intent()
    },
    onTouchEnd:()=>{touch.current=null},
    onTouchCancel:()=>{touch.current=null},
    onKeyDown:event=>{
      if(event.target===event.currentTarget&&['ArrowUp','PageUp','Home','ArrowDown','PageDown','End',' '].includes(event.key))intent()
    },
    onScroll:event=>{
      const node=event.currentTarget,previous=last.current
      const {clientHeight:height,scrollHeight:contentHeight,scrollTop:top}=node
      if(previous.viewport!==height||previous.height!==contentHeight){settle(node);return}
      if(top===previous.top)return
      const nearEnd=contentHeight-height-top<Math.min(48,height/4)
      const userScrolling=performance.now()<intentUntil.current
      if(following.current){
        const userMovingUp=top<previous.top&&userScrolling
        if(userMovingUp&&!nearEnd){capture(node);pause()}
        else if(!userMovingUp)settle(node)
      }else if(!userScrolling)settle(node)
      else if(nearEnd)jump()
      else{capture(node);remember(node)}
    },
  }:{}
  return {events,jump,pause}
}
