import type {ReactNode} from 'react'

export function ChatQuickToolTile({kind,label,accessibleLabel=label,onClick,children}:{
  kind:string;label:string;accessibleLabel?:string;onClick:()=>void;children:ReactNode
}){
  return <button type="button" className="qj-quick-tool" data-tool={kind} aria-label={accessibleLabel} onClick={onClick}>
    {children}<span className="qj-quick-tool-label" aria-hidden="true">{label}</span>
  </button>
}
