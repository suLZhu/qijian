import {localDayKey} from './timeContext.mjs'
import { warmupLocalMemory } from './memoryDatabase.mjs'
import { MEMORY_SCOPE, memoryScope } from './memorySchema.mjs'
import {centralAssertNoLeftover} from './centralWriteGate.mjs'
// 写闸（rescan P1-4）：相册普通写入口统一检查；恢复走
// restoreAlbumSnapshot（恢复自身通道）不受此拦。
const assertAlbumWritable=action=>centralAssertNoLeftover(typeof localStorage!=='undefined'?localStorage:null,action)
export const ALBUM_UPDATED='aihome:album-updated'
export const ALBUM_LIMIT=12*1024*1024
const types={'image/jpeg':'jpg','image/png':'png','image/webp':'webp','image/gif':'gif'}
export async function digestAlbum(bytes){
  return [...new Uint8Array(await crypto.subtle.digest('SHA-256',bytes))].map(x=>x.toString(16).padStart(2,'0')).join('')
}
// 来源元数据（助手自己存图时写入；旧行没有这些字段 = 他手动导入）。
// 原图在存入时整份复制进相册独立保存：原聊天消息/附件之后删掉，
// 相册这张仍在（快照策略）；要彻底删走回收站 purge，连原件一起清。
export const ALBUM_SOURCE_KINDS=['import','chat','generated','attachment','shared']
const optText=(value,max)=>value===undefined||value===null||(typeof value==='string'&&value.length<=max)
export function validAlbumRow(row){
  return typeof row?.id==='string' && /^[a-f0-9-]{36}$/.test(row.id) && Object.hasOwn(types,row.mime) &&
    /^[a-f0-9]{64}$/.test(row.digest) && Number.isSafeInteger(row.bytes) && row.bytes>0 && row.bytes<=ALBUM_LIMIT &&
    typeof row.note==='string' && row.note.length<=500 && /^\d{4}-\d{2}-\d{2}$/.test(row.date) &&
    typeof row.pinned==='boolean' && Number.isFinite(row.updatedAt) && Number.isFinite(row.activityAt) && (row.deletedAt===null || Number.isFinite(row.deletedAt)) &&
    (row.savedBy===undefined||row.savedBy==='user'||row.savedBy==='assistant') &&
    (row.editedBy===undefined||row.editedBy==='user'||row.editedBy==='assistant') &&
    (row.sourceKind===undefined||ALBUM_SOURCE_KINDS.includes(row.sourceKind)) &&
    optText(row.sourceMessageId,200)&&optText(row.sourceConversationId,300)&&optText(row.sourceSenderName,80)&&
    optText(row.sourceName,200)&&optText(row.sharedFromAssistantId,120)&&optText(row.sharedFromName,80)&&
    optText(row.originPhotoId,80)&&optText(row.idempotencyKey,160)&&
    (row.sourceAt===undefined||row.sourceAt===null||(typeof row.sourceAt==='string'&&row.sourceAt.length<=40)) &&
    (row.createdAt===undefined||Number.isFinite(row.createdAt))
}
const cleanOpt=(value,max)=>{const text=typeof value==='string'?value.trim().slice(0,max):'';return text||undefined}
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
export async function addAlbumPhoto(person,blob,{note='',date=localDayKey(),pinned=false,
  savedBy,editedBy,sourceKind,sourceMessageId,sourceConversationId,sourceSenderName,sourceAt,sourceName,
  sharedFromAssistantId,sharedFromName,originPhotoId,idempotencyKey}={},db,partition){
  assertAlbumWritable('相册保存')
  if(!person || !blob || blob.size<8 || blob.size>ALBUM_LIMIT || !Object.hasOwn(types,blob.type))throw Error('请选择 12 MB 以内的 JPEG、PNG、WebP 或 GIF')
  const bytes=new Uint8Array(await blob.arrayBuffer())
  if(!verifiedType(bytes,blob.type))throw Error('照片内容与格式不符')
  const now=Date.now()
  const row={...scoped(person,partition),id:crypto.randomUUID(),mime:blob.type,bytes:blob.size,digest:await digestAlbum(bytes),
    note:String(note).trim().slice(0,500),date,pinned:pinned===true,createdAt:now,updatedAt:now,activityAt:now,activity:'added',deletedAt:null,
    ...(savedBy==='assistant'||savedBy==='user'?{savedBy}:{}),
    // 作者标记（P1-7）：editedBy 谁最后改的备注/状态，存入时=存入者。
    ...((editedBy==='assistant'||editedBy==='user')?{editedBy}
      :(savedBy==='assistant'||savedBy==='user')?{editedBy:savedBy}:{}),
    ...(ALBUM_SOURCE_KINDS.includes(sourceKind)?{sourceKind}:{}),
    ...(cleanOpt(sourceMessageId,200)?{sourceMessageId:cleanOpt(sourceMessageId,200)}:{}),
    ...(cleanOpt(sourceConversationId,300)?{sourceConversationId:cleanOpt(sourceConversationId,300)}:{}),
    ...(cleanOpt(sourceSenderName,80)?{sourceSenderName:cleanOpt(sourceSenderName,80)}:{}),
    ...(cleanOpt(sourceAt,40)?{sourceAt:cleanOpt(sourceAt,40)}:{}),
    ...(cleanOpt(sourceName,200)?{sourceName:cleanOpt(sourceName,200)}:{}),
    ...(cleanOpt(sharedFromAssistantId,120)?{sharedFromAssistantId:cleanOpt(sharedFromAssistantId,120)}:{}),
    ...(cleanOpt(sharedFromName,80)?{sharedFromName:cleanOpt(sharedFromName,80)}:{}),
    ...(cleanOpt(originPhotoId,80)?{originPhotoId:cleanOpt(originPhotoId,80)}:{}),
    ...(cleanOpt(idempotencyKey,160)?{idempotencyKey:cleanOpt(idempotencyKey,160)}:{})}
  if(!validAlbumRow(row))throw Error('照片日期或索引无效')
  db ??= await warmupLocalMemory()
  await new Promise((resolve,reject)=>{
    const tx=db.transaction(['albums','albumAssets'],'readwrite')
    tx.objectStore('albums').add(row)
    tx.objectStore('albumAssets').add({...scoped(person,partition),id:row.id,blob})
    tx.oncomplete=resolve
    tx.onabort=()=>reject(tx.error || Error('保存照片失败'))
  })
  notify(person)
  return row
}
export async function editAlbumPhoto(person,id,patch,db,partition){
  assertAlbumWritable('相册编辑')
  db ??= await warmupLocalMemory()
  await new Promise((resolve,reject)=>{
    const tx=db.transaction(['albums'],'readwrite')
    const store=tx.objectStore('albums')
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
      if(patch.editedBy==='user'||patch.editedBy==='assistant')next.editedBy=patch.editedBy
      if(!validAlbumRow(next)){failure=Error('照片索引无效');tx.abort();return}
      store.put(next)
    }
    tx.oncomplete=resolve
    tx.onabort=()=>reject(failure||tx.error||Error('保存照片失败'))
  })
  notify(person)
}
// 彻底删除：只许删回收站里的（deletedAt 已标记），索引与原件同事务清掉，
// 不留快照。没进回收站的先 editAlbumPhoto trash:true，给后悔留一步。
export async function purgeAlbumPhoto(person,id,db,partition){
  assertAlbumWritable('相册彻底删除')
  db ??= await warmupLocalMemory()
  await new Promise((resolve,reject)=>{
    const tx=db.transaction(['albums','albumAssets'],'readwrite')
    const store=tx.objectStore('albums')
    const key=[...memoryScope(person,partition),id]
    const read=store.get(key)
    let failure
    read.onsuccess=()=>{
      const row=read.result
      if(!row){failure=Error('照片不存在');tx.abort();return}
      if(!row.deletedAt){failure=Error('先移入回收站，才能彻底删除');tx.abort();return}
      store.delete(key)
      tx.objectStore('albumAssets').delete(key)
    }
    tx.oncomplete=resolve
    tx.onabort=()=>reject(failure||tx.error||Error('彻底删除照片失败'))
  })
  notify(person)
}
function encode(bytes){
  let text=''
  for(let i=0;i<bytes.length;i+=8192)text+=String.fromCharCode(...bytes.subarray(i,i+8192))
  return btoa(text)
}
// ── 普通完整备份：相册行 + 原件 base64 随整体备份走 ──────────────────
// 导出全部行
// （含回收站 deletedAt 标记，恢复不复活已删照片）与对应原件；
// 任一原件缺失/校验不过直接抛错，绝不生成缺相册的「完整」备份。
export async function exportAlbumSnapshot(db){
  // 无 IndexedDB 的环境存不了相册（相册就在记忆库里），空相册如实导出；
  // 有库但读失败/原件缺失仍抛错拒绝出包。
  if(!db&&!globalThis.indexedDB)return {rows:[],assets:[]}
  db ??= await warmupLocalMemory()
  const {rows,assets}=await new Promise((resolve,reject)=>{
    const tx=db.transaction(['albums','albumAssets'])
    const readRows=tx.objectStore('albums').getAll()
    const readAssets=tx.objectStore('albumAssets').getAll()
    tx.oncomplete=()=>resolve({rows:readRows.result||[],assets:readAssets.result||[]})
    tx.onabort=()=>reject(tx.error||Error('读取相册备份失败'))
  })
  const byKey=new Map(assets.map(asset=>[JSON.stringify([...MEMORY_SCOPE.map(key=>asset[key]),asset.id]),asset]))
  const outAssets=[]
  for(const row of rows){
    if(!validAlbumRow(row)||!MEMORY_SCOPE.every(key=>typeof row[key]==='string'&&row[key]))
      throw Error('相册索引损坏，已拒绝生成可能缺项的完整备份')
    const asset=byKey.get(JSON.stringify([...MEMORY_SCOPE.map(key=>row[key]),row.id]))
    if(!asset?.blob)throw Error('相册原件缺失，已拒绝生成可能缺项的完整备份')
    const bytes=new Uint8Array(await asset.blob.arrayBuffer())
    if(bytes.length!==row.bytes||await digestAlbum(bytes)!==row.digest||!verifiedType(bytes,row.mime))
      throw Error('相册原件校验失败，已拒绝生成可能缺项的完整备份')
    outAssets.push({...Object.fromEntries(MEMORY_SCOPE.map(key=>[key,row[key]])),id:row.id,data:encode(bytes)})
  }
  return {rows,assets:outAssets}
}

