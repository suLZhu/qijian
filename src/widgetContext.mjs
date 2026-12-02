import { memoryScope } from './memorySchema.mjs'
import { memoryTransaction } from './memoryDatabase.mjs'
import { readLatestEmotion } from './emotionStore.mjs'
import { readDreamDashboard } from './dreamStore.mjs'
import { listAlbum } from './albumStore.mjs'

export const widgetStorageKey=(person,id,partition)=>'ai-home.widgetContext.'+encodeURIComponent(JSON.stringify([...memoryScope(person,partition),id]))
const safeKey=key=>typeof key==='string'&&/^[a-zA-Z0-9_-]{1,40}$/.test(key)&&!['__proto__','constructor','prototype'].includes(key)

export async function readWidgetContext(person,partition){
  const [emotion,memories,dashboard,album]=await Promise.all([
    readLatestEmotion(person,undefined,partition),memoryTransaction(person,undefined,undefined,partition),
    readDreamDashboard(person,undefined,partition),listAlbum(person,undefined,partition),
  ])
  const latestDream=dashboard.notes.find(row=>row.nonFactual===true)
  return {emotion,memories:memories.filter(row=>row.lifecycle==='active'&&!row.deletedAt&&!row.nonFactual&&!row.supersededBy)
    .sort((a,b)=>String(b.updatedAt).localeCompare(String(a.updatedAt))).slice(0,5).map(row=>String(row.summary??row.content??'').slice(0,240)),
    dream:latestDream ? {monologue:latestDream.monologue,summary:latestDream.summary,nonFactual:true} : null,
    album:album.find(row=>!row.deletedAt) || null,
  }
}
export function widgetMessage(event,source,token){
  const data=event.data
  return source&&event.source===source&&event.origin==='null'&&data?.channel==='qijian-widget-v1'&&data.token===token &&
    typeof data.id==='number'&&Number.isSafeInteger(data.id)&&['context','get','set'].includes(data.op) ? data : null
}
export async function handleWidgetRequest(message,{person,id,storage=localStorage,read=readWidgetContext,approved=false,partition}){
  if(message.op==='context'){
    if(!approved)throw Error('未授权微件读取私人上下文')
    const {emotion,memories,dream}=await read(person,partition)
    return {emotion,memories,dream}
  }
  if(!['get','set'].includes(message.op)||!safeKey(message.key))throw Error('微件键无效')
  const storageKey=widgetStorageKey(person,id,partition)
  const saved=JSON.parse(storage.getItem(storageKey)||'{}')
  if(message.op==='get')return Object.hasOwn(saved,message.key)?saved[message.key]:null
  if(message.value===undefined)throw Error('值必须可序列化为 JSON')
  const value=JSON.stringify(message.value)
  if(!value||value.length>2048)throw Error('单项数据最多 2 KB')
  const next={...saved,[message.key]:JSON.parse(value)}
  const raw=JSON.stringify(next)
  if(Object.keys(next).length>30||raw.length>8192)throw Error('微件存储已满')
  storage.setItem(storageKey,raw)
  return true
}
export async function albumChatContext(person,lastSeen,db,partition){
  const album=await listAlbum(person,db,partition)
  const changed=album.filter(row=>!row.deletedAt&&row.activityAt>lastSeen).sort((a,b)=>b.activityAt-a.activityAt).slice(0,3)
  if(!changed.length)return null
  return {through:changed[0].activityAt,rows:changed.map(row=>({date:row.date,note:row.note.slice(0,180),action:row.activity==='edited'?'更新批注':'新增照片'}))}
}
