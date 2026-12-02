import { warmupLocalMemory } from './memoryDatabase.mjs'
import { MEMORY_SCOPE, memoryScope } from './memorySchema.mjs'
import { journalStore,journalStores } from './memoryJournal.mjs'
export const ALBUM_UPDATED='aihome:album-updated'
export const ALBUM_LIMIT=12*1024*1024
const types={'image/jpeg':'jpg','image/png':'png','image/webp':'webp','image/gif':'gif'}
export async function digestAlbum(bytes){
  return [...new Uint8Array(await crypto.subtle.digest('SHA-256',bytes))].map(x=>x.toString(16).padStart(2,'0')).join('')
}
export function validAlbumRow(row){
  return typeof row?.id==='string' && /^[a-f0-9-]{36}$/.test(row.id) && Object.hasOwn(types,row.mime) &&
    /^[a-f0-9]{64}$/.test(row.digest) && Number.isSafeInteger(row.bytes) && row.bytes>0 && row.bytes<=ALBUM_LIMIT &&
    typeof row.note==='string' && row.note.length<=500 && /^\d{4}-\d{2}-\d{2}$/.test(row.date) &&
    typeof row.pinned==='boolean' && Number.isFinite(row.updatedAt) && Number.isFinite(row.activityAt) && (row.deletedAt===null || Number.isFinite(row.deletedAt))
}
function verifiedType(bytes,mime){
  const matches=pattern=>pattern.every((value,index)=>bytes[index]===value)
  const ascii=(start,end)=>String.fromCharCode(...bytes.slice(start,end))
  return mime==='image/jpeg'&&matches([255,216,255]) || mime==='image/png'&&matches([137,80,78,71,13,10,26,10]) ||
    mime==='image/gif'&&['GIF87a','GIF89a'].includes(ascii(0,6)) || mime==='image/webp'&&ascii(0,4)==='RIFF'&&ascii(8,12)==='WEBP'
}
const notify=person=>globalThis.dispatchEvent?.(new CustomEvent(ALBUM_UPDATED,{detail:person}))
const scoped=(person,partition)=>Object.fromEntries(MEMORY_SCOPE.map((key,i)=>[key,memoryScope(person,partition)[i]]))
export async function listAlbum(person,db,partition){
  db ??= await warmupLocalMemory()
  return new Promise((resolve,reject)=>{
    const tx=db.transaction('albums')
    const read=tx.objectStore('albums').index('scope').getAll(memoryScope(person,partition))
    tx.oncomplete=()=>resolve(read.result.sort((a,b)=>Number(b.pinned)-Number(a.pinned)||b.date.localeCompare(a.date)||b.updatedAt-a.updatedAt))
    tx.onabort=()=>reject(tx.error)
  })
}
export async function albumAsset(row,db){
  db ??= await warmupLocalMemory()
  return new Promise((resolve,reject)=>{
    const tx=db.transaction('albumAssets')
    const read=tx.objectStore('albumAssets').get([...MEMORY_SCOPE.map(key=>row[key]),row.id])
    tx.oncomplete=()=>resolve(read.result?.blob || null)
    tx.onabort=()=>reject(tx.error)
  })
}
export async function addAlbumPhoto(person,blob,{note='',date=new Date().toISOString().slice(0,10)}={},db,partition){
  if(!person || !blob || blob.size<8 || blob.size>ALBUM_LIMIT || !Object.hasOwn(types,blob.type))throw Error('请选择 12 MB 以内的 JPEG、PNG、WebP 或 GIF')
  const bytes=new Uint8Array(await blob.arrayBuffer())
  if(!verifiedType(bytes,blob.type))throw Error('照片内容与格式不符')
  const now=Date.now()
  const row={...scoped(person,partition),id:crypto.randomUUID(),mime:blob.type,bytes:blob.size,digest:await digestAlbum(bytes),
    note:String(note).trim().slice(0,500),date,pinned:false,createdAt:now,updatedAt:now,activityAt:now,activity:'added',deletedAt:null}
  if(!validAlbumRow(row))throw Error('照片日期或索引无效')
  db ??= await warmupLocalMemory()
  await new Promise((resolve,reject)=>{
    const tx=db.transaction(journalStores(['albums','albumAssets']),'readwrite')
    journalStore(tx,'albums').add(row)
    tx.objectStore('albumAssets').add({...scoped(person,partition),id:row.id,blob})
    tx.oncomplete=resolve
    tx.onabort=()=>reject(tx.error || Error('保存照片失败'))
  })
  notify(person)
  return row
}
export async function editAlbumPhoto(person,id,patch,db,partition){
  db ??= await warmupLocalMemory()
  await new Promise((resolve,reject)=>{
    const tx=db.transaction(journalStores(['albums']),'readwrite')
    const store=journalStore(tx,'albums')
    const read=store.get([...memoryScope(person,partition),id])
    let failure
    read.onsuccess=()=>{
      const row=read.result
      if(!row){failure=Error('照片不存在');tx.abort();return}
      const now=Math.max(Date.now(),row.updatedAt+1)
      const next={...row,updatedAt:now}
      if(typeof patch.note==='string'){next.note=patch.note.trim().slice(0,500);if(next.note!==row.note){next.activityAt=now;next.activity='edited'}}
      if(typeof patch.date==='string')next.date=patch.date
      if(typeof patch.pinned==='boolean')next.pinned=patch.pinned
      if(patch.trash===true)next.deletedAt=now
      if(patch.trash===false)next.deletedAt=null
      if(!validAlbumRow(next)){failure=Error('照片索引无效');tx.abort();return}
      store.put(next)
    }
    tx.oncomplete=resolve
    tx.onabort=()=>reject(failure||tx.error||Error('保存照片失败'))
  })
  notify(person)
}
export async function albumPath(row){
  const scope=JSON.stringify(MEMORY_SCOPE.map(key=>row[key]))
  return 'albums/assistant-'+(await digestAlbum(new TextEncoder().encode(scope))).slice(0,32)+'/'+row.id+'-'+row.digest+'.'+types[row.mime]
}
function encode(bytes){
  let text=''
  for(let i=0;i<bytes.length;i+=8192)text+=String.fromCharCode(...bytes.subarray(i,i+8192))
  return btoa(text)
}
export async function fetchAlbumOriginal(bridge,binding,row){
  const path=await albumPath(row)
  const encoded=await bridge.readBinary(binding,path)
  if(!encoded || encoded.length>Math.ceil(ALBUM_LIMIT/3)*4)throw Error('相册原件缺失')
  const bytes=Uint8Array.from(atob(encoded),char=>char.charCodeAt(0))
  if(bytes.length!==row.bytes || await digestAlbum(bytes)!==row.digest || !verifiedType(bytes,row.mime))throw Error('相册原件校验失败')
  return new Blob([bytes],{type:row.mime})
}
export async function publishAlbumOriginals(bridge,binding,rows,db){
  for(const row of new Map(rows.map(row=>[JSON.stringify(MEMORY_SCOPE.map(key=>row[key]).concat(row.id)),row])).values()){
    const path=await albumPath(row)
    if(await bridge.hasBinary(binding,path))continue
    const blob=await albumAsset(row,db)
    if(!blob)throw Error('私有相册原件不可用')
    const bytes=new Uint8Array(await blob.arrayBuffer())
    if(await digestAlbum(bytes)!==row.digest)throw Error('私有相册原件校验失败')
    await bridge.writeBinary(binding,path,encode(bytes),row.digest)
  }
}
