import {useEffect,useRef,useState,type ReactNode,type PointerEvent, type MouseEvent} from 'react'
import {createPortal} from 'react-dom'
import {AssistantEmotionBadge} from './AssistantEmotionBadge'
import {IconArchive,IconClose,IconCopy,IconEdit,IconMore,IconPin,IconUser} from './icons'
import {chooseDialog} from './uiDialog'
import {useDialogLayer} from './useDialogLayer'
import {WindowScene} from './WindowScene'
import './WindowHome.css'

type Session={id:string;title:string;excerpt:string}
type WindowInfo={
  id:string;name:string;recent?:Session;archived:Session[];unread:boolean
}
type HomeProps={
  windows:WindowInfo[]; main:string; date:Date; onPin:(owner:string)=>void
  onChat:(owner:string,session?:string)=>void; onProfile:(owner:string)=>void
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

export function WindowHome({windows,main,date,onPin,onChat,onProfile,onRename,onArchive,onDelete}:HomeProps){
  const [panel,setPanel]=useState<{owner:string;kind:'options'|'archive'}|null>(null)
  const selected=windows.find(item=>item.id===panel?.owner)
  const hold=useRef<{timer:number;x:number;y:number}|null>(null)
  const held=useRef(0)
  function cancelHold(){
    if(hold.current){window.clearTimeout(hold.current.timer);hold.current=null}
  }
  useEffect(()=>cancelHold,[])
  const pressHandlers=(id:string)=>({
    onPointerDown(event:PointerEvent<HTMLButtonElement>){
      if(event.pointerType!=='touch'||!event.isPrimary)return
      cancelHold()
      const {clientX:x,clientY:y,currentTarget}=event
      hold.current={x,y,timer:window.setTimeout(()=>{
        held.current=performance.now()+750
        currentTarget.focus({preventScroll:true})
        setPanel({owner:id,kind:'options'})
      },460)}
    },
    onPointerMove(event:PointerEvent<HTMLButtonElement>){
      if(hold.current&&Math.hypot(event.clientX-hold.current.x,event.clientY-hold.current.y)>10)cancelHold()
    },
    onPointerCancel:cancelHold,onPointerUp:cancelHold,onPointerLeave:cancelHold,
    onContextMenu(event:MouseEvent<HTMLButtonElement>){
      event.preventDefault();cancelHold()
      event.currentTarget.focus({preventScroll:true})
      setPanel({owner:id,kind:'options'})
    },
  })
  const ordered=windows.slice().sort((a,b)=>Number(b.id===main)-Number(a.id===main))
  const close=()=>setPanel(null)
  const enter=(owner:string,session?:string)=>{if(performance.now()<held.current||panel)return;close();onChat(owner,session)}
  const rename=async (owner:string,recent:Session)=>{
    const value=await chooseDialog({title:'重命名会话',message:'',inputLabel:'会话名称',inputInitialValue:recent.title,inputMaxLength:80,confirmLabel:'保存'})
    if(typeof value==='string'&&value.trim()){onRename?.(recent.id,value.trim(),owner);close()}
  }
  const openOptions=(id:string)=>setPanel({owner:id,kind:'options'})
  const moment=windowMoment(date)
  return <div className="qj-home" data-window-phase={moment.phase}>
    <div className="qj-home-people">
      {ordered.map((item,index)=>{
        const primary=index===0
        const flowers=item.id!==windows[0]?.id
        const quote=!flowers?moment.quote:'门外风起，\n花枝还留着晚光。'
        return <article key={item.id} className={'qj-home-person'+(primary?' is-main':'')}>
          <div className="qj-window-card">
            <div className="qj-window-pane">
              {primary&&<div className="qj-window-scene" aria-hidden="true">
                <WindowScene flowers={flowers}/>
              </div>}
              <div className="qj-window-info">
                <button type="button" className="qj-home-avatar qj-profile-avatar" aria-label={'查看'+item.name+'的资料'} onClick={()=>onProfile(item.id)}>{primary?<IconUser size={15}/>:<WindowScene flowers={flowers}/>}</button>
                <div className="qj-window-state"><AssistantEmotionBadge assistantId={item.id} fallback={flowers?'窗边养花':moment.state}/></div>
                <button type="button" className="qj-home-chat-entry" aria-label={'打开'+item.name+'的会话'} onClick={()=>enter(item.id,item.recent?.id)} {...pressHandlers(item.id)}>
                  <span className="qj-home-person-info"><b className="qj-window-sr">{item.name}</b><span>{quote}</span></span>
                </button>
                <button type="button" className="qj-icon qj-window-more" aria-label={item.name+'的窗口操作'} onClick={()=>openOptions(item.id)}><IconMore size={17}/></button>
              </div>
            </div>
            <div className="qj-window-mail">
              <button type="button" className="qj-window-letter" data-unread={item.unread||undefined} aria-label={'打开'+item.name+'的'+(item.unread?'未读':'')+'信笺'} onClick={()=>enter(item.id,item.recent?.id)}
                {...pressHandlers(item.id)}>
                <strong>{item.name}</strong><small>{letterPreview(item.recent?.excerpt)}</small>
              </button>
              {item.archived.length>0&&<button type="button" className="qj-window-tab" aria-label={item.name+'的窗后便签'}
                title={'查看'+item.archived.length+'条归档会话'} onClick={()=>setPanel({owner:item.id,kind:'archive'})}>
                <span className="qj-window-tab-label" aria-hidden="true"><IconCopy size={13}/>{item.archived.length}</span>
              </button>}
            </div>
          </div>
        </article>
      })}
    </div>
    {selected&&panel?.kind==='options'&&<PaperPanel title={selected.name+' · 窗口操作'} onClose={close} sheet>
      <div className="qj-window-actions">
        <button className="qj-action" disabled={selected.id===main} onClick={()=>{onPin(selected.id);close()}}><IconPin size={16}/>设为主窗</button>
        {selected.recent&&onRename&&<button className="qj-action" onClick={()=>void rename(selected.id,selected.recent!)}><IconEdit size={16}/>重命名会话</button>}
        {selected.recent&&onArchive&&<button className="qj-action" onClick={()=>{onArchive(selected.recent!.id,true,selected.id);close()}}><IconArchive size={16}/>归档到窗后便签</button>}
        {selected.recent&&onDelete&&<button className="qj-action qj-window-danger" onClick={()=>{close();void onDelete(selected.recent!.id,selected.id)}}><IconClose size={16}/>删除会话</button>}
      </div>
    </PaperPanel>}
    {selected&&panel?.kind==='archive'&&<PaperPanel title={selected.name+' · 窗后便签'} onClose={close}>
      <div className="qj-window-archives">
        {selected.archived.map(note=><article key={note.id}>
          <strong>{note.title}</strong>{note.excerpt&&<p>{letterPreview(note.excerpt)}</p>}
          {onArchive&&<button type="button" className="qj-action" onClick={()=>onArchive(note.id,false,selected.id)}>恢复会话</button>}
        </article>)}
        {!selected.archived.length&&<p role="status">没有归档会话了。</p>}
      </div>
    </PaperPanel>}
  </div>
}
