import {ExpandableTextarea} from './ExpandableTextarea'
import {useRef,useState,type CSSProperties} from 'react'
import {createPortal} from 'react-dom'
import {useDialogLayer} from './useDialogLayer'

type Props={
  initialText:string
  style?:CSSProperties
  onCancel:()=>void
  onSave?:(text:string)=>boolean
  onResend?:(text:string)=>void
  busy?:boolean
}

export function MessageEditDialog({initialText,style,onCancel,onSave,onResend,busy}:Props){
  const [text,setText]=useState(initialText)
  const ref=useRef<HTMLDivElement>(null)
  const beganOutside=useRef(false)
  const submitted=useRef(false)
  useDialogLayer(ref,onCancel,{initialFocus:'textarea'})
  const blank=!text.trim()
  return createPortal(<div className="ui-dialog-scrim qj-dialog-overlay assistant-theme-scope" style={style}
    onPointerDown={event=>{beganOutside.current=event.target===event.currentTarget}}
    onClick={event=>{
      if(event.target===event.currentTarget&&(event.detail===0||beganOutside.current))onCancel()
      beganOutside.current=false
    }}>
    <div ref={ref} className="ui-dialog qj-dialog-card qj-message-edit-dialog" tabIndex={-1}
      role="dialog" aria-modal="true" aria-label="编辑消息">
      <b className="ui-dialog-title qj-dialog-title">编辑消息</b>
      <div className="ui-dialog-input">
        <ExpandableTextarea rows={7} expandLabel="放大编辑消息正文" aria-label="编辑消息正文" value={text} onChange={event=>setText(event.target.value)}/>
      </div>
      <div className="ui-dialog-actions qj-dialog-actions">
        <button type="button" className="ui-dialog-cancel" onClick={onCancel}>取消</button>
        {onSave&&<button type="button" className="qj-dialog-primary" disabled={blank} onClick={()=>{
          if(submitted.current)return
          submitted.current=true
          if(onSave(text))onCancel()
          else submitted.current=false
        }}>保存</button>}
        {onResend&&<button type="button" className="qj-dialog-primary" disabled={blank||busy} onClick={()=>{
          if(submitted.current)return
          submitted.current=true
          onCancel()
          onResend(text)
        }}>保存并重发</button>}
      </div>
    </div>
  </div>,document.body)
}
