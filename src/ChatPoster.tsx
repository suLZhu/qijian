import { useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from 'react'
import {recordFailure} from './useFailureNotice'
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
type FolioStyle={left:number;right:number;bubbles?:readonly [string,string];alternating?:boolean;footer?:'pair'|'number';avatar?:boolean}
type Paper={name:string;file:string;base:string;detail:string;ink:string;nameInk:string;top:number;bottom:number;margin:number;folio?:FolioStyle; protectedPaper?: {head:number;foot:number;gap:number}}
const papers:readonly Paper[]=[
  {name:'星光小鲸',file:'starlight-simple.svg',base:'#141e32',detail:'#303e5d',ink:'#eef2ff',nameInk:'#cbd6ef',top:140,bottom:92,margin:122,protectedPaper:{head:.156,foot:.06,gap:22}},
  {name:'双角邮笺',file:'folio-ginkgo.webp',base:'#faf8f0',detail:'#84937a',ink:'#343b32',nameInk:'#506552',top:238,bottom:218,margin:148,folio:{left:205,right:711,avatar:true,footer:'pair'}},
  {name:'疏雨',file:'folio-rain.webp',base:'#f5f1e8',detail:'#778071',ink:'#32382e',nameInk:'#515849',top:240,bottom:275,margin:120,folio:{left:153,right:747,bubbles:['#dce1d4','#e7e4dd'],alternating:true,footer:'number'}},
  {name:'紫藤落笺',file:'folio-wisteria.webp',base:'#fcf8f0',detail:'#ab91af',ink:'#4a3b50',nameInk:'#5c4964',top:252,bottom:212,margin:196,folio:{left:239,right:675,bubbles:['#f3e9ec','#f5edf4']}},
  {name:'科技几何',file:'folio-geometry.webp',base:'#fcf6f0',detail:'#3079b7',ink:'#252d35',nameInk:'#343b42',top:240,bottom:208,margin:128,folio:{left:168,right:732,bubbles:['#fce8dc','#e5edf7'],alternating:true,footer:'number'}},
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
function classicPageBounds(paper:Paper,art:HTMLImageElement,width:number){
  const bands=figureBands(paper,art,width)
  const natural=art.naturalHeight*width/art.naturalWidth
  return {
    top:Math.max(paper.top,bands?bands.paintedHead+bands.gap:0),
    bottom:Math.max(paper.bottom,bands?bands.paintedFoot+bands.gap:0),
    min:920,
    max:bands?1580:Math.ceil(natural),
    natural,bands,
  }
}
function paintClassicPaper(ctx:CanvasRenderingContext2D,w:number,h:number,paper:Paper,image:HTMLImageElement,bounds:ReturnType<typeof classicPageBounds>){
  ctx.fillStyle=paper.base;ctx.fillRect(0,0,w,h)
  const {bands,natural}=bounds
  const sw=image.naturalWidth,sh=image.naturalHeight,scale=w/sw
  if(bands){
    const {head,foot}=bands
    // The three line-art papers already have a solid middle color.
    ctx.drawImage(image,0,0,sw,head,0,0,w,head*scale)
    ctx.drawImage(image,0,sh-foot,sw,foot,0,h-foot*scale,w,foot*scale)
    return
  }
  if(h>=natural){
    paintExtendedPaper(ctx,w,h,Math.ceil(natural),Math.floor(natural*.5),
      dy=>ctx.drawImage(image,0,dy,w,natural))
    return
  }
  // Both halves retain the exact source aspect. Remove a quiet band from
  // the middle and feather only the join; never scale the artwork vertically.
  const cutAt=Math.floor(h*.43)
  ctx.drawImage(image,0,0,w,natural)
  const moved=h-natural,feather=30
  for(let i=0;i<feather;i+=2){
    const y=cutAt-feather+i
    ctx.globalAlpha=(i+2)/feather
    ctx.drawImage(image,0,(y-moved)/scale,sw,2/scale,0,y,w,2)
  }
  ctx.globalAlpha=1
  ctx.drawImage(image,0,(cutAt-moved)/scale,sw,(h-cutAt)/scale,0,cutAt,w,h-cutAt)
}
// Keep the original artwork at 1:1 output scale above and below the
// insertion. Only a new middle strip is added; no illustration is resized.
function paintExtendedPaper(ctx:CanvasRenderingContext2D,width:number,height:number,baseHeight:number,
  cut:number,paint:(offset:number)=>void){
  const extra=height-baseHeight
  if(extra<=0){paint(0);return}
  const clip=(y:number,h:number,offset:number)=>{
    ctx.save();ctx.beginPath();ctx.rect(0,y,width,h);ctx.clip();paint(offset);ctx.restore()
  }
  clip(0,cut,0)
  const seam=document.createElement('canvas');seam.width=width;seam.height=1
  const sample=seam.getContext('2d')
  if(sample){
    sample.drawImage(ctx.canvas,0,cut-1,width,1,0,0,width,1)
    const pattern=ctx.createPattern(seam,'repeat-y')
    if(pattern){ctx.fillStyle=pattern;ctx.fillRect(0,cut,width,extra)}
  }
  clip(cut+extra,baseHeight-cut,extra)
}
type PosterRow={mine:boolean;name:string;avatar?:string;parts:Part[]}
type FolioItem={text:string;at:number}|{image:HTMLImageElement;at:number;w:number;h:number}
type FolioRow={person:PosterRow;continued:boolean;items:FolioItem[];h:number}
const FOLIO={width:900,height:1340,heading:57,line:39,gap:29,padding:15}
const FOLIO_PAGE_ROWS=4
// A sheet is four messages as a unit: lengthen the paper instead of moving
// a long message to the next sheet. Only an essay group taller than a safe
// canvas gets a continuation sheet.
const MAX_FOUR_ROW_HEIGHT=14000
const FOLIO_SPACING=[
  {heading:FOLIO.heading,line:FOLIO.line,gap:FOLIO.gap,part:9,paragraph:12,media:1},
  {heading:53,line:37,gap:23,part:7,paragraph:10,media:.87},
  {heading:49,line:34,gap:19,part:6,paragraph:8,media:.62},
] as const
const CLASSIC_SPACING=[
  {heading:42,line:41,gap:32,part:8,paragraph:12,media:1},
  {heading:42,line:38,gap:25,part:7,paragraph:10,media:.88},
  {heading:42,line:35,gap:20,part:6,paragraph:8,media:.68},
] as const
type FolioSpacing={heading:number;line:number;gap:number;part:number;paragraph:number;media:number}
type FolioPage={rows:FolioRow[];spacing:FolioSpacing;height?:number}
type FolioAtom={text:string;h:number;space:number;breakBefore?:boolean}|{image:HTMLImageElement;w:number;h:number;space:number;breakBefore:true}
function folioTextWidth(style:FolioStyle){
  return style.right-style.left-(style.bubbles?2*FOLIO.padding:0)
}
function layoutFolio(ctx:CanvasRenderingContext2D,rows:PosterRow[],bitmaps:Map<string,HTMLImageElement>,paper:Paper,art:HTMLImageElement){
  const style=paper.folio,classic=!style
  const bounds=classic?classicPageBounds(paper,art,FOLIO.width):null
  const available=bounds?bounds.max-bounds.top-bounds.bottom-18:FOLIO.height-paper.top-paper.bottom
  const maxWidth=style?folioTextWidth(style):FOLIO.width-2*(paper.margin+63)
  const spacingOptions=classic?CLASSIC_SPACING:FOLIO_SPACING
  const minBody=classic?47:0
  const pages:FolioPage[]=[]
  ctx.font=classic?'29px sans-serif':'30px sans-serif'
  function makeAtoms(person:PosterRow,spacing:FolioSpacing){
    const atoms:FolioAtom[]=[]
    for(const [index,part] of (person.parts.length?person.parts:[{text:'〔消息〕'}]).entries()){
      const image='src' in part?bitmaps.get(part.src):undefined
      if(image&&'src' in part){
        const stickerSize=classic?150:145
        const fit=Math.min((part.sticker?stickerSize:classic?Math.min(maxWidth,500):maxWidth)/image.naturalWidth,(part.sticker?stickerSize:classic?400:365)/image.naturalHeight,part.sticker?2:1)
        // Preserve aspect ratio. Compact pages may trim large stickers and
        // photos, but never enlarge or further shrink already-small images.
        const floor=part.sticker?90:180
        const scale=Math.min(fit,Math.max(fit*spacing.media,floor/Math.max(image.naturalWidth,image.naturalHeight)))
        atoms.push({image,w:image.naturalWidth*scale,h:image.naturalHeight*scale,space:index?spacing.part:0,breakBefore:true})
      }else{
        let space=index?spacing.part:0,start=index>0
        for(const text of wrap(ctx,'text' in part?part.text:'〔'+part.label+'〕',maxWidth)){
          if(!text){space=spacing.paragraph;start=true;continue}
          atoms.push({text,h:spacing.line,space,breakBefore:start});space=0;start=false
        }
      }
    }
    if(!atoms.length)atoms.push({text:'〔消息〕',h:spacing.line,space:0})
    return atoms
  }
  function rowHeight(atoms:FolioAtom[],spacing:FolioSpacing){
    return spacing.heading+Math.max(minBody,atoms.reduce((n,a,i)=>n+a.h+(i?a.space:0),0))
  }
  function segment(person:PosterRow,atoms:FolioAtom[],start:number,end:number,spacing:FolioSpacing):FolioRow{
    let y=spacing.heading
    const items:FolioItem[]=[]
    for(let i=start;i<end;i++){
      const a=atoms[i];if(i>start)y+=a.space
      items.push('text' in a?{text:a.text,at:y}:{image:a.image,at:y,w:a.w,h:a.h})
      y+=a.h
    }
    return {person,items,h:Math.max(y,spacing.heading+minBody),continued:start>0}
  }
  for(let offset=0;offset<rows.length;offset+=FOLIO_PAGE_ROWS){
    const group=rows.slice(offset,offset+FOLIO_PAGE_ROWS)
    let packed=false
    let compact: {spacing:FolioSpacing; layouts:FolioAtom[][]; needed:number}|undefined
    // Measure the whole four-message sheet before giving up on a fourth
    // message. Keep the font and the decorative paper exactly the same.
    for(const spacing of spacingOptions){
      const layouts=group.map(person=>makeAtoms(person,spacing))
      const needed=layouts.reduce((n,a)=>n+rowHeight(a,spacing),spacing.gap*(group.length-1))
      if(needed<=available){
        pages.push({rows:group.map((person,i)=>segment(person,layouts[i],0,layouts[i].length,spacing)),spacing})
        packed=true
        break
      }
      compact={spacing,layouts,needed}
    }
    if(packed)continue
    // Four selected messages are a page as a unit. If they don't fit in
    // the original template, lengthen the middle instead of moving row 4.
    if(compact){
      const {spacing,layouts,needed}=compact
      const caps=bounds?bounds.top+bounds.bottom+18:paper.top+paper.bottom+7
      const height=Math.ceil(caps+needed)
      if(height<=MAX_FOUR_ROW_HEIGHT){
        pages.push({rows:group.map((person,i)=>segment(person,layouts[i],0,layouts[i].length,spacing)),spacing,height})
        continue
      }
    }
    // An exceptionally long group gets a continuation sheet rather than
    // tiny type, clipped content, or a fourth message silently moving groups.
    const spacing=spacingOptions[0]
    let page:FolioPage={rows:[],spacing},used=0
    function flush(){if(page.rows.length){pages.push(page);page={rows:[],spacing};used=0}}
    for(const person of group){
      const atoms=makeAtoms(person,spacing)
      if(page.rows.length&&used+spacing.gap+rowHeight(atoms,spacing)>available)flush()
      let cursor=0
      while(cursor<atoms.length){
        const gap=page.rows.length?spacing.gap:0
        let end=cursor,h=spacing.heading
        while(end<atoms.length){
          const a=atoms[end],next=h+a.h+(end>cursor?a.space:0)
          if(used+gap+Math.max(next,spacing.heading+minBody)>available)break
          h=next;end++
        }
        if(end===cursor){
          if(page.rows.length){flush();continue}
          end++ // Every supported atom fits; always progress on a future paper.
        }
        if(end<atoms.length){
          // Prefer a nearby paragraph boundary; never cut an image.
          for(let back=end;back>Math.max(cursor+1,end-4);back--){
            if(atoms[back]?.breakBefore){end=back;break}
          }
        }
        const row=segment(person,atoms,cursor,end,spacing)
        page.rows.push(row);used+=gap+row.h;cursor=end
        if(cursor<atoms.length)flush()
      }
    }
    flush()
  }
  return pages.length?pages:[{rows:[],spacing:spacingOptions[0]}]
}
function drawFolio(canvas:HTMLCanvasElement,art:HTMLImageElement,page:FolioPage,index:number,count:number,bitmaps:Map<string,HTMLImageElement>,paper:Paper,style:FolioStyle){
  const {width,padding}=FOLIO, height=page.height??FOLIO.height
  const {rows,spacing:{gap,line}}=page
  const {left,right}=style, maxWidth=folioTextWidth(style)
  canvas.width=width;canvas.height=height
  const ctx=canvas.getContext('2d');if(!ctx)return
  ctx.fillStyle=paper.base;ctx.fillRect(0,0,width,height)
  // A fixed aspect crop preserves the artwork proportions on every page.
  const scale=Math.max(width/art.naturalWidth,FOLIO.height/art.naturalHeight)
  const artWidth=art.naturalWidth*scale,artHeight=art.naturalHeight*scale
  paintExtendedPaper(ctx,width,height,FOLIO.height,Math.floor(FOLIO.height*.53),
    dy=>ctx.drawImage(art,(width-artWidth)/2,(FOLIO.height-artHeight)/2+dy,artWidth,artHeight))
  let y=paper.top
  // Let a full page of short notes breathe like the approved previews without
  // changing font size, page capacity or the spacing on continuation pages.
  const unused=height-paper.top-paper.bottom-rows.reduce((n,row)=>n+row.h,0)
  const rowGap=!page.height&&style.bubbles&&rows.length>=3?Math.max(gap,Math.min(105,Math.floor(unused/(rows.length-1)))):gap
  for(const [i,row] of rows.entries()){
    const {person}=row, alignRight=!!style.alternating&&!person.mine
    const ink=style.avatar&&person.mine?'#855f4d':paper.nameInk
    if(style.avatar){
      const size=35, ax=left-49, ay=y+4
      round(ctx,ax,ay,size,size,18,person.mine?'#efe3d5':'#e3e9d8')
      const avatar=person.avatar&&bitmaps.get(person.avatar)
      if(avatar){
        const side=Math.min(avatar.naturalWidth,avatar.naturalHeight)
        ctx.save();ctx.clip();ctx.drawImage(avatar,(avatar.naturalWidth-side)/2,(avatar.naturalHeight-side)/2,side,side,ax,ay,size,size);ctx.restore()
      }else{
        ctx.textAlign='center';ctx.textBaseline='middle';ctx.font='18px sans-serif';ctx.fillStyle=ink
        ctx.fillText(Array.from(person.name).at(-1)||'·',ax+size/2,ay+size/2+1)
      }
    }
    const inset=style.bubbles?padding:0
    ctx.textAlign=alignRight?'right':'left';ctx.textBaseline='top';ctx.fillStyle=ink;ctx.font='500 24px sans-serif'
    ctx.fillText(person.name+(row.continued?'（续）':''),alignRight?right-inset:left+inset,y+7,maxWidth)
    ctx.textAlign='left';ctx.font='30px sans-serif'
    for(let j=0;j<row.items.length;){
      const item=row.items[j]
      if(!('text' in item)){
        ctx.drawImage(item.image,alignRight?right-item.w:left,y+item.at,item.w,item.h)
        j++;continue
      }
      const textItems=[item]
      while(++j<row.items.length){
        const next=row.items[j];if(!('text' in next))break
        textItems.push(next)
      }
      const textWidth=Math.min(maxWidth,Math.ceil(Math.max(...textItems.map(part=>ctx.measureText(part.text).width))))
      const x=alignRight?right-inset-textWidth:left+inset
      if(style.bubbles){
        const bubbleHeight=textItems[textItems.length-1].at-item.at+line+2
        round(ctx,x-padding,y+item.at-5,textWidth+padding*2,bubbleHeight,14,style.bubbles[person.mine?0:1])
      }
      ctx.fillStyle=paper.ink
      for(const part of textItems)ctx.fillText(part.text,x,y+part.at,maxWidth)
    }
    y+=row.h
    if(i<rows.length-1){
      if(!style.bubbles){
        ctx.strokeStyle='#d6d9c9';ctx.lineWidth=1
        ctx.beginPath();ctx.moveTo(left,y+gap/2);ctx.lineTo(right,y+gap/2);ctx.stroke()
      }
      y+=rowGap
    }
  }
  if(style.footer){
    const pair=style.footer==='pair',number=String(index+1).padStart(2,'0')
    ctx.textAlign='center';ctx.textBaseline='middle';ctx.font='20px sans-serif'
    ctx.fillStyle=pair?'#68735d':paper.file==='folio-geometry.webp'?'#d43d28':paper.nameInk
    ctx.fillText(pair?number+'  /  '+String(count).padStart(2,'0'):number,width/2,(pair?1262:1300)+height-FOLIO.height)
  }
}
function drawClassicFolio(canvas:HTMLCanvasElement,art:HTMLImageElement,page:FolioPage,bitmaps:Map<string,HTMLImageElement>,paper:Paper){
  const width=FOLIO.width,avatarSize=47,margin=paper.margin
  const edgeInset=margin+63,maxWidth=width-2*edgeInset
  const {rows,spacing:{gap,heading}}=page
  const bounds=classicPageBounds(paper,art,width)
  const content=rows.reduce((n,row)=>n+row.h,0)+Math.max(0,rows.length-1)*gap
  const min=bounds.min+Math.max(0,rows.length-1)*64
  const height=page.height??Math.min(bounds.max,Math.ceil(Math.max(min,bounds.top+bounds.bottom+content+18)))
  canvas.width=width;canvas.height=height
  const ctx=canvas.getContext('2d');if(!ctx)return
  paintClassicPaper(ctx,width,height,paper,art,bounds)
  let y=bounds.top
  for(const [index,row] of rows.entries()){
    const {person}=row
    const ax=person.mine?width-margin-avatarSize:margin,by=y+heading
    round(ctx,ax,by,avatarSize,avatarSize,24,paper.detail)
    const avatar=person.avatar&&bitmaps.get(person.avatar)
    if(avatar){
      const side=Math.min(avatar.naturalWidth,avatar.naturalHeight)
      ctx.save();ctx.clip();ctx.drawImage(avatar,(avatar.naturalWidth-side)/2,(avatar.naturalHeight-side)/2,side,side,ax,by,avatarSize,avatarSize);ctx.restore()
    }else{
      ctx.fillStyle='#fff';ctx.font='600 26px sans-serif';ctx.textAlign='center';ctx.textBaseline='alphabetic'
      ctx.fillText(Array.from(person.name)[0]||'·',ax+23.5,by+32)
    }
    const edge=person.mine?width-edgeInset:edgeInset
    ctx.textAlign=person.mine?'right':'left';ctx.textBaseline='alphabetic';ctx.font='600 22px sans-serif';ctx.fillStyle=paper.nameInk
    ctx.fillText(person.name+(row.continued?'（续）':''),edge,y+21,maxWidth)
    ctx.fillStyle=paper.ink;ctx.font='29px sans-serif';ctx.textAlign='left';ctx.textBaseline='top'
    for(const item of row.items){
      if('text' in item)ctx.fillText(item.text,edgeInset,y+item.at,maxWidth)
      else ctx.drawImage(item.image,edgeInset,y+item.at,item.w,item.h)
    }
    y+=row.h
    if(index<rows.length-1){
      const dividerY=Math.floor(y+gap/2)+.5
      ctx.save();ctx.strokeStyle=paper.nameInk;ctx.globalAlpha=.30;ctx.lineWidth=1
      ctx.beginPath();ctx.moveTo(edgeInset,dividerY);ctx.lineTo(width-edgeInset,dividerY);ctx.stroke()
      ctx.restore()
      y+=gap
    }
  }
}
export function ChatPoster({messages,assistantName,userName,assistantAvatar,userAvatar,onClose,theme,stickerSources}:{messages:PosterMessage[];assistantName:string;userName:string;assistantAvatar?:string;userAvatar?:string;onClose:()=>void;theme?:CSSProperties;stickerSources?:ReadonlySet<string>}) {
  const canvas=useRef<HTMLCanvasElement>(null),panel=useRef<HTMLElement>(null)
  useDialogLayer(panel,onClose,{initialFocus:'.qj-poster-close',overlaySelector:'.qj-poster-overlay'})
  const [background,setBackground]=useState(0)
  const [pageIndex,setPageIndex]=useState(0),[pageCount,setPageCount]=useState(1),[savingAll,setSavingAll]=useState(false)
  const folioRender=useRef<((canvas:HTMLCanvasElement,index:number)=>void)|null>(null)
  const finger=useRef<{x:number;y:number}|null>(null)
  const nativeGallery=typeof (globalThis as any).AiHomeSystem?.saveImageToGallery==='function'
  function go(delta:number){setPageIndex(index=>Math.max(0,Math.min(pageCount-1,index+delta)))}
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
    folioRender.current=null
    if(rows.length>160||rows.reduce((n,row)=>n+row.parts.reduce((m,p)=>m+('text' in p?p.text.length:0),0),0)>24000){setReady(false);setNotice(recordFailure('选中的内容太长，请减少消息后重试。','聊天海报'));el.width=1;el.height=1;return}
    if(paperBitmap?.index!==background||!paperBitmap.image){setReady(false);el.width=1;el.height=1;return}
    const image=paperBitmap.image,style=paper.folio,pages=layoutFolio(ctx,rows,bitmaps,paper,image)
    const index=Math.min(pageIndex,pages.length-1)
    setPageIndex(index);setPageCount(pages.length)
    const render=(target:HTMLCanvasElement,i:number)=>{
      if(style)drawFolio(target,image,pages[i],i,pages.length,bitmaps,paper,style)
      else drawClassicFolio(target,image,pages[i],bitmaps,paper)
    }
    folioRender.current=render;render(el,index)
    setReady(true)
    const missed=rows.reduce((sum,row)=>sum+row.parts.filter(part=>'src' in part&&!bitmaps.has(part.src)).length,0)
    setNotice(!loading&&missed?recordFailure(missed+' 张图片或表情没加载到，暂用名称代替。','聊天海报'):'')
  },[rows,background,bitmaps,paper,paperBitmap,loading,pageIndex])
  async function save(){
    const el=canvas.current;if(!ready||!el||el.width<2)return
    try{
      const data=el.toDataURL('image/png'), name='qijian-chat-'+Date.now()+(paper.folio||pageCount>1?'-'+String(pageIndex+1).padStart(2,'0'):'')+'.png'
      const native=(globalThis as any).AiHomeSystem
      if(native){if(typeof native.saveImageToGallery!=='function')throw Error('当前 APK 不支持保存相册，请更新后重试');const result=JSON.parse(native.saveImageToGallery(name,data.slice(data.indexOf(',')+1)));if(!result.ok)throw Error(result.error||'保存失败');setNotice('已保存到相册')}
      else{const a=document.createElement('a');a.href=data;a.download=name;a.click();setNotice('图片已开始下载')}
    }catch(error){setNotice(recordFailure(error instanceof Error?error.message:'保存失败','聊天海报'))}
  }
  async function saveEveryPage(){
    const render=folioRender.current
    const native=(globalThis as any).AiHomeSystem
    if(!ready||loading||savingAll||!render||!nativeGallery)return
    setSavingAll(true)
    const tmp=document.createElement('canvas'),prefix='qijian-letter-'+Date.now()
    let done=0
    try{
      for(let i=0;i<pageCount;i++){
        render(tmp,i)
        const data=tmp.toDataURL('image/png')
        const result=JSON.parse(native.saveImageToGallery(prefix+'-'+String(i+1).padStart(2,'0')+'.png',data.slice(data.indexOf(',')+1)))
        if(!result.ok)throw Error(result.error||'保存失败')
        done++
        await new Promise(resolve=>setTimeout(resolve,0))
      }
      setNotice('已保存 '+done+' 张到相册')
    }catch(error){setNotice(recordFailure('已保存 '+done+'/'+pageCount+' 张，'+(error instanceof Error?error.message:'保存失败'),'聊天海报'))}
    finally{tmp.width=tmp.height=1;setSavingAll(false)}
  }
  return <div className="qj-poster-overlay assistant-theme-scope" style={theme} onClick={event=>{if(event.target===event.currentTarget)onClose()}}>
    <section className="qj-poster" role="dialog" aria-modal="true" aria-label="聊天海报" ref={panel} tabIndex={-1}>
      <header><b>聊天海报</b><button data-icon-action="" type="button" className="qj-poster-close" onClick={onClose} aria-label="关闭海报"><IconClose size={16}/></button></header>
      <div className={'qj-poster-preview'+(paper.folio||pageCount>1?' is-folio':'')}
        onTouchStart={event=>{const p=event.touches[0]; finger.current=pageCount>1&&event.touches.length===1?{x:p.clientX,y:p.clientY}:null}}
        onTouchCancel={()=>{finger.current=null}}
        onTouchEnd={event=>{const start=finger.current,p=event.changedTouches[0];finger.current=null
          if(!start||!p||savingAll)return
          const dx=p.clientX-start.x,dy=p.clientY-start.y
          if(Math.abs(dx)>42&&Math.abs(dx)>Math.abs(dy)*1.35)go(dx<0?1:-1)
        }}><canvas ref={canvas} aria-label="双方对话海报预览"/></div>
      {(paper.folio||pageCount>1)&&ready&&<div className="qj-poster-pages" aria-label="信纸翻页">
        <button type="button" disabled={pageIndex===0||savingAll} onClick={()=>go(-1)}>上一页</button>
        <span aria-live="polite">{pageIndex+1} / {pageCount}</span>
        <button type="button" disabled={pageIndex>=pageCount-1||savingAll} onClick={()=>go(1)}>下一页</button>
      </div>}
      <div className="qj-poster-controls" role="group" aria-label="海报背景">
        {papers.map((paper,index)=><button key={paper.name} type="button" onClick={()=>{if(index!==background&&!savingAll){setReady(false);setPageIndex(0);setPageCount(1);setBackground(index)}}} aria-pressed={background===index}>
          <span aria-hidden="true" style={{backgroundImage:`url(${paperUrl(paper)})`,backgroundColor:paper.base,borderColor:paper.detail}}/>{paper.name}
        </button>)}
      </div>
      <div className="qj-poster-save-row">
        <button className="qj-poster-save" type="button" disabled={!ready||loading||savingAll} onClick={()=>void save()}>{loading||paperBitmap?.index!==background?'正在排版…':(paper.folio||pageCount>1)?'保存本页':'保存图片'}</button>
        {nativeGallery&&pageCount>1&&<button className="qj-poster-save" type="button" disabled={!ready||loading||savingAll} onClick={()=>void saveEveryPage()}>{savingAll?'保存中…':'保存全部'}</button>}
      </div>
      {(notice||(paperBitmap?.index===background&&!paperBitmap.image?'底纸读取失败，请切换底纸后重试。':''))&&<p role="status">{notice||'底纸读取失败，请切换底纸后重试。'}</p>}
    </section>
  </div>
}
