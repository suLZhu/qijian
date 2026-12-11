import {marked} from 'marked'
import {CHAT_STICKER_URLS,resolveChatStickerUrl} from './chatStickerMap.mjs'

// Only explicit semantics and exact, locally known image sources designate a
// sticker. Never classify by extension, aspect ratio, or a whole image host.
const explicitLabel=/^(?:图片表情|表情图|表情包|表情|贴纸|sticker|emoji)(?:\s*[:：]\s*\S.*)?$/iu
const stickerGuide=/^(?:(?:聊天|自定义)?(?:图片)?表情包(?:使用)?(?:指南|说明|规则|素材|目录|列表|图床)?|贴纸(?:使用)?(?:指南|说明|规则|素材|目录|列表))$/u
const embeddedImage=/^data:image\/(?:png|jpeg|webp|gif);base64,[\w+/]+={0,2}$/i

export function chatStickerSource(value){
  if(typeof value!=='string')return ''
  const raw=value.trim()
  if(raw.length<=180_000&&embeddedImage.test(raw))return raw
  if(!/^https?:\/\//i.test(raw)||raw.length>8192)return ''
  try{
    const url=new URL(raw.replaceAll('&amp;','&'))
    return !url.username&&!url.password?url.href:''
  }catch{return ''}
}

const builtInStickerSources=new Set(Object.values(CHAT_STICKER_URLS).map(chatStickerSource).filter(Boolean))

export function isChatStickerMarkup({src,alt,title}, known){
  if(!src)return false
  if([alt,title].some(label=>typeof label==='string'&&explicitLabel.test(label.trim().replace(/^[［【\[]|[］】\]]$/gu,''))))return true
  const source=chatStickerSource(src)
  return builtInStickerSources.has(source)||Boolean(known?.has(source))
}

export function collectWorldbookStickerSources(entries){
  const result=new Map()
  for(const entry of entries||[]){
    if(typeof entry?.title!=='string'||!stickerGuide.test(entry.title.replace(/\s+/g,''))||typeof entry.content!=='string'||!Array.isArray(entry.boundCharacters)||!entry.boundCharacters.length)continue
    // Extract only concrete web URLs from dedicated guides. This is a local
    // display hint, never a network request or a model/tool instruction.
    const sources=[...entry.content.slice(0,40_000).matchAll(/https?:\/\/[^\s<>"'`【】「」『』（）\[\]，。！？；、)]+/giu)]
      .map(match=>chatStickerSource(match[0])).filter(Boolean)
    for(const id of entry.boundCharacters){
      if(typeof id!=='string'||!id)continue
      if(!result.has(id))result.set(id,new Set())
      const scoped=result.get(id)
      for(const source of sources){
        if(scoped.size>=300)break
        scoped.add(source)
      }
    }
  }
  return result
}


export function groupStickerParts(value,known){
  const text=String(value??'').replace(/\r\n?/g,'\n')
  if(!text.includes('!['))return [text]
  const result=[]
  let cursor=0,written=0
  // Admit only top-level Markdown IMG tokens in paragraphs. Code, raw HTML,
  // links, and the rest of the group message stay as literal React text.
  for(const block of marked.lexer(text)){
    const start=text.indexOf(block.raw,cursor)
    if(start<0)continue
    cursor=start+block.raw.length
    if(block.type!=='paragraph'||!Array.isArray(block.tokens))continue
    let next=start
    for(const item of block.tokens){
      const index=text.indexOf(item.raw,next)
      if(index<0||index+item.raw.length>cursor)continue
      next=index+item.raw.length
      if(item.type!=='image')continue
      const src=chatStickerSource(resolveChatStickerUrl(item.href,item.text)||item.href)
      if(!src||!isChatStickerMarkup({src,alt:item.text,title:item.title},known))continue
      if(index>written)result.push(text.slice(written,index))
      result.push({src,alt:item.text||'图片表情'})
      written=next
    }
  }
  if(written<text.length)result.push(text.slice(written))
  return result
}
