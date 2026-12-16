import {useEffect,useRef,useState,type PointerEvent} from 'react'
import {createPortal} from 'react-dom'
import {IconClose} from './icons'
import {useImageStickers} from './imageStickers'
import './EmojiPicker.css'

const EMOJI=['😀','😃','😄','😁','😆','😅','🤣','😂','🙂','🙃','😉','😊','😇','🥰','😍','🤩','😘','😗','☺️','😚','😋','😛','😜','🤪','😝','🤗','🤭','🫢','🤫','🤔','🫡','🤐','😶','😐','😑','😬','🙄','😯','😪','😮','😴','🤤','😌','😔','😏','🥲','😢','😭','😡','🥺','👍','❤️','🎉','🌸','✨','🐱']

export function EmojiPicker({onEmoji,onSticker,onClose}:{onEmoji:(value:string)=>void;onSticker?:(url:string)=>void;onClose?:()=>void}){
  const [tab,setTab]=useState<'emoji'|'custom'>('emoji')
  const images=useImageStickers()
  const grid=useRef<HTMLDivElement>(null)
  const gesture=useRef<{id:number;x:number;y:number;timer:number;holding:boolean}|null>(null)
  const suppress=useRef(false)
  const [preview,setPreview]=useState<{url:string;left:number;top:number}|null>(null)
  function cancel(){
    if(gesture.current)window.clearTimeout(gesture.current.timer)
    gesture.current=null
    setPreview(null)
  }
  useEffect(()=>{
    const el=grid.current
    const guard=(event:TouchEvent)=>{if(gesture.current?.holding&&event.cancelable)event.preventDefault()}
    el?.addEventListener('touchmove',guard,{passive:false})
    return ()=>{el?.removeEventListener('touchmove',guard);if(gesture.current)window.clearTimeout(gesture.current.timer);gesture.current=null}
  },[tab])
  function previewTile(button:HTMLButtonElement){
    const url=images[Number(button.dataset.stickerIndex)]
    if(!url)return
    const {left,top,width,bottom}=button.getBoundingClientRect()
    const viewport=window.visualViewport, offsetX=viewport?.offsetLeft??0, offsetY=viewport?.offsetTop??0
    const viewportWidth=viewport?.width??window.innerWidth, viewportHeight=viewport?.height??window.innerHeight
    const side=128
    setPreview({url,left:Math.min(Math.max(offsetX+8,left+width/2-side/2),offsetX+viewportWidth-side-8),
      top:Math.max(offsetY+8,Math.min(top>offsetY+side+18?top-side-10:bottom+10,offsetY+viewportHeight-side-8))})
  }
  function start(event:PointerEvent<HTMLButtonElement>){
    if(event.button!==0||gesture.current)return
    suppress.current=false
    const button=event.currentTarget,id=event.pointerId
    const timer=window.setTimeout(()=>{
      if(!button.isConnected||gesture.current?.id!==id)return
      gesture.current.holding=true
      suppress.current=true
      try{button.setPointerCapture(id)}catch{/* synthetic events or a released pointer */}
      previewTile(button)
    },360)
    gesture.current={id,x:event.clientX,y:event.clientY,timer,holding:false}
  }
  function move(event:PointerEvent<HTMLDivElement>){
    const active=gesture.current
    if(!active||active.id!==event.pointerId)return
    if(!active.holding){
      if(Math.hypot(event.clientX-active.x,event.clientY-active.y)>10){suppress.current=true;cancel()}
      return
    }
    const button=document.elementFromPoint(event.clientX,event.clientY)?.closest<HTMLButtonElement>('button[data-sticker-index]')
    if(button&&grid.current?.contains(button))previewTile(button)
  }
  function finish(event:PointerEvent<HTMLDivElement>){
    if(gesture.current?.id===event.pointerId)cancel()
  }
  return <div className="emoji-picker" aria-label="表情选择">
    <header className="emoji-picker-head"><div className="emoji-picker-tabs" role="tablist">
      <button type="button" role="tab" aria-selected={tab==='emoji'} onClick={()=>{cancel();setTab('emoji')}}>表情</button>
      {onSticker&&<button type="button" role="tab" aria-selected={tab==='custom'} onClick={()=>{cancel();setTab('custom')}}>自定义</button>}
    </div>{onClose&&<button type="button" className="emoji-picker-close qj-icon" aria-label="关闭表情" onClick={onClose}><IconClose size={16}/></button>}</header>
    {tab==='emoji'?<div key="standard" className="emoji-picker-body"><h4>常用表情</h4><div className="emoji-picker-grid emoji-picker-common">
      {EMOJI.map(value=><button type="button" key={value} aria-label={'插入'+value} onClick={()=>onEmoji(value)}>{value}</button>)}
    </div></div>:<div key="custom" className="emoji-picker-body">
      {images.length?<div ref={grid} className="emoji-picker-grid emoji-stickers" onPointerMove={move} onPointerUp={finish} onPointerCancel={finish} onLostPointerCapture={finish}>{images.map((url,index)=>
        <button type="button" key={url} aria-label={'使用图片表情 '+(index+1)} data-sticker-index={index} onPointerDown={start}
          onContextMenu={event=>event.preventDefault()} onClick={event=>{
            if(event.detail&&suppress.current){suppress.current=false;return}
            onSticker?.(url)
          }}><img src={url} alt="" draggable={false}/></button>)}
      </div>:<p>还没有表情包，去「聊天展示 → 表情包管理」上传图片。</p>}
    </div>}
    {preview&&createPortal(<div className="emoji-sticker-peek" aria-hidden="true" style={{left:preview.left,top:preview.top}}><img key={preview.url} src={preview.url} alt=""/></div>,document.body)}
  </div>
}
