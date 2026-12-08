import {useState} from 'react'
import {IconClose} from './icons'
import {useImageStickers} from './imageStickers'
import './EmojiPicker.css'

const EMOJI=['😀','😃','😄','😁','😆','😅','🤣','😂','🙂','🙃','😉','😊','😇','🥰','😍','🤩','😘','😗','☺️','😚','😋','😛','😜','🤪','😝','🤗','🤭','🫢','🤫','🤔','🫡','🤐','😶','😐','😑','😬','🙄','😯','😪','😮','😴','🤤','😌','😔','😏','🥲','😢','😭','😡','🥺','👍','❤️','🎉','🌸','✨','🐱']

export function EmojiPicker({onEmoji,onSticker,onClose}:{onEmoji:(value:string)=>void;onSticker?:(url:string)=>void;onClose?:()=>void}){
  const [tab,setTab]=useState<'emoji'|'custom'>('emoji')
  const images=useImageStickers()
  return <div className="emoji-picker" aria-label="表情选择">
    <header className="emoji-picker-head"><div className="emoji-picker-tabs" role="tablist">
      <button type="button" role="tab" aria-selected={tab==='emoji'} onClick={()=>setTab('emoji')}>表情</button>
      {onSticker&&<button type="button" role="tab" aria-selected={tab==='custom'} onClick={()=>setTab('custom')}>自定义</button>}
    </div>{onClose&&<button type="button" className="emoji-picker-close qj-icon" aria-label="关闭表情" onClick={onClose}><IconClose size={16}/></button>}</header>
    {tab==='emoji'?<div key="standard" className="emoji-picker-body"><h4>常用表情</h4><div className="emoji-picker-grid emoji-picker-common">
      {EMOJI.map(value=><button type="button" key={value} aria-label={'插入'+value} onClick={()=>onEmoji(value)}>{value}</button>)}
    </div></div>:<div key="custom" className="emoji-picker-body">
      {images.length?<div className="emoji-picker-grid emoji-stickers">{images.map((url,index)=>
        <button type="button" key={url} aria-label={'使用图片表情 '+(index+1)} onClick={()=>onSticker?.(url)}><img src={url} alt=""/></button>)}
      </div>:<p>还没有表情包，去「聊天展示 → 表情包管理」上传图片。</p>}
    </div>}
  </div>
}
