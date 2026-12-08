import {useEffect,useState} from 'react'

export const IMAGE_STICKERS_KEY='ai-home.imageStickers'
export const STICKER_LIMIT=30
const updated='qijian:image-stickers'
const mimePattern=/^data:image\/(?:png|jpeg|webp|gif);base64,[A-Za-z0-9+/]+={0,2}$/i
export function isImageSticker(value:unknown):value is string{
  return typeof value==='string'&&value.length<=180_000&&mimePattern.test(value)
}
function readStored():string[]{
  try{
    const data=JSON.parse(localStorage.getItem(IMAGE_STICKERS_KEY)||'[]')
    return Array.isArray(data)?data.filter((row):row is string=>typeof row==='string'):[]
  }catch{return []}
}
function writeStored(rows:string[]){
  localStorage.setItem(IMAGE_STICKERS_KEY,JSON.stringify(rows))
  window.dispatchEvent(new Event(updated))
}
const visible=(rows:string[])=>[...new Set(rows.filter(isImageSticker))].slice(0,STICKER_LIMIT)
export function useImageStickers(){
  const [images,setImages]=useState(()=>visible(readStored()))
  useEffect(()=>{
    const refresh=()=>setImages(visible(readStored()))
    refresh()
    window.addEventListener(updated,refresh);window.addEventListener('storage',refresh)
    return ()=>{window.removeEventListener(updated,refresh);window.removeEventListener('storage',refresh)}
  },[])
  return images
}
export function removeImageSticker(value:string){
  writeStored(readStored().filter(row=>row!==value))
}
export function stickerAttachment(url:string){
  if(!isImageSticker(url))throw Error('图片表情不可用，请重新上传。')
  const comma=url.indexOf(',')
  const type=url.slice(5,url.indexOf(';')).toLowerCase()
  const base64=url.slice(comma+1)
  return {name:'图片表情',type,size:Math.floor(base64.length*3/4)-(base64.endsWith('==')?2:base64.endsWith('=')?1:0),
    dataUrl:url,preview:url,base64}
}
function readFile(file:File):Promise<string>{
  return new Promise((resolve,reject)=>{
    const reader=new FileReader()
    reader.onerror=()=>reject(Error('读取图片失败'))
    reader.onload=()=>resolve(String(reader.result))
    reader.readAsDataURL(file)
  })
}
async function prepareSticker(file:File):Promise<string>{
  if(!/^image\/(?:png|jpeg|webp|gif)$/i.test(file.type)||!file.size||file.size>12*1024*1024)throw Error('请选择 12 MB 以内的 PNG、JPEG、WebP 或 GIF')
  const source=await readFile(file)
  const image=new Image()
  image.src=source
  try{await image.decode()}catch{throw Error('图片格式无效')}
  if(file.type==='image/gif'||file.type==='image/webp'){
    // Preserve small animated assets instead of flattening them to one frame.
    if(isImageSticker(source)&&file.size<=96*1024)return source
    if(file.type==='image/gif')throw Error('GIF 表情须小于 96 KB，才能保留动画')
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
      catch{errors.push('本机存储空间不足，剩余表情未导入');break}
    }catch(error){errors.push(file.name+'：'+(error instanceof Error?error.message:'导入失败'))}
  }
  return {added,errors}
}