function decodeAlbumData(data){
  if(typeof data!=='string'||data.length>Math.ceil(ALBUM_LIMIT/3)*4+8)throw Error('相册备份原件无效')
  let binary
  try{binary=atob(data)}catch{throw Error('相册备份原件无效')}
  const bytes=new Uint8Array(binary.length)
  for(let i=0;i<binary.length;i++)bytes[i]=binary.charCodeAt(i)
  return bytes
}

// 恢复相册：默认并集（同键较新 updatedAt 胜，回收站标记照常生效）；
// replace=true 时备份里没有的行/原件删掉（回到那一天）。返回回滚函数，
// 回滚只动本次触碰的键且校验未被并发改动。
// 瘦身备份：相册只导索引行（说明/日期/置顶/回收站标记），原件进
// 图片池、包里留 digest 引用。行校验同旧导出，坏行拒绝出包明示。
export async function exportAlbumIndex(db){
  if(!db&&!globalThis.indexedDB)return {rows:[],assets:[]}
  db ??= await warmupLocalMemory()
  const rows=await new Promise((resolve,reject)=>{
    const tx=db.transaction(['albums'])
    const read=tx.objectStore('albums').getAll()
    tx.oncomplete=()=>resolve(read.result||[])
    tx.onabort=()=>reject(tx.error||Error('读取相册索引失败'))
  })
  for(const row of rows)
    if(!validAlbumRow(row)||!MEMORY_SCOPE.every(key=>typeof row[key]==='string'&&row[key]))
      throw Error('相册索引损坏，已拒绝生成可能缺项的备份')
  return {rows,assets:rows.map(row=>({...Object.fromEntries(MEMORY_SCOPE.map(key=>[key,row[key]])),id:row.id,pool:row.digest,mime:row.mime,size:row.bytes}))}
}
// 按行读原件字节（入池用，一张一张读，不整库进内存）；校验 digest。
export async function readAlbumAssetBytes(row,db){
  const blob=await albumAsset(row,db)
  if(!blob)throw Error('相册原件缺失，已拒绝生成可能缺项的备份')
  const bytes=new Uint8Array(await blob.arrayBuffer())
  if(bytes.length!==row.bytes||await digestAlbum(bytes)!==row.digest||!verifiedType(bytes,row.mime))
    throw Error('相册原件校验失败，已拒绝生成可能缺项的备份')
  return bytes
}
export async function restoreAlbumSnapshot(snapshot,{replace=false,keepKeys=[]}={},db){
  if(!snapshot||typeof snapshot!=='object'||Array.isArray(snapshot)
    ||!Array.isArray(snapshot.rows)||!Array.isArray(snapshot.assets))
    throw Error('相册备份格式无效')
  const assetByKey=new Map()
  for(const asset of snapshot.assets){
    const key=JSON.stringify([...MEMORY_SCOPE.map(field=>asset?.[field]),asset?.id])
    if(assetByKey.has(key))throw Error('相册备份原件重复')
    assetByKey.set(key,asset)
  }
  const incoming=[]
  const seen=new Set()
  for(const row of snapshot.rows){
    const key=JSON.stringify([...MEMORY_SCOPE.map(field=>row?.[field]),row?.id])
    if(seen.has(key))throw Error('相册备份索引重复')
    seen.add(key)
    if(!validAlbumRow(row)||!MEMORY_SCOPE.every(field=>typeof row[field]==='string'&&row[field]))
      throw Error('相册备份索引无效')
    const asset=assetByKey.get(key)
    if(!asset)throw Error('相册备份缺原件，未恢复')
    const bytes=decodeAlbumData(asset.data)
    if(bytes.length!==row.bytes||await digestAlbum(bytes)!==row.digest||!verifiedType(bytes,row.mime))
      throw Error('相册备份原件校验失败，未恢复')
    incoming.push({key,row,blob:new Blob([bytes],{type:row.mime})})
  }
  if(assetByKey.size!==incoming.length)throw Error('相册备份原件与索引对不上，未恢复')
  if(!db&&!globalThis.indexedDB){
    if(incoming.length)throw Error('此设备相册数据库不可用，未恢复相册')
    return async()=>{}
  }
  db ??= await warmupLocalMemory()
  const run=apply=>new Promise((resolve,reject)=>{
    const tx=db.transaction(['albums','albumAssets'],'readwrite')
    const albums=tx.objectStore('albums'),assets=tx.objectStore('albumAssets')
    const readRows=albums.getAll(),readAssets=assets.getAll()
    let result,failure,pending=2
    const start=()=>{
      if(--pending)return
      try{result=apply(readRows.result||[],readAssets.result||[],albums,assets)}
      catch(error){failure=error;tx.abort()}
    }
    readRows.onsuccess=start;readAssets.onsuccess=start
    tx.oncomplete=()=>resolve(result)
    tx.onabort=()=>reject(failure||tx.error||Error('相册恢复失败'))
  })
  const keyOf=row=>JSON.stringify([...MEMORY_SCOPE.map(field=>row[field]),row.id])
  const touched=await run((rows,assets,albums,assetStore)=>{
    const priorRows=new Map(rows.map(row=>[keyOf(row),row]))
    const priorAssets=new Map(assets.map(asset=>[keyOf(asset),asset]))
    const changes=[]
    const incomingKeys=new Set(incoming.map(item=>item.key))
    for(const {key,row,blob} of incoming){
      const before=priorRows.get(key)
      if(before&&!replace&&(before.updatedAt||0)>=(row.updatedAt||0))continue
      changes.push({key,beforeRow:before,beforeAsset:priorAssets.get(key),afterRow:row})
      albums.put(row)
      assetStore.put({...Object.fromEntries(MEMORY_SCOPE.map(field=>[field,row[field]])),id:row.id,blob})
    }
    if(replace){
      const keep=new Set(keepKeys)
      for(const row of rows){
        const key=keyOf(row)
        // 缺图行（池里没这张）本机已有行保留不删（修16/拍板G）。
        if(incomingKeys.has(key)||keep.has(key))continue
        changes.push({key,beforeRow:row,beforeAsset:priorAssets.get(key),afterRow:undefined})
        albums.delete(JSON.parse(key))
        assetStore.delete(JSON.parse(key))
      }
      // 无索引的孤儿原件一并清（回到那一天不留备份后新增原件）。
      for(const asset of assets){
        const key=keyOf(asset)
        if(incomingKeys.has(key)||priorRows.has(key)||keep.has(key))continue
        changes.push({key,beforeRow:undefined,beforeAsset:asset,afterRow:undefined,orphanAsset:true})
        assetStore.delete(JSON.parse(key))
      }
    }
    return changes
  })
  return ()=>run((rows,assets,albums,assetStore)=>{
    const currentRows=new Map(rows.map(row=>[keyOf(row),row]))
    for(const change of touched){
      if(JSON.stringify(currentRows.get(change.key))!==JSON.stringify(change.afterRow))
        throw Error('恢复期间相册已发生变化')
    }
    for(const change of touched){
      const key=JSON.parse(change.key)
      if(change.beforeRow)albums.put(change.beforeRow);else albums.delete(key)
      if(change.beforeAsset)assetStore.put(change.beforeAsset);else assetStore.delete(key)
    }
  })
}
