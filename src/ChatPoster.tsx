import { useEffect, useRef, useState, type CSSProperties } from 'react'
import './ChatPoster.css'
import {IconClose} from './icons'
import {useDialogLayer} from './useDialogLayer'

type PosterMessage = { role:string; authorName?:string; content:string; attachments?:{name:string}[] }
export function ChatPoster({messages,assistantName,userName,onClose,theme}:{messages:PosterMessage[];assistantName:string;userName:string;onClose:()=>void;theme?:CSSProperties}) {
  const canvas=useRef<HTMLCanvasElement>(null),panel=useRef<HTMLElement>(null)
  useDialogLayer(panel,onClose,{initialFocus:'.qj-poster-close',overlaySelector:'.qj-poster-overlay'})
  const [background,setBackground]=useState<'paper'|'grey'>('paper')
  const [notice,setNotice]=useState('')
  useEffect(()=>{
    const el=canvas.current, ctx=el?.getContext('2d'); if(!el||!ctx)return
    const width=900,pad=76,lineHeight=42,lines:{text:string;header:boolean}[]=[]
    ctx.font='28px sans-serif'
    for(const message of messages){
      lines.push({text:message.authorName||(message.role==='user'?userName:assistantName),header:true})
      const content=message.content||message.attachments?.map(a=>'['+a.name+']').join(' ')||'[消息]'
      for(const para of content.split('\n')){
        let line=''
        for(const char of Array.from(para)){if(ctx.measureText(line+char).width>width-pad*2&&line){lines.push({text:line,header:false});line=''}line+=char}
        lines.push({text:line,header:false})
      }
      lines.push({text:'',header:false})
    }
    const height=Math.max(600,160+lines.length*lineHeight)
    if(height>12000){setNotice('选中的内容太长，请减少消息后重试。');el.width=1;el.height=1;return}
    el.width=width;el.height=height
    const grad=ctx.createLinearGradient(0,0,width,height);grad.addColorStop(0,background==='paper'?'#fbf9f4':'#f7f7f7');grad.addColorStop(1,background==='paper'?'#ede9e0':'#e8e8e8');ctx.fillStyle=grad;ctx.fillRect(0,0,width,height)
    ctx.fillStyle='#777';ctx.font='22px sans-serif';ctx.fillText('栖间 · 聊天记录',pad,80)
    let y=140
    for(const line of lines){ctx.fillStyle=line.header?'#777':'#222';ctx.font=line.header?'bold 23px sans-serif':'28px sans-serif';ctx.fillText(line.text,pad,y);y+=lineHeight}
    setNotice('')
  },[messages,assistantName,userName,background])
  async function save(){
    const el=canvas.current;if(!el||el.width<2)return
    try{
      const data=el.toDataURL('image/png'), name='qijian-chat-'+Date.now()+'.png'
      const native=(globalThis as any).AiHomeSystem
      if(native){if(typeof native.saveImageToGallery!=='function')throw Error('当前 APK 不支持保存相册，请更新后重试');const result=JSON.parse(native.saveImageToGallery(name,data.slice(data.indexOf(',')+1)));if(!result.ok)throw Error(result.error||'保存失败');setNotice('已保存到相册')}
      else{const a=document.createElement('a');a.href=data;a.download=name;a.click();setNotice('图片已开始下载')}
    }catch(error){setNotice(error instanceof Error?error.message:'保存失败')}
  }
  return <div className="qj-poster-overlay assistant-theme-scope" style={theme} onClick={event=>{if(event.target===event.currentTarget)onClose()}}>
    <section className="qj-poster" role="dialog" aria-modal="true" aria-label="聊天海报" ref={panel} tabIndex={-1}>
      <header><b>聊天海报</b><button data-icon-action="" type="button" className="qj-poster-close" onClick={onClose} aria-label="关闭海报"><IconClose size={16}/></button></header>
      <div className="qj-poster-preview"><canvas ref={canvas} aria-label="海报预览"/></div>
      <div className="qj-poster-controls">
        <button type="button" onClick={()=>setBackground('paper')} aria-pressed={background==='paper'}>暖白</button>
        <button type="button" onClick={()=>setBackground('grey')} aria-pressed={background==='grey'}>浅灰</button>
        <button type="button" onClick={()=>void save()}>保存图片</button>
      </div>
      {notice&&<p role="status">{notice}</p>}
    </section>
  </div>
}
