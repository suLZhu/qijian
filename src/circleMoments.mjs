import {PULSE_POSTS,notifyPulseSurfaceChanged} from './pulseSurfaces.mjs'

function rows(storage){
  const records=JSON.parse(storage.getItem(PULSE_POSTS)||'[]')
  return Array.isArray(records)?records:[]
}
const userPost=(post,assistantId)=>post&&typeof post.id==='string'&&typeof post.text==='string'&&
  !post.assistantId&&(post.audience===null||post.audience===assistantId)
const photoSupported=photo=>typeof photo==='string'&&photo.length<=1_250_000&&/^data:image\/jpeg;base64,[A-Za-z0-9+/=]+$/.test(photo)
export function momentForAssistant(postId,assistantId,storage=globalThis.localStorage){
  try{
    const post=rows(storage).find(row=>row?.id===postId)
    if(!userPost(post,assistantId))return null
    if(post.assistantLikes?.includes?.(assistantId)||post.assistantComments?.some?.(item=>item?.assistantId===assistantId))return null
    const photo=photoSupported(post.photo)?post.photo:undefined
    return {id:post.id,audience:post.audience,text:post.text.slice(0,1800),photo,hasPhoto:typeof post.photo==='string'}
  }catch{return null}
}
export function parseMomentReaction(value){
  if(typeof value!=='string'||value.length>3000)return null
  const source=value.trim().replace(/^```(?:json)?\s*([\s\S]*?)\s*```$/i,'$1')
  try{
    const result=JSON.parse(source)
    if(!result||typeof result!=='object'||Array.isArray(result))return null
    const like=result.like===true
    const comment=typeof result.comment==='string'?result.comment.replace(/[\r\n\t\u0000-\u001f]+/g,' ').trim().slice(0,120):''
    return {like,comment}
  }catch{return null}
}
export function applyMomentReaction(snapshot,assistantId,reaction,storage=globalThis.localStorage){
  if(!reaction||!reaction.like&&!reaction.comment)return false
  try{
    const list=rows(storage)
    const i=list.findIndex(row=>row?.id===snapshot.id)
    const post=list[i]
    const current=momentForAssistant(snapshot.id,assistantId,storage)
    // Never resurrect a deleted post or persist an interaction if its audience
    // or the material shown to the assistant changed during the request.
    if(!current||current.audience!==snapshot.audience||current.text!==snapshot.text||current.photo!==snapshot.photo||current.hasPhoto!==snapshot.hasPhoto)return false
    const likes=Array.isArray(post.assistantLikes)?post.assistantLikes:[]
    const comments=Array.isArray(post.assistantComments)?post.assistantComments:[]
    list[i]={...post,assistantLikes:reaction.like?[...likes,assistantId]:likes,
      assistantComments:reaction.comment?[...comments,{assistantId,text:reaction.comment}]:comments}
    storage.setItem(PULSE_POSTS,JSON.stringify(list))
    notifyPulseSurfaceChanged(assistantId)
    return true
  }catch{return false}
}
