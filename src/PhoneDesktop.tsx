import {IconArchive,IconBook,IconCalendar,IconChat,IconClock,IconFolder,IconGamepad,IconHeart,IconMoon,IconMusic,IconPhone,IconPhoto,IconSun} from './icons'
import {useEffect,useLayoutEffect,useRef,useState,type CSSProperties,type ReactNode,type PointerEvent} from 'react'
import {createPortal} from 'react-dom'
import {importPhoneLayout,serializePhoneLayoutForStorage,phoneLayoutKey,type WidgetItem} from './phoneGrid.mjs'
import {changePhoneWidget,phoneLauncherIds,type PhoneWidgetRequest} from './phoneWidgetIdentity.mjs'
import {defaultPhoneLayout,phoneWidgets} from './phoneWidgets/registry'
import type {WidgetBridge} from './phoneWidgetBridge.mjs'
import {confirmDialog} from './uiDialog'
import {desktopItemKey,desktopOrderKey,desktopPlayers,orderDesktopItems,saveDesktopPlayers} from './phoneDesktopSharing.mjs'
import {readHeavyLocal,warmupIdbState,writeHeavyLocal} from './idbStateStore.mjs'
import {applyMiniPhoneOperation,enterSpace,MINI_PHONE_KEY,MINI_PHONE_UPDATED,normalizeMiniPhone,SPACE_IDS,type MiniPhoneState,type SpaceId} from './miniPhone.mjs'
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
  // 槽位按自己房间桌面从 1 数（不含日历/Dock/文件夹内应用），不可误改另一位。
  const state=readMiniPhoneState(assistants)
  const space=Object.values(state.spaces).find(row=>row.assistantId===owner)
  const inFolder=new Set((space?.items||[]).filter(item=>item.kind==='widget'&&item.folderId).map(item=>item.refId))
  const app=orderDesktopItems(listDesktopApps(assistants),readDesktopOrder())
    .filter(row=>row.owner===owner&&!inFolder.has(row.id))[slot-1]
  if(!app)throw Error('自己桌面上没有这个位置的应用')
  return app.id
}
// ── 小手机多空间状态（IndexedDB 大镜像层，强制 indexed） ──────────────
export function readMiniPhoneState(assistants:DesktopAssistant[]):MiniPhoneState{
  return normalizeMiniPhone(readHeavyLocal(MINI_PHONE_KEY),assistants)
}
export function saveMiniPhoneState(state:MiniPhoneState){
  void writeHeavyLocal(MINI_PHONE_KEY,JSON.stringify(state)).catch(()=>{})
  window.dispatchEvent(new CustomEvent(MINI_PHONE_UPDATED))
}
// 助手改了自己桌面（挂组件/桌面工具）后点亮对应侧签呼吸微光。
export function markMiniPhoneDesktopUpdated(assistants:DesktopAssistant[],person:string){
  const state=readMiniPhoneState(assistants)
  const space=Object.values(state.spaces).find(row=>row.assistantId===person)
  if(!space||space.id==='public')return
  space.hasUnreadUpdate=true
  space.lastUpdatedAt=new Date().toISOString()
  saveMiniPhoneState(state)
}
export function runMiniPhoneDesktopTool(assistants:DesktopAssistant[],person:string,args:Record<string,unknown>){
  const widgets=readPhoneLayout(person).filter(row=>!row.hidden&&row.type==='custom')
    .map(row=>({id:row.id,title:titleOf(row)}))
  const {state,result,changed}=applyMiniPhoneOperation(readMiniPhoneState(assistants),person,args,{widgets})
  if(changed)saveMiniPhoneState(state)
  return result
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
  assistants:DesktopAssistant[];selected:OpenPhoneApp|null;open:(app:PhoneBuiltin,owner?:string)=>void;onSelect:(app:OpenPhoneApp|null)=>void;onEvent?:WidgetBridge;desktopTop?:ReactNode;detailIcons?:boolean;sugarOwner?:string
}){
  const [,refresh]=useState(0)
  const [order,setOrder]=useState(readDesktopOrder),[error,setError]=useState('')
  const [choice,setChoice]=useState<{key:string;actor:string}|null>(null)
  const [mini,setMini]=useState<MiniPhoneState>(()=>readMiniPhoneState(assistants))
  const assistantsKey=assistants.map(row=>row.id).join('|')
  useEffect(()=>{
    const update=()=>{refresh(n=>n+1);setMini(readMiniPhoneState(assistants))}
    window.addEventListener(PHONE_LAYOUT_UPDATED,update)
    window.addEventListener(MINI_PHONE_UPDATED,update)
    window.addEventListener('storage',update)
    // IndexedDB 预热完成后状态才同步可读，补一次刷新避免首屏停在默认空间。
    void warmupIdbState().then(update).catch(()=>{})
    return()=>{window.removeEventListener(PHONE_LAYOUT_UPDATED,update)
      window.removeEventListener(MINI_PHONE_UPDATED,update);window.removeEventListener('storage',update)}
    // eslint-disable-next-line react-hooks/exhaustive-deps
  },[assistantsKey])
  const ordered=orderDesktopItems(listDesktopApps(assistants),order)
  const available=assistants.map(row=>row.id)
  const names=new Map(assistants.map(row=>[row.id,row.name]))
  const active=selected&&ordered.find(row=>row.owner===selected.owner&&row.id===selected.id)
  const players=active?desktopPlayers(localStorage,active.owner,active.id,available):[]
  const actor=active&&(choice?.key===active.key&&players.includes(choice.actor)?choice.actor:active.owner)
  const space=mini.spaces[mini.activeSpaceId]
  const owner=space.id==='public'?'':space.assistantId
  const ownApps=owner?ordered.filter(app=>app.owner===owner):[]
  const folderWidgetIds=new Set(space.items.filter(item=>item.kind==='widget'&&item.folderId).map(item=>item.refId))
  const topApps=ownApps.filter(app=>!folderWidgetIds.has(app.id))
  const topItems=space.items.filter(item=>!item.folderId&&item.kind!=='widget')
  const openFolder=mini.openFolderId?space.items.find(item=>item.id===mini.openFolderId&&item.kind==='folder'):undefined
  const scrollTops=useRef<Record<string,number>>({})
  const launcherScroll=useRef<HTMLDivElement>(null)
  // 索引签 portal 到外壳 .qj-preview：top 按整屏计且压过快捷栏把手可点；
  // 助手主题变量不在外壳层，挂载/切空间时把计算值抄到签上保持吸色一致。
  const rootRef=useRef<HTMLDivElement>(null)
  const [tabHost,setTabHost]=useState<{host:HTMLElement;vars:CSSProperties}|null>(null)
  useLayoutEffect(()=>{
    const root=rootRef.current,host=root?.closest<HTMLElement>('.qj-preview')
    if(!root||!host)return
    const cs=getComputedStyle(root),vars:Record<string,string>={}
    for(const name of ['--bg-page','--bg-surface','--text-primary','--text-secondary','--accent-color','--border-width']){
      const value=cs.getPropertyValue(name).trim()
      if(value)vars[name]=value
    }
    setTabHost({host,vars:vars as CSSProperties})
  },[mini.activeSpaceId])
  useLayoutEffect(()=>{
    if(launcherScroll.current)launcherScroll.current.scrollTop=scrollTops.current[mini.activeSpaceId]||0
  },[mini.activeSpaceId,selected])
  function switchSpace(spaceId:SpaceId){
    if(launcherScroll.current)scrollTops.current[mini.activeSpaceId]=launcherScroll.current.scrollTop
    onSelect(null);setChoice(null)
    const next=enterSpace(mini,spaceId)
    setMini(next);saveMiniPhoneState(next)
  }
  function setOpenFolder(id:string|null){
    const next={...mini,openFolderId:id}
    setMini(next);saveMiniPhoneState(next)
  }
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
  const appIcon=(app:DesktopApp,index:number,list:DesktopApp[])=>{
    const AppIcon=detailIcons?themedWidgetIcon(app.title):IconGamepad
    const shared=desktopPlayers(localStorage,app.owner,app.id,available).length>1
    return <div className="phone-icon-slot" key={app.key} data-phone-icon-slot={app.key}
      data-dragging={drag?.from===app.key||undefined} data-drop-target={drag?.over===app.key&&drag.from!==app.key||undefined}>
      <button type="button" className="phone-app-icon" aria-label={app.title} title={app.title} aria-describedby="phone-launcher-keys"
        onPointerDown={event=>start(event,app.key)} onPointerMove={track} onPointerUp={event=>finish(event,true)}
        onPointerCancel={event=>finish(event,false)} onLostPointerCapture={event=>finish(event,false)} onContextMenu={event=>event.preventDefault()}
        onKeyDown={event=>{
          const delta=({ArrowLeft:-1,ArrowRight:1,ArrowUp:-4,ArrowDown:4} as Record<string,number>)[event.key]
          if(!event.altKey||!delta)return
          event.preventDefault()
          const target=list[index+delta];if(target)move(app.key,target.key)
        }}
        onClick={event=>{if(quietClick.current&&event.detail>0){quietClick.current=false;return}setChoice(null);setOpenFolder(null);onSelect({owner:app.owner,id:app.id,title:app.title})}}>{detailIcons?<span className="phone-enamel-icon" aria-hidden="true"><AppIcon size={24}/></span>:<AppIcon size={24}/>}<small>{app.title}</small>
        {shared&&<small className="phone-app-owner">一起玩</small>}
      </button>
    </div>
  }
  const folderChildren=openFolder?space.items.filter(item=>item.folderId===openFolder.id):[]
  const canvasStyle:CSSProperties=space.id==='public'?{}:{
    background:space.themeBgColor,color:space.themeTextColor||undefined,
    ['--mini-space-bg' as string]:space.themeBgColor,
    ['--text-primary' as string]:space.themeTextColor||undefined,
    ['--text-secondary' as string]:space.themeTextColor||undefined,
    ['--muted' as string]:space.themeTextColor||undefined,
  }
  const spaceTabs=<nav className="mini-space-tabs" aria-label="小手机空间"
    data-folder-open={openFolder&&!selected||undefined} style={tabHost?.vars}>
    {SPACE_IDS.map(id=>{
      const row=mini.spaces[id as SpaceId]
      const isActive=mini.activeSpaceId===id
      return <button type="button" key={id} className={'mini-space-tab'+(isActive?' is-active':'')}
        data-space-tab={id} aria-pressed={isActive}
        aria-label={id==='public'?'公共客厅':'私人房间 '+row.tabLabel}
        style={{...(row.themeBgColor?{['--mini-tab-bg' as string]:row.themeBgColor}:{}),
          ...(row.themeTextColor?{color:row.themeTextColor}:{})} as CSSProperties}
        onClick={()=>switchSpace(id as SpaceId)}>
        <span aria-hidden="true">{row.tabLabel}</span>
        {row.hasUnreadUpdate&&!isActive&&<i className="mini-space-dot" aria-label="桌面有更新"/>}
      </button>
    })}
  </nav>
  return <div ref={rootRef} className="phone-space phone-launcher mini-phone">
    {error&&<p role="alert">{error}</p>}
    <div className="mini-phone-stage">
      <div key={mini.activeSpaceId} className={'mini-space-canvas'+(selected?'':' phone-launcher-home')}
        data-space={mini.activeSpaceId} style={canvasStyle}>
        {selected?.builtin==='sugar-jar'?<SugarJar key={selected.owner} owner={selected.owner} assistants={assistants}/>
        : selected ? active?<div className="phone-open-widget" key={active.key}>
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
        </div>:<p role="status">这个互动组件已不可用。</p>
        : space.id==='public' ? <>
          <div ref={launcherScroll} className="phone-launcher-scroll mini-space-scroll"
            onScroll={event=>{scrollTops.current[mini.activeSpaceId]=event.currentTarget.scrollTop}}>
            {desktopTop}
          </div>
        </> : <>
          <div ref={launcherScroll} className="phone-launcher-scroll mini-space-scroll"
            onScroll={event=>{scrollTops.current[mini.activeSpaceId]=event.currentTarget.scrollTop}}>
            {(space.wallpaperText||space.note)&&<div className="mini-space-wallpaper" aria-hidden="true">
              {space.wallpaperText&&<span>{space.wallpaperText}</span>}
              {space.note&&<small>{space.note}</small>}
            </div>}
            <span id="phone-launcher-keys" className="phone-launcher-sr">长按拖动排序，或使用 Alt 加方向键移动图标。</span>
            <span className="phone-launcher-sr" role="status">{announcement}</span>
            {topItems.length>0&&<div className="mini-space-items" aria-label="桌面便签与文件夹">
              {topItems.map(item=>item.kind==='folder'
                ?<button type="button" key={item.id} className="mini-space-folder" aria-label={'文件夹 '+item.title}
                    onClick={()=>setOpenFolder(item.id)}>
                    <span aria-hidden="true">{item.icon||'🗂'}</span><small>{item.title}</small>
                  </button>
                :<article key={item.id} className={'mini-space-note mini-space-note-'+item.size}>
                    {item.icon&&<span aria-hidden="true">{item.icon}</span>}
                    <strong>{item.title}</strong>{item.text&&<p>{item.text}</p>}
                  </article>)}
            </div>}
            <div className="phone-icon-grid" aria-label="小手机应用">
              {topApps.map((app,index)=>appIcon(app,index,topApps))}
              {sugarOwner&&sugarOwner===owner&&<div className="phone-icon-slot">
                <button type="button" className="phone-app-icon" aria-label="糖罐" onClick={()=>onSelect({owner:sugarOwner,id:'sugar-jar',title:'糖罐',builtin:'sugar-jar'})}>
                  {detailIcons?<span className="phone-enamel-icon" aria-hidden="true"><IconArchive size={24}/></span>:<IconArchive size={24}/>}<small>糖罐</small>
                </button>
              </div>}
            </div>
            {!topApps.length&&!topItems.length&&<p className="mini-space-empty">这间房还空着，等他自己布置。</p>}
          </div>
          <nav className="phone-launcher-dock" aria-label="小手机固定应用">
            {dockApps.map(([id,label,Icon])=><button type="button" key={id} className="phone-app-icon" aria-label={label} title={label} onClick={()=>open(id,owner)}><Icon size={24}/></button>)}
          </nav>
        </>}
        {openFolder&&!selected&&<div className="mini-folder-overlay" role="dialog" aria-label={'文件夹 '+openFolder.title}
          onClick={event=>{if(event.target===event.currentTarget)setOpenFolder(null)}}>
          <div className="mini-folder-panel">
            <header><strong>{openFolder.icon?openFolder.icon+' ':''}{openFolder.title}</strong>
              <button type="button" className="qj-action" aria-label="关闭文件夹" onClick={()=>setOpenFolder(null)}>关闭</button></header>
            {folderChildren.length?<div className="mini-folder-grid">
              {folderChildren.map(item=>{
                if(item.kind==='widget'){
                  const app=ownApps.find(row=>row.id===item.refId)
                  return app?<div key={item.id}>{appIcon(app,0,[app])}</div>
                    :<p key={item.id} role="status">应用已不可用</p>
                }
                return <article key={item.id} className="mini-space-note">
                  {item.icon&&<span aria-hidden="true">{item.icon}</span>}
                  <strong>{item.title}</strong>{item.text&&<p>{item.text}</p>}
                </article>
              })}
            </div>:<p>文件夹是空的。</p>}
          </div>
        </div>}
      </div>
    </div>
    {tabHost?createPortal(spaceTabs,tabHost.host):spaceTabs}
  </div>
}
