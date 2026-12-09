import {useState,type ReactNode} from 'react'

export function ChatQuickToolTile({kind,label,accessibleLabel=label,expanded,onClick,children}:{
  kind:string;label:string;accessibleLabel?:string;expanded?:boolean;onClick:()=>void;children:ReactNode
}){
  const [touched,setTouched]=useState(false)
  const clear=()=>setTouched(false)
  return <button type="button" className="qj-quick-tool" data-tool={kind}
    aria-label={accessibleLabel} aria-expanded={expanded}
    onPointerDown={event=>{if(event.isPrimary&&event.button===0)setTouched(true)}}
    onPointerUp={clear} onPointerCancel={clear} onPointerLeave={clear} onBlur={clear}
    onClick={()=>{clear();onClick()}}>
    {children}<span className="qj-quick-tool-hint" aria-hidden="true" data-touched={touched||undefined}>{label}</span>
  </button>
}
