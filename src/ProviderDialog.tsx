import { useRef, type ReactNode } from 'react'
import { useDialogLayer } from './useDialogLayer'

/** Live provider dialogs share the standard modal surface and keyboard behavior. */
export function ProviderDialog({title,className,onDismiss,children}:{
  title:string;className?:string;onDismiss:()=>void;children:ReactNode
}){
  const panel=useRef<HTMLDivElement>(null)
  useDialogLayer(panel,onDismiss,{active:true,initialFocus:'.provider-dialog-cancel'})
  return <div className="qj-dialog-overlay" onClick={event=>{if(event.target===event.currentTarget)onDismiss()}}>
    <div className={'qj-dialog-card provider-dialog'+(className?' '+className:'')} ref={panel} role="dialog" aria-modal="true" aria-label={title} tabIndex={-1} onClick={event=>event.stopPropagation()}>
      <b className="qj-dialog-title">{title}</b>
      {children}
    </div>
  </div>
}
