import {useEffect,useRef,useState,type PointerEvent} from 'react'
import {recordFailure} from './useFailureNotice'
import {IconCheck,IconPlus,IconTrash} from './icons'
import {confirmDialog} from './uiDialog'
import {imageStickersCorrupt,importImageStickers,removeImageStickers,STICKER_LIMIT,useImageStickers} from './imageStickers'
import './EmojiPicker.css'

export function StickerManager(){
  const [notice,setNotice]=useState(''),[busy,setBusy]=useState(false)
  const [selection,setSelection]=useState<Set<string>|null>(null)
  const images=useImageStickers(),input=useRef<HTMLInputElement>(null),pending=useRef(false)
  const hold=useRef<{id:number;x:number;y:number;timer:number}|null>(null)
  const longPressed=useRef(false)
  const selected=images.filter(image=>selection?.has(image))

  function clearHold(){
    if(hold.current!==null){window.clearTimeout(hold.current.timer);hold.current=null}
  }
  useEffect(()=>clearHold,[])

  function toggle(image:string){
    if(pending.current)return
    setSelection(current=>{
      const next=new Set(current)
      if(next.has(image))next.delete(image);else next.add(image)
      return next
    })
  }
  function startHold(image:string,event:PointerEvent<HTMLButtonElement>){
    if(!event.isPrimary||event.button!==0)return
    clearHold();longPressed.current=false
    if(selection||pending.current)return
    // Do not capture the pointer: vertical scrolling remains native and cancels this press.
    const {pointerId:id,clientX:x,clientY:y}=event
    const timer=window.setTimeout(()=>{
      hold.current=null
      if(pending.current)return
      longPressed.current=true
      setSelection(new Set([image]));setNotice('')
    },460)
    hold.current={id,x,y,timer}
  }
  function moveHold(event:PointerEvent<HTMLButtonElement>){
    const press=hold.current
    if(press&&event.pointerId===press.id&&Math.hypot(event.clientX-press.x,event.clientY-press.y)>9)clearHold()
  }
  async function upload(files:File[]){
    if(!files.length||pending.current)return
    pending.current=true;setBusy(true);setNotice('')
    try{
      const {added,errors}=await importImageStickers(files)
      const text=[added?'已导入 '+added+' 张':'',...errors.slice(0,2),errors.length>2?'另有 '+(errors.length-2)+' 张未导入':''].filter(Boolean).join('；')
      setNotice(errors.length?recordFailure(text,'表情包'):text)
    }finally{pending.current=false;setBusy(false)}
  }
  async function removeSelected(){
    if(!selected.length||pending.current)return
    pending.current=true;setBusy(true)
    try{
      const ok=await confirmDialog({title:'移除表情',message:'从表情包移除选中的 '+selected.length+' 张图片？已经发送的消息不受影响。',confirmLabel:'移除',danger:true})
      if(!ok)return
      removeImageStickers(selected);setSelection(null);setNotice('已移除 '+selected.length+' 张')
    }catch{setNotice(recordFailure('移除失败，请检查本机存储','表情包'))}
    finally{pending.current=false;setBusy(false)}
  }
  return <section className="chat-sticker-manager" aria-label="表情包管理">
    <header>
      {selection ? <>
        <h3 aria-live="polite">已选 {selected.length} 张</h3><div className="chat-sticker-manager-actions">
          <button className="qj-action" type="button" disabled={busy} onClick={()=>{clearHold();setSelection(null)}}>取消</button>
          <button className="qj-action" type="button" disabled={busy||!selected.length} onClick={()=>void removeSelected()}><IconTrash size={15}/>删除</button>
        </div>
      </>:<>
        <h3>表情包管理</h3><button className="qj-action chat-sticker-manager-upload" type="button" disabled={busy||images.length>=STICKER_LIMIT} onClick={()=>input.current?.click()}><IconPlus size={15}/>{busy?'导入中…':'上传图片'}</button>
      </>}
    </header>
    {imageStickersCorrupt()&&<p role="alert">表情包数据损坏：原文已保留在备份键，暂停导入/删除写入，不会用空表覆盖。</p>}
    <input type="file" hidden multiple ref={input} aria-label="上传表情包图片" accept="image/png,image/jpeg,image/webp,image/gif" onChange={event=>{
      const files=Array.from(event.target.files||[]);event.target.value='';void upload(files)
    }}/>
    {images.length?<div className="chat-sticker-manager-grid">{images.map((image,index)=>
      <button key={image} className="chat-sticker-manager-item" type="button" aria-label={'图片表情 '+(index+1)}
        aria-pressed={selection?selection.has(image):undefined} disabled={busy}
        onPointerDown={event=>startHold(image,event)} onPointerMove={moveHold} onPointerUp={clearHold} onPointerCancel={clearHold} onPointerLeave={clearHold}
        onContextMenu={event=>{
          event.preventDefault();clearHold()
          if(!selection&&!pending.current){longPressed.current=true;setSelection(new Set([image]));setNotice('')}
        }}
        onClick={event=>{
          if(longPressed.current&&event.detail>0){longPressed.current=false;return}
          longPressed.current=false
          if(selection||event.detail===0)toggle(image)
        }}>
        <img src={image} alt="" draggable={false}/>
        {selection&&<span className="chat-sticker-manager-marker" aria-hidden="true">{selection.has(image)&&<IconCheck size={12}/>}</span>}
      </button>)}</div>:<p>上传的图片会出现在私聊和群聊的「自定义」里。</p>}
    {images.length>0&&<small>{images.length} / {STICKER_LIMIT} · 私聊和群聊共用{!selection&&' · 长按选择'}</small>}
    {notice&&<p role="status">{notice}</p>}
  </section>
}
