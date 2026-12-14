import {useEffect,useLayoutEffect,useRef,useState,type CSSProperties,type PointerEvent} from 'react'
import {IconBack, IconChat, IconCircleChat, IconGear, IconMoments, IconWorkflow} from './icons'
import {useDialogLayer} from './useDialogLayer'
import {readUnreadMoments} from './CompanionCircle'
import {PULSE_SURFACE_EVENT} from './pulseSurfaces.mjs'
import './HomeShade.css'

export type ShadeDestination = 'circle-chat' | 'moments' | 'settings' | 'workflow'
export type ShadeChat = {assistantId:string;id:string;title:string;at:string}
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

export function HomeShade({onClose,onNavigate,edge,chats,onOpenChat,showWorkflow,assistantIds}:{onClose:()=>void;onNavigate:(page:ShadeDestination)=>void;edge:ShadeEdge;chats:ShadeChat[];onOpenChat:(chat:ShadeChat)=>void;showWorkflow:boolean;assistantIds:readonly string[]}) {
  const dialog=useRef<HTMLElement>(null)
  const [showChats,setShowChats]=useState(false)
  const [unread,setUnread]=useState(()=>readUnreadMoments(assistantIds))
  useEffect(()=>{
    const refresh=()=>setUnread(readUnreadMoments(assistantIds))
    refresh()
    window.addEventListener(PULSE_SURFACE_EVENT,refresh)
    window.addEventListener('storage',refresh)
    return ()=>{window.removeEventListener(PULSE_SURFACE_EVENT,refresh);window.removeEventListener('storage',refresh)}
  },[assistantIds])
  useDialogLayer(dialog,()=>{if(showChats)setShowChats(false);else onClose()},{initialFocus:'.qj-shade-actions',overlaySelector:'.qj-shade-overlay'})
  useLayoutEffect(()=>{
    dialog.current?.querySelector<HTMLElement>(showChats?'.qj-shade-chat-back':'.qj-shade-actions')?.focus({preventScroll:true})
  },[showChats])
  return <div className="qj-shade-overlay" onPointerDown={event=>{if(event.target===event.currentTarget)onClose()}}>
    <section id="qj-home-shade" ref={dialog} className="qj-home-shade" data-edge={edge} data-chat-list={showChats||undefined} data-workflow={showWorkflow||undefined} role="dialog" aria-modal="true" aria-label={showChats?'私聊':'快捷栏'} tabIndex={-1}>
      <button type="button" className="qj-shade-handle qj-shade-close" aria-label="收起快捷栏" onClick={onClose}><ShadeFlower/></button>
      {showChats?<div className="qj-shade-chat-list">
        <header><button data-icon-action="" className="qj-icon qj-shade-chat-back" type="button" aria-label="返回快捷栏" onClick={()=>setShowChats(false)}><IconBack size={16}/></button><strong>私聊</strong></header>
        {chats.length?<ul>{chats.map(chat=><li key={JSON.stringify([chat.assistantId,chat.id])}><button type="button" onClick={()=>onOpenChat(chat)}>
          <span>{chat.title}</span>{chat.at&&<time dateTime={chat.at}>{new Date(chat.at).toLocaleDateString('zh-CN',{month:'numeric',day:'numeric'})}</time>}
        </button></li>)}</ul>:<p>暂无私聊会话</p>}
      </div>:<div className="qj-shade-actions" tabIndex={-1}>
        <button type="button" data-icon-action="" aria-label="私聊" onClick={()=>setShowChats(true)}><IconChat size={19}/></button>
        <button type="button" data-icon-action="" aria-label="群聊" title="群聊" onClick={()=>onNavigate('circle-chat')}><IconCircleChat size={19}/></button>
        <button type="button" className="qj-shade-moments" data-icon-action="" aria-label="朋友圈" title="朋友圈" onClick={()=>onNavigate('moments')}><IconMoments size={19}/>{unread&&<i className="qj-moments-unread" role="img" aria-label="有新动态"/>}</button>
        {showWorkflow&&<button type="button" data-icon-action="" aria-label="自主生活" title="自主生活" onClick={()=>onNavigate('workflow')}><IconWorkflow size={19}/></button>}
        <button type="button" data-icon-action="" aria-label="设置" title="设置" onClick={()=>onNavigate('settings')}><IconGear size={19}/></button>
      </div>}
    </section>
  </div>
}
