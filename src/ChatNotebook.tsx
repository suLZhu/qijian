import {useEffect,useRef,useState} from 'react'
import {createPortal} from 'react-dom'
import {pushBackHandler} from './backStack.mjs'
import {IconBook,IconEdit,IconClose,IconPlus,IconPin,IconPinOff,IconTrash} from './icons'
import {ExpandableTextarea} from './ExpandableTextarea'
import {PaperFooterPrint} from './PaperHeaderPrint'
import {CHAT_NOTE_LENGTH,readChatNotes,removeChatNote,toggleChatNotePin,writeChatNote,type ChatNote} from './chatNotebook.mjs'
import './ChatNotebook.css'

export type InsertChatNote=(text:string)=>void
type Props={insert:InsertChatNote;beforeOpen:()=>void;panelHost:()=>HTMLElement|null}

export function ChatNotebookButton(props:Props){
  const [open,setOpen]=useState(false)
  const trigger=useRef<HTMLButtonElement>(null)
  const host=open?props.panelHost():null
  const close=()=>setOpen(false)
  useEffect(()=>{
    if(!host)return
    const unregister=pushBackHandler(()=>{setOpen(false);return true})
    const dismiss=(event:PointerEvent)=>{
      if(!(event.target instanceof Element)||host.contains(event.target)||trigger.current?.contains(event.target))return
      if(host.querySelector(".qj-notebook textarea"))return
      setOpen(false)
    }
    const escape=(event:KeyboardEvent)=>{
      if(event.key==='Escape'&&!event.isComposing){event.preventDefault();event.stopPropagation();setOpen(false);trigger.current?.focus({preventScroll:true})}
    }
    document.addEventListener('pointerdown',dismiss,true)
    host.addEventListener('keydown',escape)
    return ()=>{unregister();document.removeEventListener('pointerdown',dismiss,true);host.removeEventListener('keydown',escape)}
  },[host])
  return <>
    <button ref={trigger} type="button" className="qj-icon qj-notebook-trigger" aria-label="记事本" title="记事本"
      aria-expanded={open} onClick={()=>{
        if(open){close();return}
        if(document.activeElement instanceof HTMLTextAreaElement)document.activeElement.blur()
        props.beforeOpen();setOpen(true)
      }}><IconBook size={18}/></button>
    {host&&createPortal(<ChatNotebook {...props} close={close}/>,host)}
  </>
}

function ChatNotebook({insert,close}:Props&{close:()=>void}){
  const [initial]=useState(()=>{
    try{return {rows:readChatNotes(localStorage),error:''}}
    catch{return {rows:[],error:'暂时无法读取记事本，原内容未改动。'}}
  })
  const [notes,setNotes]=useState(initial.rows)
  const [error,setError]=useState(initial.error)
  const [edit,setEdit]=useState<{id?:string;text:string;pinned?:boolean}|null>(null)
  const [deleting,setDeleting]=useState<ChatNote|null>(null)
  function change(action:()=>ChatNote[],done:()=>void){
    setError('')
    try{setNotes(action());done();return true}
    catch(cause){setError(cause instanceof Error&&/[\u3400-\u9fff]/.test(cause.message)?cause.message:'未能保存记事本，请检查本机存储。');return false}
  }
  const saveNote=()=>edit?change(()=>writeChatNote(localStorage,edit),()=>setEdit(null)):false
  return <section className="qj-notebook" aria-label="栖间记事本">
      <PaperFooterPrint slot="chat"/>
      <header className="qj-notebook-head">
        <div><strong>记事本</strong><small>点一条放进输入栏</small></div>
        <button type="button" className="qj-icon" aria-label="新建便签" disabled={!!edit||!!deleting||!!initial.error} onClick={()=>{setError('');setEdit({text:''})}}><IconPlus size={19}/></button>
        <button type="button" className="qj-icon qj-notebook-close" aria-label="关闭记事本" onClick={close}><IconClose size={19}/></button>
      </header>
      <div className="qj-notebook-body">
        {error&&<p role="alert" className="qj-dialog-body">{error}</p>}
        {deleting?<><p className="qj-dialog-body">删除这条便签？</p>
          <div className="qj-dialog-actions"><button type="button" onClick={()=>setDeleting(null)}>取消</button>
            <button type="button" className="qj-dialog-primary danger" onClick={()=>change(()=>removeChatNote(localStorage,deleting.id),()=>{setDeleting(null);setEdit(null)})}>删除便签</button></div></>
          :edit?<>{edit.id&&<div className="qj-notebook-manage">
            <button type="button" className="qj-icon" aria-label={edit.pinned?'取消置顶':'置顶便签'} onClick={()=>{
              const id=edit.id!
              change(()=>toggleChatNotePin(localStorage,id),()=>setEdit({...edit,pinned:!edit.pinned}))
            }}>{edit.pinned?<IconPinOff size={17}/>:<IconPin size={17}/>}</button>
            <button type="button" className="qj-icon" aria-label="删除这条便签" onClick={()=>setDeleting({id:edit.id!,text:edit.text})}><IconTrash size={17}/></button>
          </div>}<div className="ui-dialog-input"><ExpandableTextarea fieldLabel="便签内容" placeholder="粘贴一句话、一段文字或一个链接…" rows={5} autoFocus
            expandedSave={{label:'保存便签',disabled:!edit.text.trim(),onSave:saveNote}}
            maxLength={CHAT_NOTE_LENGTH} value={edit.text} onChange={e=>setEdit({...edit,text:e.target.value})}/></div>
            <div className="qj-dialog-actions"><button type="button" onClick={()=>{setEdit(null);setError('')}}>取消</button>
              <button type="button" className="qj-dialog-primary" disabled={!edit.text.trim()} onClick={saveNote}>保存便签</button></div></>
          :!notes.length&&!error?<p className="qj-dialog-body">看到有意思的句子或链接，就先存一条。</p>
          :<ul className="qj-notebook-list">{notes.map(note=>
            <li key={note.id}>
              <button type="button" className="qj-notebook-preview" aria-label="把这条便签放进输入栏"
                onClick={()=>{insert(note.text);close()}}>
                <span className="qj-notebook-snippet">{note.pinned&&<IconPin size={13}/>}<span className="qj-notebook-text">{note.text}</span></span>
              </button>
              <div className="qj-notebook-row-actions">
                <button type="button" className="qj-icon" aria-label="编辑这条便签" onClick={()=>{setError('');setEdit(note)}}><IconEdit size={16}/></button>
              </div>
            </li>
          )}</ul>}
      </div>
  </section>
}
