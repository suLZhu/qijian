import {useEffect,useState} from 'react'
import {importPhoneLayout,phoneLayoutJSON,phoneLayoutKey,type WidgetItem} from './phoneGrid.mjs'
import {defaultPhoneLayout,phoneWidgets} from './phoneWidgets/registry'
import {readWidgetContext} from './widgetContext.mjs'
import {pushBackHandler} from './backStack.mjs'
import './PhoneSpace.css'

export const PHONE_LAYOUT_UPDATED='qijian:phone-layout-updated'
export function readPhoneLayout(person:string){
  const raw=localStorage.getItem(phoneLayoutKey(person));return raw?importPhoneLayout(raw,[],phoneWidgets):defaultPhoneLayout
}
export function mountPhoneWidget(person:string,title:string,config:unknown){
  const items=readPhoneLayout(person)
  if(items.length>=48)throw Error('桌面已满')
  const id=crypto.randomUUID()
  const next=importPhoneLayout(phoneLayoutJSON([...items,{id,type:'custom',size:'2×2',x:0,y:0,hidden:false,state:{title,config}}]),[],phoneWidgets)
  localStorage.setItem(phoneLayoutKey(person),phoneLayoutJSON(next))
  window.dispatchEvent(new CustomEvent(PHONE_LAYOUT_UPDATED,{detail:person}))
  return id
}
export function ChatWidget({person,id}:{person:string;id:string}){
 let item:WidgetItem|undefined;try{item=readPhoneLayout(person).find(row=>row.id===id&&row.type==='custom')}catch{/* preserve unreadable layout */}
 return item?<details className="chat-widget"><summary>{String(item.state.title||'互动游戏')}</summary><div className="chat-widget-body">{phoneWidgets.custom.render?.({person,id,state:item.state,open:()=>{},setState:()=>{}})}</div></details>:<span>互动组件不可用</span>
}
export function PhoneDesktop({person,open}:{person:string;open:(tab:'river'|'dream'|'album')=>void}){
  const [items,setItems]=useState(()=>{try{return readPhoneLayout(person)}catch{return defaultPhoneLayout}})
  const [editing,setEditing]=useState(false),[selected,setSelected]=useState<string|null>(null),[error,setError]=useState('')
  const [data,setData]=useState<Awaited<ReturnType<typeof readWidgetContext>>|null>(null)
  useEffect(()=>{const refresh=(e:Event)=>{if((e as CustomEvent).detail===person)setItems(readPhoneLayout(person))};window.addEventListener(PHONE_LAYOUT_UPDATED,refresh);return()=>window.removeEventListener(PHONE_LAYOUT_UPDATED,refresh)},[person])
  useEffect(()=>{let active=true;void readWidgetContext(person).then(v=>{if(active)setData(v)}).catch(()=>{});return()=>{active=false}},[person,selected])
  useEffect(()=>selected?pushBackHandler(()=>{setSelected(null);return true}):undefined,[selected])
  const visible=items.filter(item=>!item.hidden)
  const label=(item:WidgetItem)=>String(item.state.title||phoneWidgets[item.type].label)
  function move(id:string,delta:number){
    const index=visible.findIndex(row=>row.id===id),other=visible[index+delta]
    if(!other)return
    const next=[...items],a=next.findIndex(row=>row.id===id),b=next.findIndex(row=>row.id===other.id)
    ;[next[a],next[b]]=[next[b],next[a]]
    try{localStorage.setItem(phoneLayoutKey(person),phoneLayoutJSON(next));setItems(next);setError('')}catch{setError('桌面保存失败')}
  }
  const item=visible.find(row=>row.id===selected)
  return <div className="phone-space">
    <div className="phone-tools"><button type="button" onClick={()=>{if(item)setSelected(null);else setEditing(!editing)}}>{item?'返回桌面':editing?'完成':'整理'}</button>{item&&<span>{label(item)}</span>}</div>
    {error&&<p role="alert">{error}</p>}
    {item?<div className="phone-open-widget">{phoneWidgets[item.type].render?.({person,id:item.id,note:data?.dream||undefined,photo:data?.album,open,state:item.state,setState:()=>{}})}</div>:<div className="phone-grid phone-icon-grid">{visible.map((row,index)=><div className="phone-icon-slot" key={row.id}><button type="button" className="phone-app-icon" aria-label={label(row)} onClick={()=>{if(editing)return;if(row.type==='memory')open('river');else if(row.type==='dream')open('dream');else if(row.type==='album')open('album');else setSelected(row.id)}}><svg viewBox="0 0 24 24" width="30" height="30" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true"><path d="M7 7h10c3 0 4 3 5 7s-1 6-4 3l-3-3H9l-3 3c-3 3-5 1-4-3s2-7 5-7Z"/><path d="M6 10v4M4 12h4M16 11h1M19 13h1"/></svg><small>{label(row)}</small></button>{editing&&<div className="phone-order"><button disabled={!index} aria-label="前移" onClick={()=>move(row.id,-1)}>‹</button><button disabled={index===visible.length-1} aria-label="后移" onClick={()=>move(row.id,1)}>›</button></div>}</div>)}</div>}
  </div>
}
