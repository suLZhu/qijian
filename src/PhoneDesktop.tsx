import {IconBook,IconChat,IconGamepad,IconMoon,IconPhone,IconPhoto} from './icons'
import {useEffect,useRef,useState,type ReactNode,type PointerEvent} from 'react'
import {importPhoneLayout,serializePhoneLayoutForStorage,phoneLayoutKey,type WidgetItem} from './phoneGrid.mjs'
import {changePhoneWidget,phoneLauncherIds,type PhoneWidgetRequest} from './phoneWidgetIdentity.mjs'
import {defaultPhoneLayout,phoneWidgets} from './phoneWidgets/registry'
import type {WidgetBridge} from './phoneWidgetBridge.mjs'
import {AssistantEmotionBadge} from './AssistantEmotionBadge'
import './PhoneSpace.css'

export const PHONE_LAYOUT_UPDATED='qijian:phone-layout-updated'
export function readPhoneLayout(person:string){
  const raw=localStorage.getItem(phoneLayoutKey(person));return raw?importPhoneLayout(raw,[],phoneWidgets):defaultPhoneLayout
}
export function mountPhoneWidget(person:string,request:PhoneWidgetRequest,config?:unknown,game?:'gomoku'){
  const items=readPhoneLayout(person)
  const result=changePhoneWidget(items,readOrder(person),request,config,game,phoneWidgets)
  localStorage.setItem(phoneLayoutKey(person),serializePhoneLayoutForStorage(result.items))
  window.dispatchEvent(new CustomEvent(PHONE_LAYOUT_UPDATED,{detail:person}))
  return result.id
}
export function usePhoneLayout(person:string){
  const read=()=>{try{return readPhoneLayout(person)}catch{return defaultPhoneLayout}}
  const [snapshot,setSnapshot]=useState(()=>({person,items:read()}))
  useEffect(()=>{
    const update=()=>setSnapshot({person,items:read()})
    const refresh=(e:Event)=>{if((e as CustomEvent).detail===person)update()}
    window.addEventListener(PHONE_LAYOUT_UPDATED,refresh)
    update()
    return()=>window.removeEventListener(PHONE_LAYOUT_UPDATED,refresh)
  },[person])
  // During a scope switch, never expose an old assistant's item with the new scope.
  return snapshot.person===person?snapshot.items:read()
}
const titleOf=(item:WidgetItem)=>String(item.state.title||phoneWidgets[item.type].label)
export function usePhoneWidgetTitle(person:string,id:string|undefined){
  const item=usePhoneLayout(person).find(row=>row.id===id&&row.type==='custom')
  return item?titleOf(item):''
}
function widget(person:string,item:WidgetItem,onEvent?:WidgetBridge){
  return phoneWidgets.custom.render?.({person,id:item.id,state:item.state,open:()=>{},setState:()=>{},onEvent})
}
export function ChatWidget({person,id,expanded=false,onEvent}:{person:string;id:string;expanded?:boolean;onEvent?:WidgetBridge}){
  const item=usePhoneLayout(person).find(row=>row.id===id&&row.type==='custom')
  const details=useRef<HTMLDetailsElement>(null)
  const [open,setOpen]=useState(expanded)
  useEffect(()=>{if(expanded&&details.current){details.current.open=true;setOpen(true);details.current.scrollIntoView({block:'nearest'})}},[expanded])
  return item?<details ref={details} className="chat-widget" open={open} onToggle={event=>setOpen(event.currentTarget.open)}><summary>{titleOf(item)}</summary>{open&&<div className="chat-widget-body">{widget(person,item,onEvent)}</div>}</details>:<span>互动组件不可用</span>
}
const builtinApps=[
  ['memory','记忆回廊',IconBook],
  ['dream','夜梦回响',IconMoon],['album','私人相册',IconPhoto],
] as const
const dockApps=[['messages','信息',IconChat],['phone-call','电话',IconPhone],
] as const
export type PhoneBuiltin=(typeof builtinApps|typeof dockApps)[number][0]
export type OpenPhoneApp={id:string;title:string}
type LauncherGesture={id:number;app:string;x:number;y:number;lastX:number;lastY:number;scrollTop:number;over:string;held:boolean;timer:number;frame?:number}
function stopLauncherGesture(current:LauncherGesture){
  window.clearTimeout(current.timer)
  if(current.frame!==undefined){window.cancelAnimationFrame(current.frame);current.frame=undefined}
}
const orderKey=(person:string)=>phoneLayoutKey(person)+'.launcherOrder'
function readOrder(person:string):string[]{
  try{const value:unknown=JSON.parse(localStorage.getItem(orderKey(person))||'[]');return Array.isArray(value)?[...new Set(value.filter((id):id is string=>typeof id==='string').map(id=>/^builtin:(stars|garden|diary)$/.test(id)?'builtin:memory':id))]:[]}catch{return []}
}
export function PhoneDesktop({person,name,avatar,online,selected,open,onSelect,onEvent,desktopBottom}:{
  person:string;name:string;avatar:ReactNode;online:boolean;selected:OpenPhoneApp|null;open:(app:PhoneBuiltin)=>void;onSelect:(app:OpenPhoneApp)=>void;onEvent?:WidgetBridge;desktopBottom?:ReactNode
}){
  const items=usePhoneLayout(person)
  const [order,setOrder]=useState(()=>readOrder(person)),[error,setError]=useState('')
  const apps=[...builtinApps.map(([id,label,Icon])=>({id:'builtin:'+id,label,Icon,open:()=>open(id)})),
    ...items.filter(row=>!row.hidden&&row.type==='custom').map(row=>({id:row.id,label:titleOf(row),Icon:IconGamepad,open:()=>onSelect({id:row.id,title:titleOf(row)})}))]
  const appsById=new Map(apps.map(app=>[app.id,app]))
  const ordered=phoneLauncherIds(items,order).flatMap(id=>{
    const app=appsById.get(id)
    return app?[app]:[]
  })
  const [drag,setDrag]=useState<{from:string;over:string}|null>(null)
  const [announcement,setAnnouncement]=useState('')
  const launcherScroll=useRef<HTMLDivElement>(null)
  const gesture=useRef<LauncherGesture|null>(null)
  const quietClick=useRef(false)
  useEffect(()=>{
    const cancel=()=>{
      const current=gesture.current
      if(!current)return
      stopLauncherGesture(current)
      gesture.current=null
      setDrag(null)
    }
    window.addEventListener('blur',cancel)
    return()=>{
      window.removeEventListener('blur',cancel)
      if(gesture.current)stopLauncherGesture(gesture.current)
      gesture.current=null
    }
  },[])
  function move(from:string,to:string){
    const ids=ordered.map(row=>row.id)
    const index=ids.indexOf(from),next=ids.indexOf(to)
    if(index<0||next<0||index===next)return
    ids.splice(index,1);ids.splice(next,0,from)
    try{
      localStorage.setItem(orderKey(person),JSON.stringify(ids))
      setOrder(ids);setError('');setAnnouncement(ordered[index].label+'已移至第 '+(next+1)+' 位')
    }catch{setError('桌面排序保存失败')}
  }
  function start(event:PointerEvent<HTMLButtonElement>,app:string){
    if(!event.isPrimary||event.button!==0)return
    quietClick.current=false
    const id=event.pointerId
    const timer=window.setTimeout(()=>{
      const current=gesture.current
      if(current?.id!==id)return
      current.held=true;quietClick.current=true;setDrag({from:app,over:app})
      scrollWhileDragging(current)
    },380)
    gesture.current={id,app,x:event.clientX,y:event.clientY,lastX:event.clientX,lastY:event.clientY,scrollTop:launcherScroll.current?.scrollTop||0,over:app,held:false,timer}
    event.currentTarget.setPointerCapture(id)
  }
  function dropTarget(current:LauncherGesture){
    const target=document.elementFromPoint(current.lastX,current.lastY)?.closest<HTMLElement>('[data-phone-icon-slot]')
    const over=target?.dataset.phoneIconSlot||current.app
    if(over!==current.over){current.over=over;setDrag({from:current.app,over})}
  }
  function scrollWhileDragging(current:LauncherGesture){
    const scroll=launcherScroll.current
    if(!scroll||current.frame!==undefined||scroll.scrollHeight<=scroll.clientHeight)return
    const bounds=scroll.getBoundingClientRect(),edge=Math.min(40,bounds.height/4)
    const {lastX:x,lastY:y}=current
    if(x<bounds.left||x>bounds.right||y<bounds.top||y>bounds.bottom)return
    const speed=y<bounds.top+edge?-(bounds.top+edge-y)/edge:y>bounds.bottom-edge?(y-bounds.bottom+edge)/edge:0
    if(!speed)return
    current.frame=window.requestAnimationFrame(()=>{
      current.frame=undefined
      if(gesture.current!==current||!current.held)return
      const last=scroll.scrollTop
      scroll.scrollTop+=Math.sign(speed)*Math.max(1,Math.round(Math.abs(speed)*13))
      if(scroll.scrollTop!==last){
        dropTarget(current)
        scrollWhileDragging(current)
      }
    })
  }
  function track(event:PointerEvent<HTMLButtonElement>){
    const current=gesture.current
    if(current?.id!==event.pointerId)return
    if(!current.held){
      if(Math.hypot(event.clientX-current.x,event.clientY-current.y)>8){
        window.clearTimeout(current.timer);quietClick.current=true
        if(event.pointerType==='touch'&&launcherScroll.current)launcherScroll.current.scrollTop=current.scrollTop+current.y-event.clientY
      }
      return
    }
    current.lastX=event.clientX;current.lastY=event.clientY
    dropTarget(current)
    scrollWhileDragging(current)
  }
  function finish(event:PointerEvent<HTMLButtonElement>,drop:boolean){
    const current=gesture.current
    if(current?.id!==event.pointerId)return
    if(drop&&current.held){track(event);move(current.app,current.over)}
    stopLauncherGesture(current);gesture.current=null;setDrag(null)
  }
  const item=selected&&items.find(row=>row.id===selected.id&&row.type==='custom')
  return <div className={'phone-space phone-launcher'+(selected?'':' phone-launcher-home')}>
    {error&&<p role="alert">{error}</p>}
    {selected ? item?<div className="phone-open-widget" key={item.id}>{widget(person,item,onEvent)}</div>:<p role="status">这个互动组件已不可用。</p> : <>
      <div ref={launcherScroll} className="phone-launcher-scroll">
      <section className="phone-assistant-note" aria-label="助手状态">
        <span className="qj-avatar">{avatar}</span><div className="phone-assistant-identity"><strong>{name}</strong><AssistantEmotionBadge assistantId={person} variant="compact"/></div>
        <small className="phone-state">{online?'在线':'离线'}</small>
      </section>
      <span id="phone-launcher-keys" className="phone-launcher-sr">长按拖动排序，或使用 Alt 加方向键移动图标。</span>
      <span className="phone-launcher-sr" role="status">{announcement}</span>
      <div className="phone-icon-grid" aria-label="小手机应用">{ordered.map((app,index)=><div className="phone-icon-slot" key={app.id} data-phone-icon-slot={app.id}
        data-dragging={drag?.from===app.id||undefined} data-drop-target={drag?.over===app.id&&drag.from!==app.id||undefined}>
        <button type="button" className="phone-app-icon" aria-label={app.label} aria-describedby="phone-launcher-keys"
          onPointerDown={event=>start(event,app.id)} onPointerMove={track} onPointerUp={event=>finish(event,true)}
          onPointerCancel={event=>finish(event,false)} onLostPointerCapture={event=>finish(event,false)} onContextMenu={event=>event.preventDefault()}
          onKeyDown={event=>{
            const delta=({ArrowLeft:-1,ArrowRight:1,ArrowUp:-4,ArrowDown:4} as Record<string,number>)[event.key]
            if(!event.altKey||!delta)return
            event.preventDefault()
            const target=ordered[index+delta];if(target)move(app.id,target.id)
          }}
          onClick={event=>{if(quietClick.current&&event.detail>0){quietClick.current=false;return}app.open()}}><app.Icon size={24}/><small>{app.label}</small></button>
      </div>)}</div>
      {desktopBottom}
      </div>
      <nav className="phone-launcher-dock" aria-label="小手机固定应用">
        {dockApps.map(([id,label,Icon])=><button type="button" key={id} className="phone-app-icon" aria-label={label} onClick={()=>open(id)}><Icon size={24}/><small>{label}</small></button>)}
      </nav>
    </>}
  </div>
}
