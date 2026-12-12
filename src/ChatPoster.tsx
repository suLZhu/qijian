import { useEffect, useMemo, useRef, useState, type CSSProperties } from 'react'
import './ChatPoster.css'
import {IconClose} from './icons'
import {useDialogLayer} from './useDialogLayer'
import {groupStickerParts} from './chatStickerDisplay.mjs'
import {ensureLocalAttachment} from './localBackend.mjs'
import {isLocalMode} from './apiBase.mjs'

type PosterMessage = {role:string;authorName?:string;avatar?:string;stickerSources?:ReadonlySet<string>;content:string;attachments?:{name:string;src?:string;sticker?:boolean}[]}
const papers=[
  {name:'彩糖',base:'#fff0ed',detail:'#b86280',other:'#fffafa',self:'#f4dce6',sample:'radial-gradient(circle at 25% 25%, #df9bad 14%, transparent 16%), radial-gradient(circle at 75% 70%, #94aebd 14%, transparent 16%)'},
  {name:'复古',base:'#efdfc3',detail:'#926741',other:'#fff5e3',self:'#edd3b1',sample:'repeating-linear-gradient(135deg, #9b745640 0 1px, transparent 1px 4px)'},
  {name:'波点',base:'#e7eff1',detail:'#4c8194',other:'#fbfeff',self:'#d7e8ef',sample:'radial-gradient(circle, #6d9eae 17%, transparent 20%) 0 0 / 6px 6px'},
  {name:'信纸',base:'#fbf4de',detail:'#a58864',other:'#fffdf3',self:'#f2e6c8',sample:'repeating-linear-gradient(transparent 0 3px, #b9a582 3px 4px)'},
  {name:'星夜',base:'#eae5f2',detail:'#8f73b1',other:'#fbf8ff',self:'#e2d9f1',sample:'radial-gradient(ellipse, #ac91c6 10%, transparent 15%) 0 0 / 7px 8px'},
] as const
type Part={text:string}|{src:string;label:string;sticker:boolean}
const safeImage=/^(?:https?:\/\/|blob:|\/[^/]|data:image\/(?:png|jpe?g|gif|webp);base64,)/i
function imageFor(src:string,signal:AbortSignal):Promise<HTMLImageElement|null>{
  return new Promise(resolve=>{
    if(!safeImage.test(src)||signal.aborted){resolve(null);return}
    const img=new Image()
    img.crossOrigin='anonymous';img.referrerPolicy='no-referrer'
    let settled=false
    const done=(result:HTMLImageElement|null)=>{
      if(settled)return
      settled=true;clearTimeout(timer);signal.removeEventListener('abort',abort)
      img.onload=img.onerror=null
      if(!result)img.removeAttribute('src')
      resolve(result)
    }
    const abort=()=>done(null)
    const timer=window.setTimeout(abort,1800)
    signal.addEventListener('abort',abort,{once:true})
    img.onload=()=>done(img.naturalWidth&&img.naturalHeight?img:null)
    img.onerror=abort
    const local=isLocalMode()&&/^\/api\/attachments\/([a-z0-9-]{1,100})$/i.exec(src)
    if(local)void ensureLocalAttachment(local[1]).then(url=>{if(!settled){if(url)img.src=url;else abort()}}).catch(abort)
    else img.src=src
  })
}
function round(ctx:CanvasRenderingContext2D,x:number,y:number,w:number,h:number,r:number,color:string){
  ctx.beginPath()
  if(typeof ctx.roundRect==='function')ctx.roundRect(x,y,w,h,r)
  else ctx.rect(x,y,w,h)
  ctx.fillStyle=color;ctx.fill()
}
function wrap(ctx:CanvasRenderingContext2D,text:string,width:number){
  const lines:string[]=[]
  for(const para of text.trim().split('\n')){
    let line=''
    for(const char of Array.from(para)){
      if(line&&ctx.measureText(line+char).width>width){lines.push(line);line=''}
      line+=char
    }
    if(line)lines.push(line)
    else if(lines.length&&lines.at(-1)!=='')lines.push('')
  }
  return lines
}
function posterParts(message:PosterMessage,known?:ReadonlySet<string>):Part[]{
  return [
    ...groupStickerParts(message.content,known).flatMap<Part>(part=>typeof part==='string'
      ?part.trim()?[{text:part.trim().replace(/!\[([^\]]*)\]\([^\n]*?\)/g,(_,label)=>'〔'+(label||'图片')+'〕')}]:[]
      :[{src:part.src,label:part.alt,sticker:true}]),
    ...(message.attachments||[]).map(a=>a.src?{src:a.src,label:a.name,sticker:!!a.sticker}:{text:'〔'+a.name+'〕'}),
  ]
}
function sparkle(ctx:CanvasRenderingContext2D,x:number,y:number,size:number){
  ctx.beginPath()
  for(let i=0;i<8;i++){
    const angle=(i/4-.5)*Math.PI,r=i%2===0?size:size*.3
    const px=x+Math.cos(angle)*r,py=y+Math.sin(angle)*r
    if(i===0)ctx.moveTo(px,py);else ctx.lineTo(px,py)
  }
  ctx.closePath();ctx.fill()
}
function paintPaper(ctx:CanvasRenderingContext2D,w:number,h:number,paper:typeof papers[number],index:number){
  ctx.fillStyle=paper.base;ctx.fillRect(0,0,w,h)
  ctx.save();ctx.strokeStyle=paper.detail;ctx.fillStyle=paper.detail;ctx.lineWidth=2
  if(index===1){
    // Old stationery: a double printed frame, paper fibres, and corner ornaments.
    ctx.globalAlpha=.27;ctx.strokeRect(17,17,w-34,h-34);ctx.strokeRect(25,25,w-50,h-50)
    ctx.globalAlpha=.12
    for(let y=45;y<h-30;y+=17){
      const x=42+(y*29)%(w-105)
      ctx.fillRect(x,y,17+y%25,1)
    }
    ctx.globalAlpha=.54
    for(const x of [30,w-30])for(const y of [30,h-30])sparkle(ctx,x,y,9)
  }else if(index===2){
    ctx.globalAlpha=.18
    for(let y=37;y<h;y+=42)for(let x=26+(Math.floor(y/42)%2)*21;x<w;x+=42){
      ctx.beginPath();ctx.arc(x,y,3.1,0,Math.PI*2);ctx.fill()
    }
  }else if(index===3){
    ctx.globalAlpha=.2
    for(let y=120;y<h;y+=36){ctx.beginPath();ctx.moveTo(37,y);ctx.lineTo(w-37,y);ctx.stroke()}
    ctx.strokeStyle='#b76a66';ctx.globalAlpha=.3;ctx.beginPath();ctx.moveTo(34,41);ctx.lineTo(34,h-35);ctx.stroke()
  }else if(index===0){
    // Small confectionery marks framing clear space for the text.
    ctx.globalAlpha=.32
    for(let y=44,i=0;y<h-20;y+=112,i++)for(const x of [22+(i%2)*30,w-22-(i%2)*30]){
      ctx.fillStyle=['#c97594','#85a7b0','#d6aa60'][i%3];sparkle(ctx,x,y,7)
      ctx.beginPath();ctx.arc(x+(x>w/2?-13:13),y+11,2.5,0,Math.PI*2);ctx.fill()
    }
  }else{
    ctx.globalAlpha=.3
    for(let y=38,i=0;y<h-20;y+=89,i++)for(const x of [24+(i%2)*20,w-24-(i%2)*20])sparkle(ctx,x,y,i%3===0?9:4)
    ctx.beginPath();ctx.arc(w-66,52,13,-Math.PI*.3,Math.PI*1.35);ctx.stroke()
  }
  ctx.restore()
}
export function ChatPoster({messages,assistantName,userName,assistantAvatar,userAvatar,onClose,theme,stickerSources}:{messages:PosterMessage[];assistantName:string;userName:string;assistantAvatar?:string;userAvatar?:string;onClose:()=>void;theme?:CSSProperties;stickerSources?:ReadonlySet<string>}) {
  const canvas=useRef<HTMLCanvasElement>(null),panel=useRef<HTMLElement>(null)
  useDialogLayer(panel,onClose,{initialFocus:'.qj-poster-close',overlaySelector:'.qj-poster-overlay'})
  const [background,setBackground]=useState(0)
  const [notice,setNotice]=useState('')
  const [ready,setReady]=useState(false)
  const [loading,setLoading]=useState(false)
  const [bitmaps,setBitmaps]=useState<Map<string,HTMLImageElement>>(new Map())
  const rows=useMemo(()=>messages.map(message=>{
    const mine=message.role==='user'
    return {mine,name:message.authorName||(mine?userName:assistantName),avatar:message.avatar||(mine?userAvatar:assistantAvatar),parts:posterParts(message,message.stickerSources||stickerSources)}
  }),[messages,assistantName,userName,assistantAvatar,userAvatar,stickerSources])
  useEffect(()=>{
    const controller=new AbortController()
    setBitmaps(new Map())
    const avatars=[...new Set(rows.flatMap(row=>row.avatar?[row.avatar]:[]))].slice(0,20)
    const media=[...new Set(rows.flatMap(row=>row.parts.flatMap(part=>'src' in part?[part.src]:[])))].slice(0,36)
    const sources=[...new Set([...avatars,...media])]
    setLoading(sources.length>0)
    void (async()=>{
      const loaded=new Map<string,HTMLImageElement>()
      for(let i=0;i<sources.length&&!controller.signal.aborted;i+=6){
        const batch=sources.slice(i,i+6)
        const images=await Promise.all(batch.map(src=>imageFor(src,controller.signal)))
        images.forEach((img,index)=>{if(img)loaded.set(batch[index],img)})
      }
      if(!controller.signal.aborted){setBitmaps(loaded);setLoading(false)}
    })()
    return ()=>controller.abort()
  },[rows])
  useEffect(()=>{
    const el=canvas.current,ctx=el?.getContext('2d');if(!el||!ctx)return
    if(rows.reduce((n,row)=>n+row.parts.reduce((m,p)=>m+('text' in p?p.text.length:0),0),0)>24000){setReady(false);setNotice('选中的内容太长，请减少消息后重试。');el.width=1;el.height=1;return}
    const width=900,maxWidth=650,lineHeight=43,padding=23,paper=papers[background]
    ctx.font='30px sans-serif'
    const layout=rows.map(row=>{
      const parts=row.parts.length?row.parts:[{text:'〔消息〕'}]
      const items=parts.map(part=>{
        if('src' in part){
          const image=bitmaps.get(part.src)
          if(image){
            const scale=Math.min((part.sticker?150:500)/image.naturalWidth,(part.sticker?150:400)/image.naturalHeight,part.sticker?2:1)
            const w=Math.max(1,image.naturalWidth*scale),h=Math.max(1,image.naturalHeight*scale)
            return {image,w,h}
          }
        }
        const lines=wrap(ctx,'text' in part?part.text:'〔'+part.label+'〕',maxWidth-padding*2)
        const w=Math.min(maxWidth,Math.max(70,...lines.map(line=>ctx.measureText(line).width))+padding*2)
        return {lines,w,h:lines.length*lineHeight+padding*2}
      })
      return {...row,items,h:34+items.reduce((n,item)=>n+item.h+10,0)+31}
    })
    const height=Math.max(300,158+layout.reduce((n,row)=>n+row.h,0))
    if(height>10000){setReady(false);setNotice('选中的内容太长，请减少消息后重试。');el.width=1;el.height=1;return}
    el.width=width;el.height=height
    paintPaper(ctx,width,height,paper,background)
    ctx.fillStyle='#3b393d';ctx.textAlign='center';ctx.font='600 33px sans-serif';ctx.fillText('栖间 · 聊天片段',width/2,76)
    let y=122
    for(const row of layout){
      const ax=row.mine?width-103:37,by=y+29
      const image=row.avatar?bitmaps.get(row.avatar):null
      round(ctx,ax,by,62,62,22,paper.detail)
      if(image){
        const side=Math.min(image.naturalWidth,image.naturalHeight)
        ctx.save();ctx.clip();ctx.drawImage(image,(image.naturalWidth-side)/2,(image.naturalHeight-side)/2,side,side,ax,by,62,62);ctx.restore()
      }else{
        ctx.fillStyle='#fff';ctx.font='600 26px sans-serif';ctx.textAlign='center';ctx.fillText(Array.from(row.name)[0]||'·',ax+31,by+40)
      }
      const edge=row.mine?width-120:114
      ctx.textAlign=row.mine?'right':'left';ctx.font='600 22px sans-serif';ctx.fillStyle='#625862'
      ctx.fillText(row.name,edge,y+21,600)
      let top=by
      for(const item of row.items){
        const x=row.mine?edge-item.w:edge
        if(item.image){ctx.save();round(ctx,x,top,item.w,item.h,15,'transparent');ctx.clip();ctx.drawImage(item.image,x,top,item.w,item.h);ctx.restore()}
        else{
          round(ctx,x,top,item.w,item.h,24,row.mine?paper.self:paper.other)
          ctx.fillStyle='#29262a';ctx.font='30px sans-serif';ctx.textAlign='left';ctx.textBaseline='top'
          item.lines?.forEach((line,index)=>ctx.fillText(line,x+padding,top+padding+index*lineHeight,maxWidth-padding*2))
          ctx.textBaseline='alphabetic'
        }
        top+=item.h+10
      }
      y+=row.h
    }
    setReady(true);setNotice('')
  },[rows,background,bitmaps])
  async function save(){
    const el=canvas.current;if(!ready||!el||el.width<2)return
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
      <div className="qj-poster-preview"><canvas ref={canvas} aria-label="双方对话海报预览"/></div>
      <div className="qj-poster-controls" role="group" aria-label="海报背景">
        {papers.map((paper,index)=><button key={paper.name} type="button" onClick={()=>setBackground(index)} aria-pressed={background===index}>
          <span aria-hidden="true" style={{background:paper.sample,backgroundColor:paper.base,borderColor:paper.detail}}/>{paper.name}
        </button>)}
      </div>
      <button className="qj-poster-save" type="button" disabled={!ready||loading} onClick={()=>void save()}>{loading?'正在排版…':'保存图片'}</button>
      {notice&&<p role="status">{notice}</p>}
    </section>
  </div>
}
