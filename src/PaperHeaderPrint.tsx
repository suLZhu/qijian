import type {CSSProperties} from 'react'

export function PaperHeaderPrint({slot,appearance}:{slot:string;appearance?:CSSProperties}){
  return <div className="qj-paper-header-print" data-page-print={slot} aria-hidden="true"
    style={{...appearance,'--page-print':`var(--page-header-art-${slot},var(--page-header-art,none))`} as CSSProperties}/>
}
