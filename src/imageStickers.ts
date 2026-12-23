import {useEffect,useMemo,useState} from 'react'
import {readChatImage} from './chatAttachment'
import {chatStickerSource} from './chatStickerDisplay.mjs'
import {parseStoredJson,preserveCorruptRaw} from './corruptBackup.mjs'
import {assertNoLeftoverRestoreJournal} from './restoreWriteGate.mjs'

export const IMAGE_STICKERS_KEY='ai-home.imageStickers'
export const STICKER_LIMIT=50
const updated='qijian:image-stickers'
const mimePattern=/^data:image\/(?:png|jpeg|webp|gif);base64,[A-Za-z0-9+/]+={0,2}$/i
export function isImageSticker(value:unknown):value is string{
  return typeof value==='string'&&value.length<=180_000&&mimePattern.test(value)
}
// 表情包损坏不当空覆盖：读坏保留原文备份键，写入口一律拒绝。
export function imageStickersCorrupt():boolean{
  try{
    const raw=localStorage.getItem(IMAGE_STICKERS_KEY)
    const parsed=parseStoredJson(raw,value=>Array.isArray(value))
    if(parsed.status!=='corrupt')return false
    preserveCorruptRaw(localStorage,IMAGE_STICKERS_KEY,raw)
    return true
  }catch{return false}
}
function readStored():string[]{
  try{
    const raw=localStorage.getItem(IMAGE_STICKERS_KEY)
    const parsed=parseStoredJson(raw,value=>Array.isArray(value))
    if(parsed.status==='corrupt'){
      preserveCorruptRaw(localStorage,IMAGE_STICKERS_KEY,raw)
      return []
    }
    return parsed.status==='ok'?(parsed.value as unknown[]).filter((row):row is string=>typeof row==='string'):[]
  }catch{return []}
}
function writeStored(rows:string[]){
  // journal 禁写（rescan 82c0 P1-2）：恢复未完成期间表情包不落盘拼代。
  assertNoLeftoverRestoreJournal(localStorage,'表情包保存')
  if(imageStickersCorrupt())throw Error('表情包数据损坏，原文已保留，暂停写入以免覆盖')
  localStorage.setItem(IMAGE_STICKERS_KEY,JSON.stringify(rows))
  window.dispatchEvent(new Event(updated))
}
const visible=(rows:string[])=>[...new Set(rows.filter(isImageSticker))].slice(0,STICKER_LIMIT)
function useStickerRows(){
  const [images,setImages]=useState(readStored)
  useEffect(()=>{
    const refresh=()=>setImages(readStored())
    refresh()
    window.addEventListener(updated,refresh);window.addEventListener('storage',refresh)
    return ()=>{window.removeEventListener(updated,refresh);window.removeEventListener('storage',refresh)}
  },[])
  return images
}
export function useImageStickers(){
  const rows=useStickerRows()
  return useMemo(()=>visible(rows),[rows])
}
export function useStickerDisplaySources(){
  const rows=useStickerRows()
  // Legacy external URLs are no longer offered in the picker, but their exact
  // identity still tells the renderer what old messages meant to be stickers.
  return useMemo(()=>new Set(rows.map(chatStickerSource).filter(Boolean)),[rows])
}
export function removeImageStickers(values:readonly string[]){
  const targets=new Set(values)
  if(targets.size)writeStored(readStored().filter(row=>!targets.has(row)))
}
export function stickerAttachment(url:string){
  if(!isImageSticker(url))throw Error('图片表情不可用，请重新上传。')
  const comma=url.indexOf(',')
  const type=url.slice(5,url.indexOf(';')).toLowerCase()
  const base64=url.slice(comma+1)
  return {name:'图片表情',type,size:Math.floor(base64.length*3/4)-(base64.endsWith('==')?2:base64.endsWith('=')?1:0),
    dataUrl:url,preview:url,base64}
}
async function prepareSticker(file:File):Promise<string>{
  const {type,animated,dataUrl:source}=await readChatImage(file)
  if(!/^image\/(?:png|jpeg|webp|gif)$/i.test(type))throw Error('请选择 PNG、JPEG、WebP 或 GIF')
  const image=new Image()
  image.src=source
  try{await image.decode()}catch{throw Error('图片格式无效')}
  if(animated){
    if(isImageSticker(source)&&file.size<=96*1024)return source
    throw Error('动图表情须不超过 96 KB，才能保留动画；更大的动图可以直接在聊天中发送')
  }
  const scale=Math.min(1,160/Math.max(image.naturalWidth,image.naturalHeight,1))
  const canvas=document.createElement('canvas')
  canvas.width=Math.max(1,Math.round(image.naturalWidth*scale));canvas.height=Math.max(1,Math.round(image.naturalHeight*scale))
  const ctx=canvas.getContext('2d')
  if(!ctx)throw Error('图片处理失败')
  ctx.drawImage(image,0,0,canvas.width,canvas.height)
  const url=canvas.toDataURL('image/webp',.86)
  if(!isImageSticker(url))throw Error('图片压缩失败')
  return url
}
export async function importImageStickers(files:File[]){
  let added=0,errors:string[]=[]
  for(const file of files.slice(0,STICKER_LIMIT)){
    if(visible(readStored()).length>=STICKER_LIMIT){errors.push('表情包已满，请先移除不常用的图片');break}
    try{
      const prepared=await prepareSticker(file)
      const stored=readStored()
      if(stored.includes(prepared)){errors.push(file.name+' 已经存在');continue}
      if(visible(stored).length>=STICKER_LIMIT){errors.push('表情包已满，请先移除不常用的图片');break}
      try{writeStored([...stored,prepared]);added++}
      catch(error){errors.push(error instanceof Error&&/损坏|恢复未完成/.test(error.message)?error.message:'本机存储空间不足，剩余表情未导入');break}
    }catch(error){errors.push(file.name+'：'+(error instanceof Error?error.message:'导入失败'))}
  }
  return {added,errors}
}
