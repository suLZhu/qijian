import {ExpandableTextarea} from './ExpandableTextarea'
import {useLayoutEffect,useId,useRef,useState} from 'react'
import {subscribeDialog,resolveDialog,type DialogState} from './uiDialog'
import {useDialogLayer} from './useDialogLayer'
import {IconClose,IconTrash} from './icons'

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
  const iconActions=options.layout==='conversation-delete'
  const toolDetail=options.layout==='tool-detail'
  const cancelLabel=options.cancelLabel||'取消'
  const confirmLabel=options.confirmLabel||'确定'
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
  return <div className="ui-dialog-scrim qj-dialog-overlay"
    onPointerDown={e=>{beganOutside.current=e.target===e.currentTarget}}
    onClick={e=>{if(e.target===e.currentTarget&&(e.detail===0||beganOutside.current))close();beganOutside.current=false}}>
    <div ref={ref} tabIndex={-1} className={'ui-dialog qj-dialog-card'+(iconActions?' ui-dialog--conversation-delete':toolDetail?' ui-dialog--tool-detail':'')}
      role="dialog" aria-modal="true" aria-label={title} aria-describedby={options.message?messageId:undefined}>
      <b title={title} className="ui-dialog-title qj-dialog-title">{title}</b>
      {options.message&&<p id={messageId} className="ui-dialog-message qj-dialog-body" tabIndex={longMessage?0:undefined} data-scrollable={longMessage||undefined}>{options.message}</p>}
      {options.inputLabel&&(singleLine?<label className="ui-dialog-input">
        <span>{options.inputLabel}</span>
        <input type="text" maxLength={maxLength} value={input} placeholder={options.inputPlaceholder}
          onChange={e=>setInput(e.target.value)}
          onKeyDown={e=>{if(e.key==='Enter'&&!e.nativeEvent.isComposing&&e.keyCode!==229&&!options.hideConfirm){e.preventDefault();complete()}}}/>
      </label>:<div className="ui-dialog-input"><ExpandableTextarea fieldLabel={options.inputLabel} rows={2} maxLength={maxLength}
        value={input} placeholder={options.inputPlaceholder} onChange={e=>setInput(e.target.value)}/></div>)}
      <div className="ui-dialog-actions qj-dialog-actions">
        {options.choices?.length ? <>
          {!options.hideCancel&&<button type="button" className="ui-dialog-cancel" onClick={close}>{cancelLabel}</button>}
          {options.choices.map(choice=><button key={choice.value} type="button"
            className={'ui-dialog-ok qj-dialog-primary'+(choice.danger?' danger':'')}
            onClick={()=>resolveDialog(id,choice.value)}>{choice.label}</button>)}
        </> : <>
        {!options.hideCancel&&<button data-icon-action={iconActions?'':undefined} type="button" className="ui-dialog-cancel" aria-label={iconActions?cancelLabel:undefined} title={iconActions?cancelLabel:undefined} onClick={close}>{iconActions?<IconClose size={17}/>:cancelLabel}</button>}
        {!options.hideConfirm&&<button data-icon-action={iconActions?'':undefined} type="button" className={'ui-dialog-ok qj-dialog-primary'+(options.danger?' danger':'')}
          aria-label={iconActions?confirmLabel:undefined} title={iconActions?confirmLabel:undefined}
          disabled={singleLine&&!options.inputAllowEmpty&&!input.trim()} onClick={complete}>{iconActions?<IconTrash size={17}/>:confirmLabel}</button>}
        </>}
      </div>
    </div>
  </div>
}
