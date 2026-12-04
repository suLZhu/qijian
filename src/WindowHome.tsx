import {useEffect,useRef,useState,type ReactNode,type PointerEvent, type MouseEvent} from 'react'
import {createPortal} from 'react-dom'
import {AssistantEmotionBadge} from './AssistantEmotionBadge'
import {IconArchive,IconClose,IconEdit,IconMail,IconMore,IconPin} from './icons'
import {chooseDialog} from './uiDialog'
import {useDialogLayer} from './useDialogLayer'
import './WindowHome.css'

type Session={id:string;title:string;excerpt:string}
type WindowInfo={
  id:string;name:string;avatar:ReactNode;recent?:Session;archived:Session[];unread:boolean
}
type HomeProps={
  windows:WindowInfo[]; main:string; onPin:(owner:string)=>void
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

export function WindowHome({windows,main,onPin,onChat,onProfile,onRename,onArchive,onDelete}:HomeProps){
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
  return <div className="qj-home">
    <div className="qj-home-people">
      {ordered.map((item,index)=><article key={item.id} className={'qj-home-person'+(index===0?' is-main':'')}>
        {item.archived.length>0&&<button type="button" className="qj-window-tab" aria-label={item.name+'的窗后便签'} onClick={()=>setPanel({owner:item.id,kind:'archive'})}>
          便签 <span>{item.archived.length}</span>
        </button>}
        <div className="qj-window-card">
          <div className="qj-window-pane">
            <button type="button" className="qj-home-chat-entry" onClick={()=>enter(item.id,item.recent?.id)} {...pressHandlers(item.id)}>
              <span className="qj-home-person-info"><b>{item.name}</b><small>{item.recent?.excerpt||'还没有互动'}</small></span>
            </button>
            <button type="button" className="qj-home-avatar qj-profile-avatar" aria-label={'查看'+item.name+'的资料'} onClick={()=>onProfile(item.id)}>{item.avatar}</button>
            <AssistantEmotionBadge assistantId={item.id} fallback={index===0?'主窗':'副窗'}/>
            <button type="button" className="qj-icon qj-window-more" aria-label={item.name+'的窗口操作'} onClick={()=>openOptions(item.id)}><IconMore size={17}/></button>
          </div>
          <button type="button" className="qj-window-letter" data-unread={item.unread||undefined} aria-label={'打开'+item.name+'的'+(item.unread?'未读':'')+'信笺'} onClick={()=>enter(item.id,item.recent?.id)}
            {...pressHandlers(item.id)}>
            <IconMail size={15}/><span>{item.recent?.excerpt||'窗台还没有信笺'}</span>
          </button>
        </div>
      </article>)}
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
          <strong>{note.title}</strong>{note.excerpt&&<p>{note.excerpt}</p>}
          {onArchive&&<button type="button" className="qj-action" onClick={()=>onArchive(note.id,false,selected.id)}>恢复会话</button>}
        </article>)}
        {!selected.archived.length&&<p role="status">没有归档会话了。</p>}
      </div>
    </PaperPanel>}
  </div>
}
