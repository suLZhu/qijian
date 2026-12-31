import {AVATAR_MAX_DATAURL_CHARS} from './avatarImage.mjs'
import {isPrivateMemory} from './memoryPrivacy.mjs'
import {cleanupMessageText} from './messageCleanup.mjs'
import {chatStickerSource,groupStickerParts} from './chatStickerDisplay.mjs'

// Local raster only: never start arbitrary remote requests from a title avatar.
export function miniChatAvatar(value){
  return typeof value==='string'&&value.length<=AVATAR_MAX_DATAURL_CHARS&&
    /^data:image\/(?:png|jpeg|webp|gif);base64,[\w+/]+={0,2}$/i.test(value)?value:''
}

// A bounded visual projection, not a chat export. Ordinary photos, files,
// protected messages and tool metadata never cross the desktop overlay bridge.
export function miniChatSnapshot(conversation, known, readSticker){
  if(!conversation||conversation.archived||isPrivateMemory(conversation))return null
  if(!Array.isArray(conversation.messages))return []
  let remaining=6, bytes=380_000
  const rows=conversation.messages.slice(-32).filter(row=>
    (row?.role==='user'||row?.role==='assistant')&&!isPrivateMemory(row)&&!row.nonFactual&&!row.taskRunId
  ).slice(-16).reverse().flatMap(row=>{
    const stickers=[]
    const add=(input,alt)=>{
      if(!remaining)return false
      const src=chatStickerSource(input)
      if(!src||(!src.startsWith('https://')&&!src.startsWith('data:image/'))||src.length>bytes)return false
      remaining--;bytes-=src.length
      stickers.push({src,alt:String(alt||'表情').slice(0,64)})
      return true
    }
    const content=cleanupMessageText(String(row.content||'').slice(0,4000))
    const plain=groupStickerParts(content,known).map(part=>typeof part==='string'?part:add(part.src,part.alt)?'':'[图片]').join('')
      .replace(/!\[[^\]\n]*\]\([^\)\n]*\)/gu,'[图片]')
      .trim()
    let otherFiles=false
    for(const a of (Array.isArray(row.attachments)?row.attachments.slice(0,8):[])){
      if(!a?.type?.startsWith('image/')||!(a.sticker??a.name==='图片表情')){
        otherFiles=true;continue
      }
      if(add(a.dataUrl||a.preview,a.name))continue
      if(remaining&&typeof a.assetId==='string'&&/^[0-9a-f-]{36}$/i.test(a.assetId)
        &&typeof a.size==='number'&&a.size>0&&a.size<=134_000&&add(readSticker?.(a.assetId),a.name))continue
      otherFiles=true
    }
    const body=plain||(otherFiles?'[附件]':'')
    return body||stickers.length?[{role:row.role,text:body.length>1600?body.slice(0,1599)+'…':body,...(stickers.length?{stickers}:{})}]:[]
  })
  return rows.reverse()
}
