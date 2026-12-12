import {useState} from 'react'
import {IconClose} from './icons'

export function ChatDraftAttachment({name,src,onRemove,removeLabel,disabled}:{
  name:string;src?:string;onRemove:()=>void;removeLabel?:string;disabled?:boolean
}){
  const [failed,setFailed]=useState<string>()
  return <span>{src&&src!==failed
    ?<img className="qj-sticker-draft" src={src} alt={name} decoding="async" onError={()=>setFailed(src)}/>
    :name}
    <button data-icon-action="" type="button" aria-label={removeLabel||'移除 '+name} disabled={disabled} onClick={onRemove}><IconClose size={16}/></button>
  </span>
}
