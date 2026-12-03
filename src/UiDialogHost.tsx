import {useLayoutEffect,useId,useRef,useState} from 'react'
import {subscribeDialog,resolveDialog,type DialogState} from './uiDialog'
import {useDialogLayer} from './useDialogLayer'

export function UiDialogHost(){
  const [state,setState]=useState<DialogState|null>(null)
  useLayoutEffect(()=>subscribeDialog(setState),[])
  return state?<ActiveDialog key={state.id} state={state}/>:null
}

function ActiveDialog({state:{id,options}}:{state:DialogState}){
  const title=options.title||(options.hideCancel?'提示':'确认')
  const messageId=useId()
  const longMessage=options.message.length>64||options.message.split('\n').length>4
  const singleLine=!!options.inputLabel&&options.inputMode==='text'
  const separateAlternative=options.layout==='conversation-delete'&&!!options.alternativeLabel
  const maxLength=options.inputMaxLength??120
  const [input,setInput]=useState(()=>(options.inputInitialValue||'').slice(0,maxLength))
  const ref=useRef<HTMLDivElement>(null)
  const beganOutside=useRef(false)
  const close=()=>resolveDialog(id,false)
  const complete=()=>{
    if(singleLine){
      if(!options.inputAllowEmpty&&!input.trim())return
      resolveDialog(id,input.trim())
    }else resolveDialog(id,true)
  }
  useDialogLayer(ref,close,{initialFocus:singleLine&&!options.danger?'.ui-dialog-input input':'.ui-dialog-cancel'})
  const alternative=options.alternativeLabel&&<button type="button" className="ui-dialog-alternative"
    disabled={!!options.inputLabel&&!input.trim()} onClick={()=>resolveDialog(id,options.inputLabel?input.trim():'alternative')}>{options.alternativeLabel}</button>
  return <div className="ui-dialog-scrim qj-dialog-overlay"
    onPointerDown={e=>{beganOutside.current=e.target===e.currentTarget}}
    onClick={e=>{if(e.target===e.currentTarget&&(e.detail===0||beganOutside.current))close();beganOutside.current=false}}>
    <div ref={ref} tabIndex={-1} className={'ui-dialog qj-dialog-card'+(separateAlternative?' ui-dialog--conversation-delete':'')}
      role="dialog" aria-modal="true" aria-label={title} aria-describedby={options.message?messageId:undefined}>
      <b title={title} className="ui-dialog-title qj-dialog-title">{title}</b>
      {options.message&&<p id={messageId} className="ui-dialog-message qj-dialog-body" tabIndex={longMessage?0:undefined} data-scrollable={longMessage||undefined}>{options.message}</p>}
      {options.inputLabel&&<label className="ui-dialog-input">
        <span>{options.inputLabel}</span>
        {singleLine?<input type="text" maxLength={maxLength} value={input} placeholder={options.inputPlaceholder}
          onChange={e=>setInput(e.target.value)}
          onKeyDown={e=>{if(e.key==='Enter'&&!e.nativeEvent.isComposing&&e.keyCode!==229&&!options.hideConfirm){e.preventDefault();complete()}}}/>
          :<textarea rows={2} maxLength={maxLength} value={input} placeholder={options.inputPlaceholder} onChange={e=>setInput(e.target.value)}/>}
      </label>}
      {separateAlternative&&<div className="ui-dialog-inline-actions">{alternative}</div>}
      <div className="ui-dialog-actions qj-dialog-actions">
        {!options.hideCancel&&<button type="button" className="ui-dialog-cancel" onClick={close}>{options.cancelLabel||'取消'}</button>}
        {!separateAlternative&&alternative}
        {!options.hideConfirm&&<button type="button" className={'ui-dialog-ok qj-dialog-primary'+(options.danger?' danger':'')}
          disabled={singleLine&&!options.inputAllowEmpty&&!input.trim()} onClick={complete}>{options.confirmLabel||'确定'}</button>}
      </div>
    </div>
  </div>
}
