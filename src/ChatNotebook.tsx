import {useEffect,useRef,useState} from 'react'
import {useFailureNotice} from './useFailureNotice'
import {createPortal} from 'react-dom'
import {pushBackHandler} from './backStack.mjs'
import {IconBook,IconCheck,IconClose,IconList,IconPlus,IconPin,IconPinOff,IconTrash,QjChevron} from './icons'
import {ExpandableTextarea} from './ExpandableTextarea'
import {PaperFooterPrint} from './PaperHeaderPrint'
import {CHAT_NOTE_LENGTH,readChatNotes,removeChatNotes,splitChatNoteText,toggleChatNotePin,writeChatNote,type ChatNote} from './chatNotebook.mjs'
import './ChatNotebook.css'

// inline=true 是拆字选入：直接接在输入框现有文字后面，不另起一行。
export type InsertChatNote=(text:string,inline?:boolean)=>void
type Props={insert:InsertChatNote;open:boolean;onOpenChange:(open:boolean)=>void;panelHost:()=>HTMLElement|null}

export function ChatNotebookButton(props:Props){
  const {open,onOpenChange:setOpen}=props
  const [creating,setCreating]=useState<string|null>(null)
  const trigger=useRef<HTMLButtonElement>(null)
  const host=open?props.panelHost():null
  const close=()=>{setCreating(null);setOpen(false)}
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
  },[host,setOpen])
  return <>
    <button ref={trigger} type="button" className="qj-icon qj-notebook-trigger" aria-label="记事本" title="记事本"
      aria-expanded={open} onClick={()=>{
        if(open){close();return}
        if(document.activeElement instanceof HTMLTextAreaElement)document.activeElement.blur()
        setOpen(true)
      }}><IconBook size={18}/></button>
    {host&&createPortal(<ChatNotebook {...props} close={close} creating={creating} setCreating={setCreating}/>,host)}
  </>
}

