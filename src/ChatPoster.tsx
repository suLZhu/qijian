import { useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from 'react'
import './ChatPoster.css'
import {IconClose} from './icons'
import {useDialogLayer} from './useDialogLayer'
import DOMPurify from 'dompurify'
import {chatStickerSource,isChatStickerMarkup} from './chatStickerDisplay.mjs'
import {CHAT_STICKER_URLS} from './chatStickerMap.mjs'
import {markdownToHtml} from './richText.mjs'
import {ensureLocalAttachment} from './localBackend.mjs'
import {isLocalMode} from './apiBase.mjs'
import {readCheckedImage,usesCheckedPostimage} from './checkedChatImage'

type PosterMessage = {role:string;authorName?:string;avatar?:string;stickerSources?:ReadonlySet<string>;content:string;attachments?:{name:string;src?:string;fallbackSrc?:string;sticker?:boolean}[]}
type Paper={name:string;file:string;base:string;detail:string;ink:string;nameInk:string;top:number;bottom:number;margin:number;minHeight?:number; protectedPaper?: {head:number;foot:number;gap:number}}
const papers:readonly Paper[]=[
  {name:'蓝格蜡笔',file:'crayon.webp',base:'#f1f3eb',detail:'#58758b',ink:'#352f2c',nameInk:'#515f68',top:152,bottom:90,margin:120},
  {name:'铃兰细线',file:'ink-simple.svg',base:'#f8f6ef',detail:'#54524d',ink:'#352f2c',nameInk:'#54524d',top:108,bottom:126,margin:122,protectedPaper:{head:.06,foot:.147,gap:22}},
  {name:'云边小橘',file:'tangerine-simple.svg',base:'#eef4f1',detail:'#537477',ink:'#352f2c',nameInk:'#48686a',top:108,bottom:126,margin:122,protectedPaper:{head:.06,foot:.147,gap:22}},
  {name:'雨后花窗',file:'flower-window.webp',base:'#f4f0e4',detail:'#5b6754',ink:'#352f2c',nameInk:'#515d4a',top:188,bottom:190,margin:190,minHeight:1220},
  {name:'星光小鲸',file:'starlight-simple.svg',base:'#141e32',detail:'#303e5d',ink:'#eef2ff',nameInk:'#cbd6ef',top:140,bottom:92,margin:122,protectedPaper:{head:.156,foot:.06,gap:22}},
]
const paperUrl=(paper:Paper)=>`${import.meta.env.BASE_URL}poster-papers/${paper.file}`
type Part={text:string}|{src:string;fallbackSrc?:string;label:string;sticker:boolean}
const safeImage=/^(?:https?:\/\/|blob:|\/[^/]|data:image\/(?:png|jpe?g|gif|webp);base64,)/i
const nativeStickerUrls=new Set(Object.values(CHAT_STICKER_URLS).map(chatStickerSource).filter(Boolean))
async function readPosterImage(src:string,signal:AbortSignal){
  const postimage=usesCheckedPostimage(src)
  const raw=postimage||nativeStickerUrls.has(src)?await readCheckedImage(src,signal):''
  return await imageFor(raw||(postimage?'':src),signal)
}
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
    const timer=window.setTimeout(abort,/^https?:\/\//i.test(src)?5000:2400)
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
      if(line&&ctx.measureText(line+char).width>width){
        // Move the preceding character with closing punctuation rather than
        // stretching the line or leaving a comma stranded at its start.
        if(/^[，。！？、；：…）】》」』,.!?;:]$/u.test(char)){
          const characters=Array.from(line)
          let cut=characters.length-1
          while(cut>0&&/^[，。！？、；：…）】》」』,.!?;:]$/u.test(characters[cut]))cut--
          const tail=characters.slice(cut).join('')
          if(cut>0&&ctx.measureText(tail+char).width<=width){
            lines.push(characters.slice(0,cut).join(''));line=tail
          }else{lines.push(line);line=''}
        }else{lines.push(line);line=''}
      }
      line+=char
    }
    if(line)lines.push(line)
    else if(lines.length&&lines.at(-1)!=='')lines.push('')
  }
  return lines
}
const blocks=new Set(['P','DIV','LI','UL','OL','BLOCKQUOTE','PRE','TR','DETAILS','SUMMARY','H1','H2','H3','H4','H5','H6'])
function posterParts(message:PosterMessage,known?:ReadonlySet<string>):Part[]{
  const parts:Part[]=[]
  // Match the chat's Markdown and sticker-name resolver; walk an inert, sanitized
  // fragment rather than printing raw image syntax or inserting HTML into the UI.
  const fragment=DOMPurify.sanitize(markdownToHtml(message.content,{softWrap:message.role==='assistant'}),{
    RETURN_DOM_FRAGMENT:true,
    ALLOWED_TAGS:['img','br','span','code','strong','em','del','a','td','th','table','thead','tbody',...Array.from(blocks,tag=>tag.toLowerCase())],
    ALLOWED_ATTR:['src','alt','title'],
    ALLOW_DATA_ATTR:false,
  })
  let text=''
  const flush=()=>{if(text.trim())parts.push({text:text.trim()});text=''}
  const walk=(node:Node)=>{
    if(node.nodeType===Node.TEXT_NODE){text+=node.textContent??'';return}
    if(node instanceof Element){
      if(node.tagName==='IMG'){
        const src=node.getAttribute('src')??'',label=node.getAttribute('alt')||'图片'
        if(safeImage.test(src)){
          flush();parts.push({src,label,sticker:isChatStickerMarkup({src,alt:label,title:node.getAttribute('title')},known)})
        }else text+='〔'+label+'〕'
        return
      }
      if(node.tagName==='BR'){text+='\n';return}
    }
    node.childNodes.forEach(walk)
    if(node instanceof Element&&blocks.has(node.tagName))text=text.trimEnd()+'\n\n'
  }
  walk(fragment);flush()
  for(const {src,fallbackSrc,name,sticker} of message.attachments??[]){
    parts.push(src?{src,fallbackSrc,label:name,sticker:!!sticker}:{text:'〔'+name+'〕'})
  }
  return parts
}
// Decorative caps are measured from the paper itself, never squeezed to fit
// the number of messages. The same measured bands drive both paint and layout.
function figureBands(paper:Paper,image:HTMLImageElement,width:number){
  const settings=paper.protectedPaper
  if(!settings)return null
  const scale=width/image.naturalWidth,sh=image.naturalHeight
  const head=Math.floor(sh*settings.head),foot=Math.floor(sh*settings.foot)
  return {head,foot,paintedHead:Math.ceil(head*scale),paintedFoot:Math.ceil(foot*scale),gap:settings.gap}
}
function paintPaper(ctx:CanvasRenderingContext2D,w:number,h:number,paper:Paper,image:HTMLImageElement){
  const sw=image.naturalWidth,sh=image.naturalHeight,naturalHeight=sh*w/sw
  ctx.fillStyle=paper.base;ctx.fillRect(0,0,w,h)
  const bands=figureBands(paper,image,w)
  if(bands){
    const {head,foot,paintedHead,paintedFoot}=bands
    ctx.drawImage(image,0,0,sw,head,0,0,w,paintedHead)
    ctx.drawImage(image,0,head,sw,sh-head-foot,0,paintedHead,w,h-paintedHead-paintedFoot)
    ctx.drawImage(image,0,sh-foot,sw,foot,0,h-paintedFoot,w,paintedFoot)
    return
  }
  if(h<=naturalHeight*1.06){ctx.drawImage(image,0,0,w,h);return}
  // Keep edge illustrations the same size on long exports; only extend the middle of the paper.
  const top=Math.floor(sh*.41),bottom=Math.floor(sh*.25),scale=w/sw
  const dt=Math.round(top*scale),db=Math.round(bottom*scale)
  ctx.drawImage(image,0,0,sw,top,0,0,w,dt)
  ctx.drawImage(image,0,top,sw,sh-top-bottom,0,dt,w,h-dt-db)
  ctx.drawImage(image,0,sh-bottom,sw,bottom,0,h-db,w,db)
}
export function ChatPoster({messages,assistantName,userName,assistantAvatar,userAvatar,onClose,theme,stickerSources}:{messages:PosterMessage[];assistantName:string;userName:string;assistantAvatar?:string;userAvatar?:string;onClose:()=>void;theme?:CSSProperties;stickerSources?:ReadonlySet<string>}) {
  const canvas=useRef<HTMLCanvasElement>(null),panel=useRef<HTMLElement>(null)
  useDialogLayer(panel,onClose,{initialFocus:'.qj-poster-close',overlaySelector:'.qj-poster-overlay'})
  const [background,setBackground]=useState(0)
  const paper=papers[background]
  const [paperBitmap,setPaperBitmap]=useState<{index:number;image:HTMLImageElement|null}>()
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
    const fallbacks=new Map(rows.flatMap(row=>row.parts.flatMap(part=>'src' in part&&part.fallbackSrc?[[part.src,part.fallbackSrc] as const]:[])))
    const sources=[...new Set([...media,...avatars])]
    setLoading(sources.length>0)
    void (async()=>{
      const loaded=new Map<string,HTMLImageElement>()
      for(let i=0;i<sources.length&&!controller.signal.aborted;i+=4){
        const batch=sources.slice(i,i+4)
        const images=await Promise.all(batch.map(async src=>
          await readPosterImage(src,controller.signal)||(fallbacks.get(src)?await imageFor(fallbacks.get(src)!,controller.signal):null)
        ))
        images.forEach((img,index)=>{if(img)loaded.set(batch[index],img)})
      }
      if(!controller.signal.aborted){setBitmaps(loaded);setLoading(false)}
    })()
    return ()=>controller.abort()
  },[rows])
  useEffect(()=>{
    const controller=new AbortController()
    setNotice('')
    void imageFor(paperUrl(paper),controller.signal).then(image=>{
      if(!controller.signal.aborted)setPaperBitmap({index:background,image})
    })
    return ()=>controller.abort()
  },[paper,background])
  useLayoutEffect(()=>{
    const el=canvas.current,ctx=el?.getContext('2d');if(!el||!ctx)return
    if(rows.reduce((n,row)=>n+row.parts.reduce((m,p)=>m+('text' in p?p.text.length:0),0),0)>24000){setReady(false);setNotice('选中的内容太长，请减少消息后重试。');el.width=1;el.height=1;return}
    if(paperBitmap?.index!==background||!paperBitmap.image){setReady(false);el.width=1;el.height=1;return}
    const width=900,lineHeight=41,paragraphGap=12,partGap=8,rowGap=32,nameHeight=42,avatarSize=47,margin=paper.margin
    const edgeInset=margin+63,maxWidth=width-2*edgeInset
    ctx.font='29px sans-serif'
    const layout=rows.map(row=>{
      const parts=row.parts.length?row.parts:[{text:'〔消息〕'}]
      const items=parts.map(part=>{
        if('src' in part){
          const image=bitmaps.get(part.src)
          if(image){
            const scale=Math.min(Math.min(maxWidth,part.sticker?150:500)/image.naturalWidth,(part.sticker?150:400)/image.naturalHeight,part.sticker?2:1)
            const w=Math.max(1,image.naturalWidth*scale),h=Math.max(1,image.naturalHeight*scale)
            return {image,w,h}
          }
        }
        const lines:{text:string;y:number}[]=[]
        let h=0
        for(const line of wrap(ctx,'text' in part?part.text:'〔'+part.label+'〕',maxWidth)){
          if(line){lines.push({text:line,y:h});h+=lineHeight}
          else h+=paragraphGap
        }
        const w=Math.min(maxWidth,Math.max(1,...lines.map(line=>ctx.measureText(line.text).width)))
        return {lines,w,h}
      })
      // Count parts' gaps only between parts, not again after the last item.
      const contentHeight=items.reduce((sum,item,index)=>sum+item.h+(index?partGap:0),0)
      return {...row,items,h:nameHeight+Math.max(avatarSize,contentHeight)+rowGap}
    })
    const bands=figureBands(paper,paperBitmap.image,width)
    const topInset=Math.max(paper.top,bands?bands.paintedHead+bands.gap:0)
    const bottomInset=Math.max(paper.bottom,bands?bands.paintedFoot+bands.gap:0)
    const height=Math.ceil(Math.max(paper.minHeight??915,topInset+bottomInset+layout.reduce((n,row)=>n+row.h,0)-(layout.length?rowGap:0)))
    if(height>10000){setReady(false);setNotice('选中的内容太长，请减少消息后重试。');el.width=1;el.height=1;return}
    el.width=width;el.height=height
    paintPaper(ctx,width,height,paper,paperBitmap.image)
    let y=topInset
    for(const [index,row] of layout.entries()){
      const ax=row.mine?width-margin-avatarSize:margin,by=y+nameHeight
      const image=row.avatar?bitmaps.get(row.avatar):null
      round(ctx,ax,by,avatarSize,avatarSize,24,paper.detail)
      if(image){
        const side=Math.min(image.naturalWidth,image.naturalHeight)
        ctx.save();ctx.clip();ctx.drawImage(image,(image.naturalWidth-side)/2,(image.naturalHeight-side)/2,side,side,ax,by,avatarSize,avatarSize);ctx.restore()
      }else{
        ctx.fillStyle='#fff';ctx.font='600 26px sans-serif';ctx.textAlign='center';ctx.fillText(Array.from(row.name)[0]||'·',ax+23.5,by+32)
      }
      const edge=row.mine?width-edgeInset:edgeInset
      ctx.textAlign=row.mine?'right':'left';ctx.font='600 22px sans-serif';ctx.fillStyle=paper.nameInk
      ctx.fillText(row.name,edge,y+21,maxWidth)
      let top=by
      for(const item of row.items){
        const x=edgeInset
        if(item.image)ctx.drawImage(item.image,x,top,item.w,item.h)
        else{
          ctx.fillStyle=paper.ink;ctx.font='29px sans-serif';ctx.textAlign='left';ctx.textBaseline='top'
          item.lines?.forEach(line=>ctx.fillText(line.text,edgeInset,top+line.y,maxWidth))
          ctx.textBaseline='alphabetic'
        }
        top+=item.h+partGap
      }
      if(index<layout.length-1){
        const dividerY=Math.floor(y+row.h-rowGap/2)+.5
        ctx.save()
        ctx.strokeStyle=paper.nameInk;ctx.globalAlpha=.30;ctx.lineWidth=1
        ctx.beginPath();ctx.moveTo(edgeInset,dividerY);ctx.lineTo(width-edgeInset,dividerY);ctx.stroke()
        ctx.restore()
      }
      y+=row.h
    }
    setReady(true)
    const missed=rows.reduce((sum,row)=>sum+row.parts.filter(part=>'src' in part&&!bitmaps.has(part.src)).length,0)
    setNotice(!loading&&missed?missed+' 张图片或表情没加载到，暂用名称代替。':'')
  },[rows,background,bitmaps,paper,paperBitmap,loading])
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
        {papers.map((paper,index)=><button key={paper.name} type="button" onClick={()=>{if(index!==background){setReady(false);setBackground(index)}}} aria-pressed={background===index}>
          <span aria-hidden="true" style={{backgroundImage:`url(${paperUrl(paper)})`,backgroundColor:paper.base,borderColor:paper.detail}}/>{paper.name}
        </button>)}
      </div>
      <button className="qj-poster-save" type="button" disabled={!ready||loading} onClick={()=>void save()}>{loading||paperBitmap?.index!==background?'正在排版…':'保存图片'}</button>
      {(notice||(paperBitmap?.index===background&&!paperBitmap.image?'底纸读取失败，请切换底纸后重试。':''))&&<p role="status">{notice||'底纸读取失败，请切换底纸后重试。'}</p>}
    </section>
  </div>
}
