import {useRef,useState} from 'react'
import {IconPlus,IconTrash} from './icons'
import {confirmDialog} from './uiDialog'
import {importImageStickers,removeImageSticker,STICKER_LIMIT,useImageStickers} from './imageStickers'
import './EmojiPicker.css'

export function StickerManager(){
  const [notice,setNotice]=useState(''),[busy,setBusy]=useState(false)
  const images=useImageStickers(),input=useRef<HTMLInputElement>(null),pending=useRef(false)
  async function upload(files:File[]){
    if(!files.length||pending.current)return
    pending.current=true;setBusy(true);setNotice('')
    try{
      const {added,errors}=await importImageStickers(files)
      setNotice([added?'已导入 '+added+' 张':'',...errors.slice(0,2),errors.length>2?'另有 '+(errors.length-2)+' 张未导入':''].filter(Boolean).join('；'))
    }finally{pending.current=false;setBusy(false)}
  }
  async function remove(url:string){
    if(pending.current)return
    pending.current=true
    try{
      const ok=await confirmDialog({title:'移除表情',message:'从表情包移除这张图片？已经发送的消息不受影响。',confirmLabel:'移除',danger:true})
      if(!ok)return
      removeImageSticker(url);setNotice('已移除')
    }catch{setNotice('移除失败，请检查本机存储')}
    finally{pending.current=false}
  }
  return <section className="chat-sticker-manager" aria-label="表情包管理">
    <header><h3>表情包管理</h3><button type="button" disabled={busy||images.length>=STICKER_LIMIT} onClick={()=>input.current?.click()}><IconPlus size={15}/>{busy?'导入中…':'上传图片'}</button></header>
    <input type="file" hidden multiple ref={input} aria-label="上传表情包图片" accept="image/png,image/jpeg,image/webp,image/gif" onChange={event=>{
      const files=Array.from(event.target.files||[]);event.target.value='';void upload(files)
    }}/>
    {images.length?<div className="chat-sticker-manager-grid">{images.map((image,index)=>
      <div key={image}><img src={image} alt={'图片表情 '+(index+1)}/>
        <button data-icon-action="" type="button" aria-label={'移除图片表情 '+(index+1)} disabled={busy} onClick={()=>void remove(image)}><IconTrash size={15}/></button>
      </div>)}</div>:<p>上传的图片会出现在私聊和群聊的「自定义」里。</p>}
    {images.length>0&&<small>{images.length} / {STICKER_LIMIT} · 私聊和群聊共用</small>}
    {notice&&<p role="status">{notice}</p>}
  </section>
}
