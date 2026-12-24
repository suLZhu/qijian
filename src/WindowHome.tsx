import {Capacitor} from '@capacitor/core'
import {useEffect,useRef,useState,type ReactNode,type PointerEvent, type MouseEvent} from 'react'
import {createPortal} from 'react-dom'
import {AssistantEmotionBadge} from './AssistantEmotionBadge'
import {IconArchive,IconClose,IconCopy,IconEdit,IconMore,IconPin,IconPinOff,IconPlus,IconChat,IconUser} from './icons'
import {chooseDialog} from './uiDialog'
import {useDialogLayer} from './useDialogLayer'
import {WindowScene} from './WindowScene'
import {PULSE_SURFACE_EVENT,readPulseSurface} from './pulseSurfaces.mjs'
import {currentHomePhrase} from './homePhrases.mjs'
import {stampAssignments,stampDay,stampKey,WINDOW_STAMP_KEY} from './windowStamps.mjs'
import {WindowStampArt,stampDateCorners} from './WindowStampArt'
import './WindowHome.css'
import {ClawCabinet,type HomeSceneTheme} from './HomeThemeScenes'
import {bootLog} from './bootLog.mjs'
import {ordinaryRestoreWriteError} from './restoreWriteGate.mjs'

type Session={id:string;title:string;at:string;lastChatAt:string;pinned:boolean;unread:boolean;excerpt?:string}
type WindowInfo={
  id:string;name:string;recent?:Session;currentId?:string;sessions:Session[];archived:Session[]
}
const CLAW_CAUGHT_KEY='qijian.pig-claw.caught.v1'
function readClawCaught():string[]{
  try{const value=JSON.parse(localStorage.getItem(CLAW_CAUGHT_KEY)||'[]');return Array.isArray(value)?value.filter((id):id is string=>typeof id==='string'):[]}catch{return []}
}

function readStampMotifs(){
  try{return JSON.parse(localStorage.getItem(WINDOW_STAMP_KEY)||'{}')}catch{return {}}
}
type HomeProps={
  windows:WindowInfo[]; scrapbook?:boolean; radio?:boolean; gingerbread?:boolean; sceneTheme?:HomeSceneTheme; windowArt?:Partial<Record<"record"|"flowers",string>>; clawArt?:{doll?:string;bonus?:string}; main:string; date?:Date; onPin:(owner:string)=>void
  onChat:(owner:string,session?:string)=>void; onProfile:(owner:string)=>void
  onCreate?:(owner:string)=>void
  onPinSession?:(owner:string,session:string)=>void
  onRename?: (session:string,title:string,owner:string)=>void
  onArchive?: (session:string,archive:boolean,owner:string)=>void
  onDelete?: (session:string,owner:string)=>void|Promise<void>
}

export function PaperPanel({title,onClose,children,sheet=false}:{title:string;onClose:()=>void;children:ReactNode;sheet?:boolean}){
  const dialog=useRef<HTMLElement>(null)
  useDialogLayer(dialog,onClose,{initialFocus:'.qj-paper-close',overlaySelector:'.qj-paper-overlay'})
  return createPortal(<div className={'qj-dialog-overlay qj-paper-overlay'+(sheet?' is-sheet':'')} onClick={event=>{
    if(event.target===event.currentTarget)onClose()
  }}>
    <section ref={dialog} className="qj-paper-dialog" role="dialog" aria-modal="true" aria-label={title} tabIndex={-1}>
      <header><strong>{title}</strong><button type="button" className="qj-icon qj-paper-close" aria-label="关闭" onClick={onClose}><IconClose size={16}/></button></header>
      <div className="qj-paper-body">{children}</div>
    </section>
  </div>,document.body)
}

export function windowMoment(date:Date){
  const hour=date.getHours()
  if(hour>=5&&hour<11)return {phase:'dawn',label:'清晨',state:'晨光落在窗边',quote:'窗边刚亮起来，慢慢开始今天吧。'}
  if(hour>=11&&hour<17)return {phase:'day',label:'午后',state:'日光正好',quote:'午后的光落进窗里，时间也慢了下来。'}
  if(hour>=17&&hour<21)return {phase:'dusk',label:'傍晚',state:'晚霞还在窗边',quote:'晚风吹过窗台的时候，刚好想起你。'}
  return {phase:'night',label:'深夜',state:'窗边留着一盏灯',quote:'夜里很安静，窗边还留着一点光。'}
}

