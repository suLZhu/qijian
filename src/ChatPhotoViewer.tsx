import {useEffect,useRef,useState,type CSSProperties} from 'react'
import {assetUrl} from './apiBase.mjs'
import {localAttachmentUrl} from './localBackend.mjs'
import {createPortal} from 'react-dom'
import {IconClose} from './icons'
import {useDialogLayer} from './useDialogLayer'
import './ChatPhotoViewer.css'

// sources 存原始引用（/api/attachments/<id>、data:、blob:），查看器
// 渲染时统一解析：私聊走 assetUrl（本地换 blob、服务器补 base+token），
// 群聊附件字节只在本机（localOnly）走 localAttachmentUrl，与缩略图同源。
export type ChatPhotoView = {alt:string;sources:string[];localOnly?:boolean}

export function ChatPhotoViewer({photo,style,onClose,actions}:{photo:ChatPhotoView;style?:CSSProperties;onClose:()=>void;actions?:Array<{label:string;onClick:()=>void}>}){
  const dialog=useRef<HTMLDivElement>(null)
  const [index,next]=useState(0)
  const [,warmTick]=useState(0)
  // 本地附件懒加载完成广播后重解析，占位图换成真图，不必关掉重开。
  useEffect(()=>{
    const warm=()=>warmTick(n=>n+1)
    window.addEventListener('aihome:attachments-warm',warm)
    return ()=>window.removeEventListener('aihome:attachments-warm',warm)
  },[])
  const raw=photo.sources[index]
  const source=raw?(photo.localOnly?localAttachmentUrl(raw):assetUrl(raw)):raw
  useDialogLayer(dialog,onClose,{initialFocus:'.qj-chat-photo-close'})
  return createPortal(
    <div className="qj-dialog-overlay qj-chat-photo-overlay assistant-theme-scope" style={style}>
      <div ref={dialog} className="qj-chat-photo-view" role="dialog" aria-modal="true" aria-label="图片预览" tabIndex={-1}
        onClick={event=>{if(event.target===event.currentTarget||event.target instanceof HTMLImageElement)onClose()}}>
        {source?<img key={source} src={source} alt={photo.alt} draggable={false} referrerPolicy="no-referrer"
          onError={()=>next(current=>current===index?current+1:current)}/>:<p role="status">图片已不可用</p>}
        <button className="qj-chat-photo-close" data-icon-action="" type="button" aria-label="关闭图片预览" onClick={onClose}><IconClose size={21}/></button>
        {!!actions?.length&&<div className="qj-chat-photo-actions">{actions.map(action=>
          <button key={action.label} type="button" onClick={event=>{event.stopPropagation();action.onClick()}}>{action.label}</button>)}</div>}
      </div>
    </div>,document.body)
}
