import {useId,useLayoutEffect,useRef,useState,type CSSProperties,type Ref,type TextareaHTMLAttributes} from 'react'
import {createPortal} from 'react-dom'
import {IconExpand} from './icons'
import {useDialogLayer} from './useDialogLayer'
import './ExpandableTextarea.css'

type Props = TextareaHTMLAttributes<HTMLTextAreaElement> & {
  fieldLabel?: string
  fieldClassName?: string
  expandLabel?: string
  textareaRef?: Ref<HTMLTextAreaElement>
  /** Save straight from the full-screen editor; return false to stay open (e.g. save failed). */
  expandedSave?: {label:string;disabled?:boolean;onSave:()=>boolean}
}
type Selection = { start:number; end:number; direction:'forward'|'backward'|'none' }

/** Edit the same controlled draft in place or in the full-screen viewport. */
export function ExpandableTextarea({fieldLabel,fieldClassName,expandLabel,textareaRef,expandedSave,id,value,onChange,disabled,readOnly,placeholder,maxLength,inputMode,enterKeyHint,spellCheck,autoCapitalize,autoComplete,dir,rows=3,className,...props}:Props){
  const autoId=useId()
  const fieldId=id||autoId
  const label=fieldLabel||props['aria-label']||'长文本'
  const buttonLabel=expandLabel||'放大编辑'+label
  const [open,setOpen]=useState(false)
  const trigger=useRef<HTMLButtonElement>(null)
  const inline=useRef<HTMLTextAreaElement>(null)
  const dialog=useRef<HTMLElement>(null)
  const expanded=useRef<HTMLTextAreaElement>(null)
  const selection=useRef<Selection|undefined>(undefined)
  const assistantTheme=useRef<CSSProperties|undefined>(undefined)
  const active=open&&!disabled&&!readOnly
  const close=()=>{
    const from=expanded.current,to=inline.current
    if(from&&to)to.setSelectionRange(from.selectionStart,from.selectionEnd,from.selectionDirection)
    setOpen(false)
  }
  useDialogLayer(dialog,close,{active,initialFocus:'textarea',overlaySelector:'.qj-long-text-viewport'})
  useLayoutEffect(()=>{
    const cursor=selection.current
    if(active&&cursor)expanded.current?.setSelectionRange(cursor.start,cursor.end,cursor.direction)
  },[active])
  useLayoutEffect(()=>{if(open&&(disabled||readOnly))setOpen(false)},[open,disabled,readOnly])
  const show=()=>{
    const field=inline.current
    if(!field)return
    selection.current={start:field.selectionStart,end:field.selectionEnd,direction:field.selectionDirection}
    // Body-level overlays inherit global tokens; carry the current assistant's local overrides.
    const scope=field.closest<HTMLElement>('.assistant-theme-scope')
    assistantTheme.current=scope?Object.fromEntries(Array.from(scope.style).filter(key=>key.startsWith('--')).map(key=>[key,scope.style.getPropertyValue(key)])):undefined
    trigger.current?.focus({preventScroll:true})
    setOpen(true)
  }
  const button=<button data-icon-action="" ref={trigger} type="button" className="qj-long-text-expand" aria-label={buttonLabel} aria-haspopup="dialog" aria-expanded={active} title={buttonLabel}
    disabled={disabled||readOnly} onClick={show}><IconExpand size={16}/></button>
  return <div className={['qj-long-text',fieldLabel?'qj-long-text-labeled':null,fieldClassName].filter(Boolean).join(' ')}>
    {fieldLabel&&<label className="qj-long-text-label" htmlFor={fieldId}>{fieldLabel}</label>}
    <div className="qj-long-text-slot">
      <textarea {...props} className={['qj-long-text-input',className].filter(Boolean).join(' ')} rows={rows} id={fieldId} value={value} disabled={disabled} readOnly={readOnly} placeholder={placeholder}
        maxLength={maxLength} inputMode={inputMode} enterKeyHint={enterKeyHint} spellCheck={spellCheck} autoCapitalize={autoCapitalize} autoComplete={autoComplete} dir={dir}
        onChange={onChange} ref={node=>{
          inline.current=node
          if(typeof textareaRef==='function')textareaRef(node)
          else if(textareaRef)textareaRef.current=node
        }}/>
      {button}
    </div>
    {active&&createPortal(<div className="qj-long-text-viewport" style={assistantTheme.current} onClick={event=>{if(event.target===event.currentTarget)close()}}>
      <section className="qj-long-text-screen" ref={dialog} role="dialog" aria-modal="true" aria-label={buttonLabel} tabIndex={-1}>
        <header><button type="button" className="qj-long-text-done" onClick={close}>完成</button>
          {expandedSave&&<button type="button" className="qj-long-text-save" disabled={expandedSave.disabled}
            onClick={()=>{if(expandedSave.onSave())close()}}>{expandedSave.label}</button>}</header>
        <textarea ref={expanded} className="qj-long-text-expanded" aria-label={label} value={value} onChange={onChange}
          placeholder={placeholder} maxLength={maxLength} inputMode={inputMode} enterKeyHint={enterKeyHint} spellCheck={spellCheck} autoCapitalize={autoCapitalize} autoComplete={autoComplete} dir={dir}
          onKeyDown={event=>event.stopPropagation()}/>
      </section>
    </div>,document.body)}
  </div>
}
