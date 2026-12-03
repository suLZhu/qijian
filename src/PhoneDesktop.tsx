import {IconBook,IconChat,IconBack,IconChevronRight,IconFlower,IconGamepad,IconMoon,IconPhone,IconPhoto,IconStar} from './icons'
import {useEffect,useRef,useState,type ReactNode} from 'react'
import {arrangePhoneLayout,importPhoneLayout,serializePhoneLayoutForStorage,phoneLayoutKey,type WidgetItem} from './phoneGrid.mjs'
import {defaultPhoneLayout,phoneWidgets} from './phoneWidgets/registry'
import type {WidgetBridge} from './phoneWidgetBridge.mjs'
import {AssistantEmotionBadge} from './AssistantEmotionBadge'
import './PhoneSpace.css'

export const PHONE_LAYOUT_UPDATED='qijian:phone-layout-updated'
export function readPhoneLayout(person:string){
  const raw=localStorage.getItem(phoneLayoutKey(person));return raw?importPhoneLayout(raw,[],phoneWidgets):defaultPhoneLayout
}
export function mountPhoneWidget(person:string,title:string,config:unknown,game?:'gomoku'){
  const items=readPhoneLayout(person)
  if(items.length>=48)throw Error('桌面已满')
  const id=crypto.randomUUID()
  const next=arrangePhoneLayout([...items,{id,type:'custom',size:'2×2',x:0,y:0,hidden:false,state:{title,config,game}}],phoneWidgets)
  localStorage.setItem(phoneLayoutKey(person),serializePhoneLayoutForStorage(next))
  window.dispatchEvent(new CustomEvent(PHONE_LAYOUT_UPDATED,{detail:person}))
  return id
}
function usePhoneLayout(person:string){
  const read=()=>{try{return readPhoneLayout(person)}catch{return defaultPhoneLayout}}
  const [items,setItems]=useState(read)
  useEffect(()=>{
    const update=()=>setItems(read())
    const refresh=(e:Event)=>{if((e as CustomEvent).detail===person)update()}
    window.addEventListener(PHONE_LAYOUT_UPDATED,refresh)
    update()
    return()=>window.removeEventListener(PHONE_LAYOUT_UPDATED,refresh)
  },[person])
  return items
}
const titleOf=(item:WidgetItem)=>String(item.state.title||phoneWidgets[item.type].label)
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
  ['stars','记忆星空',IconStar],['garden','记忆花园',IconFlower],['diary','记忆日记',IconBook],
  ['dream','夜梦回响',IconMoon],['album','私人相册',IconPhoto],['messages','信息',IconChat],['phone-call','电话',IconPhone],
] as const
export type PhoneBuiltin=(typeof builtinApps)[number][0]
export type OpenPhoneApp={id:string;title:string}
const orderKey=(person:string)=>phoneLayoutKey(person)+'.launcherOrder'
function readOrder(person:string):string[]{
  try{const value:unknown=JSON.parse(localStorage.getItem(orderKey(person))||'[]');return Array.isArray(value)?value.filter((id):id is string=>typeof id==='string'):[]}catch{return []}
}
export function PhoneDesktop({person,name,avatar,online,selected,editing,open,onSelect,onEvent}:{
  person:string;name:string;avatar:ReactNode;online:boolean;selected:OpenPhoneApp|null;editing:boolean;open:(app:PhoneBuiltin)=>void;onSelect:(app:OpenPhoneApp)=>void;onEvent?:WidgetBridge
}){
  const items=usePhoneLayout(person)
  const [order,setOrder]=useState(()=>readOrder(person)),[error,setError]=useState('')
  const apps=[...builtinApps.map(([id,label,Icon])=>({id:'builtin:'+id,label,Icon,open:()=>open(id)})),
    ...items.filter(row=>!row.hidden&&row.type==='custom').map(row=>({id:row.id,label:titleOf(row),Icon:IconGamepad,open:()=>onSelect({id:row.id,title:titleOf(row)})}))]
  const ordered=apps.slice().sort((a,b)=>{
    const i=order.indexOf(a.id),j=order.indexOf(b.id)
    return (i<0?Number.MAX_SAFE_INTEGER:i)-(j<0?Number.MAX_SAFE_INTEGER:j)
  })
  function move(index:number,delta:number){
    const to=index+delta
    if(to<0||to>=ordered.length)return
    const ids=ordered.map(row=>row.id)
    ;[ids[index],ids[to]]=[ids[to],ids[index]]
    try{localStorage.setItem(orderKey(person),JSON.stringify(ids));setOrder(ids);setError('')}catch{setError('桌面排序保存失败')}
  }
  const item=selected&&items.find(row=>row.id===selected.id&&row.type==='custom')
  return <div className="phone-space phone-launcher">
    {error&&<p role="alert">{error}</p>}
    {selected ? item?<div className="phone-open-widget" key={item.id}>{widget(person,item,onEvent)}</div>:<p role="status">这个互动组件已不可用。</p> : <>
      <section className="phone-assistant-note" aria-label="助手状态">
        <span className="qj-avatar">{avatar}</span><div><strong>{name}</strong><AssistantEmotionBadge assistantId={person} fallback="今天还没留下心情"/></div>
        <small className="phone-state">{online?'在线':'离线'}</small>
      </section>
      <div className="phone-icon-grid" aria-label="小手机应用">{ordered.map((app,index)=><div className="phone-icon-slot" key={app.id}>
        <button type="button" className="phone-app-icon" aria-label={app.label} disabled={editing} onClick={app.open}><app.Icon size={24}/><small>{app.label}</small></button>
        {editing&&<div className="phone-order"><button type="button" disabled={!index} aria-label={app.label+'前移'} onClick={()=>move(index,-1)}><IconBack size={14}/></button><button type="button" disabled={index===ordered.length-1} aria-label={app.label+'后移'} onClick={()=>move(index,1)}><IconChevronRight size={14}/></button></div>}
      </div>)}</div>
    </>}
  </div>
}
