import {useEffect,useState} from 'react'
import { pushBackHandler } from './backStack.mjs'
export function HelpHint({text}:{text:string}){
  const [open,setOpen]=useState(false)
  useEffect(()=>open?pushBackHandler(()=>{setOpen(false);return true}):undefined,[open])
  return <span className="theme-help"><button type="button" aria-label="说明" aria-expanded={open} onClick={()=>setOpen(v=>!v)}>?</button>{open&&<span className="theme-help-pop" role="note">{text}<button type="button" aria-label="关闭说明" onClick={()=>setOpen(false)}>×</button></span>}</span>
}