function letterPreview(text:string|undefined){
  // Strip decoration in this plain-text excerpt only, never from stored chat.
  return text?.replace(/\*{2,}|_{2,}|~~|`{1,3}/g,'').trim()||'窗台上还没有新信。'
}

function sessionTime(iso:string,date:Date){
  const at=new Date(iso)
  if(!Number.isFinite(at.getTime()))return ''
  const time=at.toLocaleTimeString('zh-CN',{hour:'2-digit',minute:'2-digit',hour12:false})
  if(at.toDateString()===date.toDateString())return time
  const year=at.getFullYear()===date.getFullYear()?'':(String(at.getFullYear()).slice(-2)+'/')
  return year+(at.getMonth()+1)+'/'+at.getDate()+' '+time
}

export function WindowHome({scrapbook=false,radio=false,gingerbread=false,sceneTheme,windowArt,clawArt,windows,main,date:dateProp,onPin,onChat,onProfile,onCreate,onPinSession,onRename,onArchive,onDelete}:HomeProps){
  // The home clock lives here so its 15s tick never re-renders the shell.
  const [clock,setClock]=useState(()=>new Date())
  useEffect(()=>{
    if(dateProp)return
    const syncClock=()=>setClock(new Date())
    const timer=window.setInterval(()=>{if(!document.hidden)syncClock()},15000)
    // Android can suspend the interval in the background. Refresh phase as soon
    // as the app resumes, rather than briefly showing yesterday's window light.
    const onVisible=()=>{if(document.visibilityState==='visible')syncClock()}
    document.addEventListener('visibilitychange',onVisible)
    window.addEventListener('focus',syncClock)
    return ()=>{
      window.clearInterval(timer)
      document.removeEventListener('visibilitychange',onVisible)
      window.removeEventListener('focus',syncClock)
    }
  },[dateProp])
  const date=dateProp??clock
  const [clawCaught,setClawCaught]=useState(readClawCaught)
  const [clawNotice,setClawNotice]=useState('')
  const [clawBonus,setClawBonus]=useState(false)
  const [savedMotifs,setSavedMotifs]=useState<unknown>(readStampMotifs)
  const allKeys=windows.flatMap(owner=>[...owner.sessions,...owner.archived].map(row=>stampKey(owner.id,row.id)))
  const motifs=stampAssignments(savedMotifs,allKeys)
  const motifSnapshot=JSON.stringify(motifs)
  useEffect(()=>{
    if(motifSnapshot===JSON.stringify(savedMotifs))return
    try{if(!ordinaryRestoreWriteError(localStorage))localStorage.setItem(WINDOW_STAMP_KEY,motifSnapshot)}catch{/* Motifs still work without access to persistence. */}
    setSavedMotifs(motifs)
  },[motifSnapshot])
  const [panel,setPanel]=useState<{owner:string;kind:'options'|'archive'|'sessions'|'session';id?:string;direct?:boolean}|null>(null)
  const selected=windows.find(item=>item.id===panel?.owner)
  const activeSession=selected?.sessions.find(session=>session.id===panel?.id)
  const hold=useRef<{timer:number;x:number;y:number}|null>(null)
  const held=useRef(0)
  function cancelHold(){
    if(hold.current){window.clearTimeout(hold.current.timer);hold.current=null}
  }
  useEffect(()=>cancelHold,[])
  const pressHandlers=(id:string,session?:string)=>({
    onPointerDown(event:PointerEvent<HTMLButtonElement>){
      if(event.pointerType!=='touch'||!event.isPrimary)return
      cancelHold()
      const {clientX:x,clientY:y,currentTarget}=event
      hold.current={x,y,timer:window.setTimeout(()=>{
        held.current=performance.now()+750
        currentTarget.focus({preventScroll:true})
        setPanel(session?{owner:id,kind:'session',id:session,direct:true}:{owner:id,kind:'options'})
      },460)}
    },
    onPointerMove(event:PointerEvent<HTMLButtonElement>){
      if(hold.current&&Math.hypot(event.clientX-hold.current.x,event.clientY-hold.current.y)>10)cancelHold()
    },
    onPointerCancel:cancelHold,onPointerUp:cancelHold,onPointerLeave:cancelHold,
    onContextMenu(event:MouseEvent<HTMLButtonElement>){
      event.preventDefault();cancelHold()
      event.currentTarget.focus({preventScroll:true})
      setPanel(session?{owner:id,kind:'session',id:session,direct:true}:{owner:id,kind:'options'})
    },
  })
  const ordered=windows.slice().sort((a,b)=>Number(b.id===main)-Number(a.id===main))
  const close=()=>setPanel(null)
  const enter=(owner:string,session?:string)=>{
    if(performance.now()<held.current||panel){bootLog('enter-blocked',panel?'panel-open':'long-press');return}
    bootLog('enter-chat')
    close();onChat(owner,session)
  }
  const rename=async (owner:string,recent:Session,after:()=>void=close)=>{
    const value=await chooseDialog({title:'重命名会话',message:'',inputLabel:'会话名称',inputMode:'text',inputInitialValue:recent.title,inputMaxLength:80,confirmLabel:'保存'})
    if(typeof value==='string'&&value.trim()){onRename?.(recent.id,value.trim(),owner);after()}
  }
  const openOptions=(id:string)=>setPanel({owner:id,kind:'options'})
  const [,refreshPulse]=useState(0)
  useEffect(()=>{
    const refresh=()=>refreshPulse(n=>n+1)
    window.addEventListener(PULSE_SURFACE_EVENT,refresh);window.addEventListener('storage',refresh)
    return ()=>{window.removeEventListener(PULSE_SURFACE_EVENT,refresh);window.removeEventListener('storage',refresh)}
  },[])
  const clawTheme=sceneTheme==='pig-claw'
  const visible=clawTheme?ordered.filter(owner=>clawCaught.includes(owner.id)):ordered
  const collect=(ids:string[],bonus:boolean)=>{
    const caught=[...new Set([...clawCaught,...ids])]
    setClawCaught(caught)
    try{if(!ordinaryRestoreWriteError(localStorage))localStorage.setItem(CLAW_CAUGHT_KEY,JSON.stringify(caught))}catch{/* Still keep this visit's collection. */}
    const owner=windows.find(item=>item.id===ids[0])
    setClawBonus(bonus&&ids.length>1)
    setClawNotice(bonus&&ids.length>1?'抓到你啦！他俩一起掉出来啦。':owner?'抓到'+owner.name+'啦！':'抓到了！')
  }
  const moment=windowMoment(date)
  return <div className="qj-home" data-home-layout={sceneTheme??(gingerbread?'gingerbread':radio?'radio':scrapbook?'scrapbook':undefined)} data-window-phase={moment.phase} data-stable-paint={(Capacitor.getPlatform()==='android'||!globalThis.CSS?.supports('color','color-mix(in srgb, black, white)'))||undefined}>
    <div className="qj-home-people">
      {sceneTheme==='pig-claw'&&<div className="qj-claw-marquee" aria-hidden="true"><span>✧</span><strong>噗叽抓娃娃</strong><span>✧</span></div>}
      {clawTheme&&<>
        <ClawCabinet dollImage={clawArt?.doll} bonusImage={clawArt?.bonus} dolls={windows.map(({id,name})=>({id,name}))} caught={clawCaught} onCatch={collect}/>
        <div className="qj-claw-prize" data-bonus-result={clawBonus||undefined} data-empty={visible.length===0||undefined}><div className="qj-claw-hatch-lip"><i/>取物口<i/></div>
          <p role="status">{clawNotice||(!visible.length?'抓到娃娃后，这里就会出现它的聊天卡。':'点卡片，去聊天。')}</p>
        </div>
      </>}
      {visible.map(item=>{
        const primary=item.id===ordered[0]?.id
        const flowers=item.id!==windows[0]?.id
        const surface=readPulseSurface(item.id)
        const pulse=surface.status
        const radioIndex=String(windows.indexOf(item)+1).padStart(2,'0')
        const radioStatus=flowers?'沿晴空街道散步':'在紫藤站等车'
        const radioQuote=flowers?'雨刚停，地上还有一小块天空。':'下一班车还没来，长椅倒是晒暖了。'
        const quote=currentHomePhrase(surface.phrases,item.id,date.getTime())||pulse?.thought||
          (sceneTheme==='pig-claw'?(flowers?'给你留了颗柠檬糖。':'橘子汽水，冰好的。'):radio?radioQuote:(!flowers?moment.quote:'门外风起，\n花枝还留着晚光。'))
        return <article key={item.id} className={'qj-home-person'+(primary?' is-main':'')} data-radio-channel={radio?(flowers?'street':'studio'):undefined} data-window-ambience={pulse?.label?'authored':undefined}
          data-home-owner={item.id} onClickCapture={()=>bootLog('home-card-tap')}>
          <div className="qj-window-card">
            {radio&&<div className="radio-profile-band" aria-hidden="true">
              <span>RX-{radioIndex} <span className="radio-profile-band-divider">/</span> 助手档案</span>
              <span className="radio-profile-channel">{flowers?'晴空街区':'紫藤车站'}</span>
            </div>}
            <div className="qj-window-pane">
              {!sceneTheme&&(primary||scrapbook||radio||gingerbread)&&<div className="qj-window-scene" aria-hidden={!radio||undefined}>
                <WindowScene flowers={flowers} themeArt={windowArt?.[flowers?'flowers':'record']}/>
                {radio&&<>
                  <i className="radio-rain" aria-hidden="true"/><i className={flowers?'radio-ripple':'radio-meter'} aria-hidden="true"/>
                </>}
              </div>}
              <div className="qj-window-info">
                {!sceneTheme&&!primary&&!scrapbook&&!radio&&!gingerbread&&<div className="qj-home-avatar" aria-hidden="true"><WindowScene flowers={flowers} themeArt={windowArt?.[flowers?'flowers':'record']}/></div>}
                <div className="qj-window-identity">
                  <strong className={'qj-window-name'+(radio?' radio-profile-name':'')} title={item.name}>{item.name}</strong>
                  <div className="qj-window-state">{pulse?.label?<small className="phone-emotion-empty" role="status">{pulse.label}</small>:<AssistantEmotionBadge assistantId={item.id} fallback={sceneTheme==='pig-claw'?undefined:radio?radioStatus:flowers?'窗边养花':moment.state}/>}</div>
                </div>
                <button type="button" className="qj-home-chat-entry" aria-label={'打开'+item.name+'的会话'} onClick={()=>enter(item.id,item.recent?.id)} {...pressHandlers(item.id)}>
                  <span className="qj-home-person-info"><span>{quote}</span></span>
                </button>
                {radio&&<div className="radio-profile-signal" aria-hidden="true">CH {radioIndex}<i/></div>}
                <div className="qj-window-quick">
                  {onCreate&&<button type="button" className="qj-icon qj-window-add" aria-label={item.name+'：新建会话'} title="新建会话" onClick={()=>onCreate(item.id)}><IconPlus size={16}/></button>}
                  <button type="button" className="qj-icon qj-window-more" aria-label={item.name+'的窗口操作'} onClick={()=>openOptions(item.id)}><IconMore size={17}/></button>
                </div>
              </div>
            </div>
            <div className="qj-window-mail">
              <div className="qj-window-letter" data-empty={item.sessions.length===0||undefined} aria-label={item.name+'的会话邮票'}>
                <div className="qj-window-stamps" data-no-page-swipe="">
                  {item.sessions.map((session,stampIndex)=>{
                    const defaults=['sprig','record','wildflower','airplane','cottage','cats'] as const
                    const motif=motifs[stampKey(item.id,session.id)]||(radio?defaults[stampIndex%defaults.length]:'sprig')
                    const day=stampDay(session.lastChatAt)
                    const dateLabel=day?'最后聊天 '+day.dateTime:'暂无聊天日期'
                    return <button type="button" key={session.id} className="qj-window-stamp" data-stamp-motif={motif} data-date-corner={stampDateCorners[motif]} data-unread={session.unread||undefined}
                      aria-label={'打开会话 '+session.title+'，'+dateLabel+(session.unread?'，未读':'')} title={session.title+' · '+dateLabel}
                      onClick={()=>enter(item.id,session.id)} {...pressHandlers(item.id,session.id)}>
                      <span className="qj-window-stamp-art" aria-hidden="true">
                        <WindowStampArt motif={motif}/>
                      </span>
                      <span className="qj-window-stamp-title">{session.title}</span>
                      <span className="qj-window-stamp-date">{day?<time dateTime={day.dateTime}>{day.label}</time>:<span aria-hidden="true">·</span>}</span>
                    </button>
                  })}
                </div>
              </div>
              {(scrapbook||radio||gingerbread||item.archived.length>0)&&<button type="button" className="qj-window-tab" aria-label={item.name+'的窗后便签'}
                title={item.archived.length?'查看'+item.archived.length+'条归档会话':'查看归档会话'} onClick={()=>setPanel({owner:item.id,kind:'archive'})}>
                <span className="qj-window-tab-label" aria-hidden="true">{!scrapbook&&<IconCopy size={13}/>}{item.archived.length||''}</span>
              </button>}
            </div>
          </div>
        </article>
      })}
    </div>
    {selected&&panel?.kind==='options'&&<PaperPanel title={selected.name+' · 窗口操作'} onClose={close} sheet>
      <div className="qj-window-actions">
        <button type="button" className="qj-action" onClick={()=>setPanel({owner:selected.id,kind:'sessions'})}><IconChat size={16}/>查看会话</button>
        <button type="button" className="qj-action" onClick={()=>{close();onProfile(selected.id)}}><IconUser size={16}/>助手设置</button>
        <button className="qj-action" disabled={selected.id===main} onClick={()=>{onPin(selected.id);close()}}><IconPin size={16}/>设为主窗</button>
        {selected.recent&&onRename&&<button className="qj-action" onClick={()=>void rename(selected.id,selected.recent!)}><IconEdit size={16}/>重命名会话</button>}
        {selected.recent&&onArchive&&<button className="qj-action" onClick={()=>{onArchive(selected.recent!.id,true,selected.id);close()}}><IconArchive size={16}/>归档到窗后便签</button>}
        {selected.recent&&onDelete&&<button className="qj-action qj-window-danger" onClick={()=>{close();void onDelete(selected.recent!.id,selected.id)}}><IconClose size={16}/>删除会话</button>}
      </div>
    </PaperPanel>}
    {selected&&(panel?.kind==='sessions'||panel?.kind==='session')&&<PaperPanel key={panel.kind} title={selected.name+(activeSession?' · 会话操作':' · 会话')}
      onClose={activeSession&&!panel.direct?()=>setPanel({owner:selected.id,kind:'sessions'}):close}>
      {activeSession?<div className="qj-window-actions">
        <p className="qj-window-session-title">{activeSession.title}</p>
        <div className="qj-window-session-buttons">
          {onPinSession&&<button type="button" className="qj-icon" aria-label={activeSession.pinned?'取消置顶':'置顶'} title={activeSession.pinned?'取消置顶':'置顶'} aria-pressed={activeSession.pinned}
            onClick={()=>{onPinSession(selected.id,activeSession.id);setPanel({owner:selected.id,kind:'sessions'})}}>{activeSession.pinned?<IconPinOff size={16}/>:<IconPin size={16}/>}</button>}
          {onRename&&<button type="button" className="qj-icon" aria-label="重命名" title="重命名" onClick={()=>void rename(selected.id,activeSession,()=>setPanel({owner:selected.id,kind:'sessions'}))}><IconEdit size={16}/></button>}
          {onArchive&&<button type="button" className="qj-icon" aria-label="归档" title="归档" onClick={()=>{onArchive(activeSession.id,true,selected.id);setPanel({owner:selected.id,kind:'sessions'})}}><IconArchive size={16}/></button>}
          {onDelete&&<button type="button" className="qj-icon qj-window-danger" aria-label="删除" title="删除" onClick={()=>{setPanel({owner:selected.id,kind:'sessions'});void onDelete(activeSession.id,selected.id)}}><IconClose size={16}/></button>}
        </div>
      </div>:<div className="qj-window-session-list">
        {selected.sessions.map(session=><article key={session.id}>
          <button type="button" className="qj-window-session-entry" aria-current={selected.currentId===session.id?'page':undefined}
            onClick={()=>{close();onChat(selected.id,session.id)}}>
            <span>{session.title}</span>{session.pinned&&<span className="qj-window-session-pin" aria-label="已置顶" role="img"><IconPin size={12}/></span>}
            {session.at&&<time dateTime={session.at}>{sessionTime(session.at,date)}</time>}
          </button>
          <button type="button" className="qj-icon" aria-label={'会话操作 '+session.title} onClick={()=>setPanel({owner:selected.id,kind:'session',id:session.id})}><IconMore size={16}/></button>
        </article>)}
        {!selected.sessions.length&&<p>还没有会话。</p>}
        {selected.archived.length>0&&<button type="button" className="qj-action" onClick={()=>setPanel({owner:selected.id,kind:'archive'})}><IconArchive size={15}/>窗后便签</button>}
      </div>}
    </PaperPanel>}
    {selected&&panel?.kind==='archive'&&<PaperPanel title={selected.name+' · 窗后便签'} onClose={close}>
      <div className="qj-window-archives">
        {selected.archived.map(note=><article key={note.id}>
          <strong>{note.title}</strong>{note.excerpt&&<p>{letterPreview(note.excerpt)}</p>}
          {onArchive&&<button type="button" className="qj-action" onClick={()=>onArchive(note.id,false,selected.id)}>恢复会话</button>}
        </article>)}
        {!selected.archived.length&&<p role="status">暂无归档会话。</p>}
      </div>
    </PaperPanel>}
  </div>
}
