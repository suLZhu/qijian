import {IconArchive,IconBook,IconCalendar,IconChat,IconClock,IconFolder,IconGamepad,IconHeart,IconMoon,IconMusic,IconPhone,IconPhoto,IconSun} from './icons'
import {useEffect,useRef,useState,type ReactNode,type PointerEvent} from 'react'
import {importPhoneLayout,serializePhoneLayoutForStorage,phoneLayoutKey,type WidgetItem} from './phoneGrid.mjs'
import {changePhoneWidget,phoneLauncherIds,type PhoneWidgetRequest} from './phoneWidgetIdentity.mjs'
import {defaultPhoneLayout,phoneWidgets} from './phoneWidgets/registry'
import type {WidgetBridge} from './phoneWidgetBridge.mjs'
import {confirmDialog} from './uiDialog'
import {desktopItemKey,desktopOrderKey,desktopPlayers,orderDesktopItems,saveDesktopPlayers} from './phoneDesktopSharing.mjs'
import {readHeavyLocal,writeHeavyLocal} from './idbStateStore.mjs'
import './PhoneSpace.css'
import {SugarJar} from './SugarJar'

export const PHONE_LAYOUT_UPDATED='qijian:phone-layout-updated'
export function readPhoneLayout(person:string){
  // 小手机自定义桌面超阈值时 spill 进 IndexedDB，预热缓存同步可读。
  const raw=readHeavyLocal(phoneLayoutKey(person));return raw?importPhoneLayout(raw,[],phoneWidgets):defaultPhoneLayout
}
export function mountPhoneWidget(person:string,request:PhoneWidgetRequest,config?:unknown,game?:'gomoku'){
  const items=readPhoneLayout(person)
  const result=changePhoneWidget(items,readOrder(person),request,config,game,phoneWidgets)
  void writeHeavyLocal(phoneLayoutKey(person),serializePhoneLayoutForStorage(result.items)).catch(()=>{})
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
const dockApps=[
  ['messages','聊天',IconChat],['phone-call','通话',IconPhone],
  ['memory','记忆回廊',IconBook],['dream','夜梦回响',IconMoon],['album','私人相册',IconPhoto],
] as const
export type PhoneBuiltin=(typeof dockApps)[number][0]
export type OpenPhoneApp={owner:string;id:string;title:string;builtin?:'sugar-jar'}
type DesktopAssistant={id:string;name:string}
type DesktopApp=OpenPhoneApp&{key:string;ownerName:string;item:WidgetItem}
type LauncherGesture={id:number;app:string;x:number;y:number;lastX:number;lastY:number;scrollTop:number;over:string;held:boolean;timer:number;frame?:number}
function stopLauncherGesture(current:LauncherGesture){
  window.clearTimeout(current.timer)
  if(current.frame!==undefined){window.cancelAnimationFrame(current.frame);current.frame=undefined}
}
const orderKey=(person:string)=>phoneLayoutKey(person)+'.launcherOrder'
function readOrder(person:string):string[]{
  try{const value:unknown=JSON.parse(localStorage.getItem(orderKey(person))||'[]');return Array.isArray(value)?[...new Set(value.filter((id):id is string=>typeof id==='string').map(id=>/^builtin:(stars|garden|diary)$/.test(id)?'builtin:memory':id))]:[]}catch{return []}
}
function readDesktopOrder():string[]{
  try{const value:unknown=JSON.parse(localStorage.getItem(desktopOrderKey)||'[]');return Array.isArray(value)?value.filter((key):key is string=>typeof key==='string'):[]}catch{return []}
}
function listDesktopApps(assistants:DesktopAssistant[]){
  return assistants.flatMap(({id:owner,name:ownerName})=>{
    try{
      const items=readPhoneLayout(owner)
      const rows=new Map(items.filter(row=>!row.hidden&&row.type==='custom').map(row=>[row.id,row]))
      return phoneLauncherIds(items,readOrder(owner)).flatMap(id=>{
        const item=rows.get(id)
        return item?[{key:desktopItemKey(owner,id),owner,id,ownerName,item,title:titleOf(item)}]:[]
      })
    }catch{return []}
  })
}
export function resolveDesktopSlot(assistants:DesktopAssistant[],owner:string,slot:unknown){
  if(typeof slot!=='number'||!Number.isSafeInteger(slot)||slot<1)throw Error('桌面位置需为从 1 开始的编号')
  const app=orderDesktopItems(listDesktopApps(assistants),readDesktopOrder())[slot-1]
  if(!app||app.owner!==owner)throw Error('这个桌面位置不是当前助手的应用，不可修改')
  return app.id
}
function themedWidgetIcon(title:string){
  if(/日历|日期|节日/.test(title))return IconCalendar
  if(/天气|温度/.test(title))return IconSun
  if(/闹钟|计时|提醒/.test(title))return IconClock
  if(/相册|照片/.test(title))return IconPhoto
  if(/电台|音乐|歌单/.test(title))return IconMusic
  if(/笔记|便签|日记|阅读/.test(title))return IconBook
  if(/收藏|心情/.test(title))return IconHeart
  if(/文件|清单/.test(title))return IconFolder
  return IconGamepad
}
export function PhoneDesktop({assistants,selected,open,onSelect,onEvent,desktopTop,detailIcons=false,sugarOwner}:{
  assistants:DesktopAssistant[];selected:OpenPhoneApp|null;open:(app:PhoneBuiltin)=>void;onSelect:(app:OpenPhoneApp)=>void;onEvent?:WidgetBridge;desktopTop?:ReactNode;detailIcons?:boolean;sugarOwner?:string
}){
  const [,refresh]=useState(0)
  const [order,setOrder]=useState(readDesktopOrder),[error,setError]=useState('')
  const [choice,setChoice]=useState<{key:string;actor:string}|null>(null)
  useEffect(()=>{
    const update=()=>refresh(n=>n+1)
    window.addEventListener(PHONE_LAYOUT_UPDATED,update)
    window.addEventListener('storage',update)
    return()=>{window.removeEventListener(PHONE_LAYOUT_UPDATED,update);window.removeEventListener('storage',update)}
  },[])
  const ordered=orderDesktopItems(listDesktopApps(assistants),order)
  const available=assistants.map(row=>row.id)
  const names=new Map(assistants.map(row=>[row.id,row.name]))
  const active=selected&&ordered.find(row=>row.owner===selected.owner&&row.id===selected.id)
  const players=active?desktopPlayers(localStorage,active.owner,active.id,available):[]
  const actor=active&&(choice?.key===active.key&&players.includes(choice.actor)?choice.actor:active.owner)
  async function toggleAudience(app:DesktopApp,shared:boolean){
    if(shared&&!await confirmDialog({title:'让两位助手一起玩？',message:'只会共享这个应用的进度与互动，不会合并聊天、记忆或私人相册。',confirmLabel:'允许一起玩'}))return
    try{
      saveDesktopPlayers(localStorage,app.owner,app.id,available,shared)
      refresh(n=>n+1);setError('')
    }catch{setError('没有保存应用的共享设置')}
  }
  const bridge:WidgetBridge|undefined=onEvent&&active&&actor?(async(event,signal)=>{
    if(event.person!==active.owner||event.widgetId!==active.id)return null
    const allowed=()=>desktopPlayers(localStorage,active.owner,active.id,available).includes(actor)
    if(!allowed())return null
    const result=await onEvent({...event,actor},signal)
    return allowed()?result:null
  }):undefined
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
    const ids=ordered.map(row=>row.key)
    const index=ids.indexOf(from),next=ids.indexOf(to)
    if(index<0||next<0||index===next)return
    ids.splice(index,1);ids.splice(next,0,from)
    try{
      localStorage.setItem(desktopOrderKey,JSON.stringify(ids))
      setOrder(ids);setError('');setAnnouncement(ordered[index].title+'已移至第 '+(next+1)+' 位')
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
  return <div className={'phone-space phone-launcher'+(selected?'':' phone-launcher-home')}>
    {error&&<p role="alert">{error}</p>}
    {selected?.builtin==='sugar-jar'?<SugarJar key={selected.owner} owner={selected.owner} assistants={assistants}/> : selected ? active?<div className="phone-open-widget" key={active.key}>
      <div className="phone-widget-audience">
        {players.length>1?<div role="group" aria-label="选择一起玩的助手">
          {players.map(id=><button type="button" className="qj-action" key={id} aria-pressed={actor===id}
            onClick={()=>setChoice({key:active.key,actor:id})}>{names.get(id)}</button>)}
        </div>:<small>{active.ownerName}的应用</small>}
        {(players.length>1||available.length===2)&&<button type="button" className="qj-action" onClick={()=>void toggleAudience(active,players.length===1)}>
          {players.length>1?'取消共享':'允许一起玩'}
        </button>}
      </div>
      {widget(active.owner,active.item,bridge)}
    </div>:<p role="status">这个互动组件已不可用。</p> : <>
      <div ref={launcherScroll} className="phone-launcher-scroll">
      {desktopTop}
      <span id="phone-launcher-keys" className="phone-launcher-sr">长按拖动排序，或使用 Alt 加方向键移动图标。</span>
      <span className="phone-launcher-sr" role="status">{announcement}</span>
      <div className="phone-icon-grid" aria-label="小手机应用">{ordered.map((app,index)=>{const AppIcon=detailIcons?themedWidgetIcon(app.title):IconGamepad;return <div className="phone-icon-slot" key={app.key} data-phone-icon-slot={app.key}
        data-dragging={drag?.from===app.key||undefined} data-drop-target={drag?.over===app.key&&drag.from!==app.key||undefined}>
        <button type="button" className="phone-app-icon" aria-label={app.title} title={app.ownerName+' · '+app.title} aria-describedby="phone-launcher-keys"
          onPointerDown={event=>start(event,app.key)} onPointerMove={track} onPointerUp={event=>finish(event,true)}
          onPointerCancel={event=>finish(event,false)} onLostPointerCapture={event=>finish(event,false)} onContextMenu={event=>event.preventDefault()}
          onKeyDown={event=>{
            const delta=({ArrowLeft:-1,ArrowRight:1,ArrowUp:-4,ArrowDown:4} as Record<string,number>)[event.key]
            if(!event.altKey||!delta)return
            event.preventDefault()
            const target=ordered[index+delta];if(target)move(app.key,target.key)
          }}
          onClick={event=>{if(quietClick.current&&event.detail>0){quietClick.current=false;return}setChoice(null);onSelect({owner:app.owner,id:app.id,title:app.title})}}>{detailIcons?<span className="phone-enamel-icon" aria-hidden="true"><AppIcon size={24}/></span>:<AppIcon size={24}/>}<small>{app.title}</small>
          <small className="phone-app-owner">{desktopPlayers(localStorage,app.owner,app.id,available).length>1?'一起玩':app.ownerName}</small>
        </button>
      </div>})}{sugarOwner&&<div className="phone-icon-slot">
        <button type="button" className="phone-app-icon" aria-label="糖罐" onClick={()=>onSelect({owner:sugarOwner,id:'sugar-jar',title:'糖罐',builtin:'sugar-jar'})}>
          {detailIcons?<span className="phone-enamel-icon" aria-hidden="true"><IconArchive size={24}/></span>:<IconArchive size={24}/>}<small>糖罐</small>
        </button>
      </div>}</div>
      </div>
      <nav className="phone-launcher-dock" aria-label="小手机固定应用">
        {dockApps.map(([id,label,Icon])=><button type="button" key={id} className="phone-app-icon" aria-label={label} title={label} onClick={()=>open(id)}><Icon size={24}/></button>)}
      </nav>
    </>}
  </div>
}