function ChatNotebook({insert,close,creating,setCreating}:Props&{close:()=>void;creating:string|null;setCreating:(value:string|null)=>void}){
  const [initial]=useState(()=>{
    try{return {rows:readChatNotes(localStorage),error:''}}
    catch{return {rows:[],error:'暂时无法读取记事本，原内容未改动。'}}
  })
  const [notes,setNotes]=useState(initial.rows)
  const [error,setError]=useFailureNotice('记事本',initial.error)
  // 只新建、不编辑已有便签（顾惟 2026-12-19：编辑功能清除，改下括号展开看全文）。
  const [expandedId,setExpandedId]=useState<string|null>(null)
  const [splitId,setSplitId]=useState<string|null>(null)
  const [selecting,setSelecting]=useState(false)
  const [selected,setSelected]=useState<string[]>([])
  const [deleting,setDeleting]=useState<ChatNote[]|null>(null)
  function change(action:()=>ChatNote[],done:()=>void){
    setError('')
    try{setNotes(action());done();return true}
    catch(cause){setError(cause instanceof Error&&/[\u3400-\u9fff]/.test(cause.message)?cause.message:'未能保存记事本，请检查本机存储。');return false}
  }
  const saveNote=()=>creating!==null?change(()=>writeChatNote(localStorage,{text:creating}),()=>setCreating(null)):false
  return <section className="qj-notebook" aria-label="栖间记事本">
      <PaperFooterPrint slot="chat"/>
      <header className="qj-notebook-head">
        <div><strong>记事本</strong><small>点一条放进输入栏</small></div>
        <button type="button" className="qj-icon" aria-label={selecting?'退出多选':'多选'} aria-pressed={selecting}
          disabled={creating!==null||!!deleting||!!initial.error||!notes.length}
          onClick={()=>{setSelecting(v=>!v);setSelected([]);setExpandedId(null);setSplitId(null)}}><IconList size={19}/></button>
        <button type="button" className="qj-icon" aria-label="新建便签" disabled={creating!==null||!!deleting||!!initial.error||selecting} onClick={()=>{setError('');setCreating('')}}><IconPlus size={19}/></button>
        <button type="button" className="qj-icon qj-notebook-close" aria-label="关闭记事本" onClick={close}><IconClose size={19}/></button>
      </header>
      <div className="qj-notebook-body">
        {error&&<p role="alert" className="qj-dialog-body">{error}</p>}
        {deleting?<><p className="qj-dialog-body">删除{deleting.length>1?'选中的 '+deleting.length+' 条':'这条'}便签？</p>
          <div className="qj-dialog-actions"><button type="button" onClick={()=>setDeleting(null)}>取消</button>
            <button type="button" className="qj-dialog-primary danger" onClick={()=>change(()=>removeChatNotes(localStorage,deleting.map(row=>row.id)),()=>{setDeleting(null);setExpandedId(null);setSplitId(null);setSelecting(false);setSelected([])})}>删除便签</button></div></>
          :creating!==null?<><div className="ui-dialog-input"><ExpandableTextarea fieldLabel="便签内容" placeholder="粘贴一句话、一段文字或一个链接…" rows={5} autoFocus
            expandedSave={{label:'保存便签',disabled:!creating.trim(),onSave:saveNote}}
            maxLength={CHAT_NOTE_LENGTH} value={creating} onChange={e=>setCreating(e.target.value)}/></div>
            <div className="qj-dialog-actions"><button type="button" onClick={()=>{setCreating(null);setError('')}}>取消</button>
              <button type="button" className="qj-dialog-primary" disabled={!creating.trim()} onClick={saveNote}>保存便签</button></div></>
          :!notes.length&&!error?<p className="qj-dialog-body">看到有意思的句子或链接，就先存一条。</p>
          :<><ul className="qj-notebook-list">{notes.map(note=>{
            const expanded=expandedId===note.id
            const checked=selected.includes(note.id)
            return <li key={note.id} className={(expanded?'is-expanded ':'')+(checked?'is-checked':'')||undefined}>
              {selecting&&<button type="button" className="qj-notebook-check" role="checkbox" aria-checked={checked}
                aria-label={checked?'取消选中这条便签':'选中这条便签'}
                onClick={()=>setSelected(rows=>checked?rows.filter(id=>id!==note.id):[...rows,note.id])}>{checked&&<IconCheck size={14}/>}</button>}
              <button type="button" className="qj-notebook-preview" aria-label="把这条便签放进输入栏"
                onClick={()=>{if(selecting){setSelected(rows=>checked?rows.filter(id=>id!==note.id):[...rows,note.id]);return}insert(note.text);close()}}>
                <span className="qj-notebook-snippet">{note.pinned&&<IconPin size={13}/>}<span className="qj-notebook-text">{note.text}</span></span>
              </button>
              <div className="qj-notebook-row-actions">
                <button type="button" className="qj-icon qj-notebook-expand" aria-expanded={expanded}
                  aria-label={expanded?'收起这条便签':'展开这条便签看全文'}
                  onClick={()=>{setExpandedId(expanded?null:note.id);setSplitId(null)}}><QjChevron open={expanded}/></button>
              </div>
              {expanded&&<div className="qj-notebook-expanded-actions">
                <button type="button" aria-expanded={splitId===note.id}
                  onClick={()=>setSplitId(splitId===note.id?null:note.id)}>拆字</button>
                <button type="button" aria-label={note.pinned?'取消置顶':'置顶便签'}
                  onClick={()=>change(()=>toggleChatNotePin(localStorage,note.id),()=>{})}>{note.pinned?<IconPinOff size={15}/>:<IconPin size={15}/>}{note.pinned?'取消置顶':'置顶'}</button>
                <button type="button" className="danger" onClick={()=>setDeleting([note])}><IconTrash size={15}/>删除</button>
              </div>}
              {expanded&&splitId===note.id&&<div className="qj-notebook-split" aria-label="拆字，点字词选入输入框">
                {splitChatNoteText(note.text).map((part,index)=><button type="button" key={index}
                  aria-label={'把「'+part+'」选入输入框'} onClick={()=>insert(part,true)}>{part}</button>)}
              </div>}
            </li>
          })}</ul>
          {selecting&&<div className="qj-notebook-select-bar">
            <span>已选 {selected.length} 条</span>
            <button type="button" onClick={()=>{setSelecting(false);setSelected([])}}>取消</button>
            <button type="button" className="danger" disabled={!selected.length}
              onClick={()=>setDeleting(notes.filter(note=>selected.includes(note.id)))}>删除选中</button>
          </div>}</>}
      </div>
  </section>
}
