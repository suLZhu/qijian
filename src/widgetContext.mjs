import {readChatStorage} from './largeChatStore.mjs'
import { canRecallMemory,hasPrivateMemorySource,isPrivateMemory } from './memoryPrivacy.mjs'
import { memoryScope } from './memorySchema.mjs'
import { memoryTransaction } from './memoryDatabase.mjs'
import { readLatestEmotion } from './emotionStore.mjs'
import { normalizeEmotionState } from './emotionState.mjs'
import { readDreamDashboard } from './dreamStore.mjs'
import { listAlbum } from './albumStore.mjs'
import {centralSet,centralAssertNoLeftover} from './centralWriteGate.mjs'

export const widgetStorageKey=(person,id,partition)=>'ai-home.widgetContext.'+encodeURIComponent(JSON.stringify([...memoryScope(person,partition),id]))
const safeKey=key=>typeof key==='string'&&/^[a-zA-Z0-9_-]{1,40}$/.test(key)&&!['__proto__','constructor','prototype'].includes(key)

// Explicit scope is supplied by the host, never by the iframe. No source
// excerpts, chat messages, avatar/album assets, or unabridged dream text.
export async function readWidgetContext(person,partition){
  if(typeof person!=='string'||!person.trim())throw Error('缺少助手上下文')
  const [emotion,memories,dashboard]=await Promise.all([
    readLatestEmotion(person,undefined,partition).catch(()=>null),
    memoryTransaction(person,undefined,undefined,partition).catch(()=>[]),
    readDreamDashboard(person,undefined,partition).catch(()=>null),
  ])
  let conversations=[]
  try{
    const state=JSON.parse(readChatStorage('ai-home.conversations')||'null')
    conversations=state?.[person]||[]
  }catch{/* Unavailable history doesn't expose it to the widget. */}
  const latestDream=dashboard?.notes.find(row=>row.nonFactual===true&&!isPrivateMemory(row)&&!hasPrivateMemorySource(row,conversations))
  return {
    emotion:normalizeEmotionState(emotion),
    memories:memories.filter(row=>canRecallMemory(row,person)&&!hasPrivateMemorySource(row,conversations)&&row.lifecycle==='active'&&!row.deletedAt&&!row.nonFactual&&!row.supersededBy&&!row.manualArchive&&
      row.tier!=='archived'&&row.activityTier!=='archived'&&typeof row.summary==='string'&&row.summary.trim())
      .sort((a,b)=>String(b.updatedAt).localeCompare(String(a.updatedAt))).slice(0,5).map(row=>row.summary.trim().slice(0,240)),
    dream:typeof latestDream?.summary==='string'?{summary:latestDream.summary.slice(0,240),nonFactual:true}:null,
  }
}
const encoder=new TextEncoder()
const bytes=text=>encoder.encode(text).byteLength
const VALUE_BYTES=64*1024, WIDGET_BYTES=160*1024
export function widgetMessage(event,source,token){
  const data=event.data
  return source&&event.source===source&&event.origin==='null'&&data?.channel==='qijian-sandbox-v2'&&data.kind==='request'&&data.token===token &&
    typeof data.id==='number'&&Number.isSafeInteger(data.id)&&['context','get','set'].includes(data.op) ? data : null
}
export async function handleWidgetRequest(message,{person,id,storage=localStorage,read=readWidgetContext,approved=false,partition}){
  if(message.op==='context'){
    if(!approved)throw Error('未授权微件读取私人上下文')
    const {emotion,memories,dream}=await read(person,partition)
    return {emotion,memories,dream}
  }
  if(!['get','set'].includes(message.op)||!safeKey(message.key))throw Error('微件键无效')
  if(typeof person!=='string'||!person.trim()||typeof id!=='string'||!id.trim())throw Error('缺少微件存储范围')
  const storageKey=widgetStorageKey(person,id,partition)
  let saved
  try{
    saved=JSON.parse(storage.getItem(storageKey)??'{}')
    if(!saved||typeof saved!=='object'||Array.isArray(saved))throw Error('Invalid widget store')
  }catch{throw Error('微件存档无法读取，原数据已保留')}
  if(message.op==='get')return Object.hasOwn(saved,message.key)?saved[message.key]:null
  centralAssertNoLeftover(storage,'微件存档写入')
  if(message.value===undefined)throw Error('值必须可序列化为 JSON')
  let value
  try{value=JSON.stringify(message.value)}catch{throw Error('值必须可序列化为 JSON')}
  if(value===undefined)throw Error('值必须可序列化为 JSON')
  if(bytes(value)>VALUE_BYTES)throw Error('微件单项数据最多 64 KB')
  const next={...saved,[message.key]:JSON.parse(value)}
  const raw=JSON.stringify(next)
  if(Object.keys(next).length>30||bytes(raw)>WIDGET_BYTES)throw Error('微件存储已满（最多 160 KB）')
  try{centralSet(storage,storageKey,raw)}catch{throw Error('本地存储空间不足，原存档未改动')}
  return true
}
export async function albumChatContext(person,lastSeen,db,partition){
  const album=await listAlbum(person,db,partition)
  const changed=album.filter(row=>!row.deletedAt&&row.activityAt>lastSeen).sort((a,b)=>b.activityAt-a.activityAt).slice(0,3)
  if(!changed.length)return null
  return {through:changed[0].activityAt,rows:changed.map(row=>({date:row.date,note:row.note.slice(0,180),action:row.activity==='edited'?'更新批注':'新增照片'}))}
}
