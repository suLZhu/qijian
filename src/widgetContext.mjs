import {readChatStorage,currentLargeChats,hasFrozenPrivateSource} from './largeChatStore.mjs'
import { hasPrivateMemorySource,isPrivateMemory } from './memoryPrivacy.mjs'
import { memoryScope } from './memorySchema.mjs'
import { readCoreState } from './memoryCoreStore.mjs'
import { readLatestEmotion } from './emotionStore.mjs'
import { normalizeEmotionState } from './emotionState.mjs'
import { readDreamDashboard } from './dreamStore.mjs'
import { listAlbum } from './albumStore.mjs'
import {centralSet,centralRemove,centralAssertNoLeftover} from './centralWriteGate.mjs'

// Mounted widget IDs never contain ':'. Shared state is a separate, non-private scope of the same store.
export const sharedWidgetStorageId=id=>id+':shared'
export const widgetStorageKey=(person,id,partition)=>'ai-home.widgetContext.'+encodeURIComponent(JSON.stringify([...memoryScope(person,partition),id]))
const safeKey=key=>typeof key==='string'&&/^[a-zA-Z0-9_-]{1,40}$/.test(key)&&!['__proto__','constructor','prototype'].includes(key)

// Explicit scope is supplied by the host, never by the iframe. No source
// excerpts, chat messages, avatar/album assets, or unabridged dream text.
export async function readWidgetContext(person,partition){
  if(typeof person!=='string'||!person.trim())throw Error('缺少助手上下文')
  const [emotion,dashboard]=await Promise.all([
    readLatestEmotion(person,undefined,partition).catch(()=>null),
    readDreamDashboard(person,undefined,partition).catch(()=>null),
  ])
  const memories=(()=>{try{return readCoreState(person).records}catch{return[]}})()
  let conversations=[]
  try{
    const state=currentLargeChats()?.conversations??JSON.parse(readChatStorage('ai-home.conversations')||'null')
    conversations=state?.[person]||[]
  }catch{/* Unavailable history doesn't expose it to the widget. */}
  const privateSource=row=>hasPrivateMemorySource(row,conversations)||hasFrozenPrivateSource(person,row)||
    (!!row.anchor?.conversationId&&hasPrivateMemorySource({...row,sourceConversationId:row.anchor.conversationId,sourceMessageIds:[row.anchor.messageId].filter(Boolean)},conversations))
  const latestDream=dashboard?.notes.find(row=>row.nonFactual===true&&!isPrivateMemory(row)&&!privateSource(row))
  return {
    emotion:normalizeEmotionState(emotion),
    memories:memories.filter(row=>row.state==='current'&&row.level!=='L3'&&!isPrivateMemory(row)&&!privateSource(row)&&typeof row.summary==='string'&&row.summary.trim())
      .sort((a,b)=>(b.updatedAtMs||0)-(a.updatedAtMs||0)).slice(0,5).map(row=>row.summary.trim().slice(0,240)),
    dream:typeof latestDream?.summary==='string'?{summary:latestDream.summary.slice(0,240),nonFactual:true}:null,
  }
}
const encoder=new TextEncoder()
const bytes=text=>encoder.encode(text).byteLength
const VALUE_BYTES=64*1024, WIDGET_BYTES=160*1024
// 单一状态源：桶里只存一份 qijianState 快照对象，qijian.state/
// setState 与 qijian.get/set 读写同一份（桥内 state 与此快照同步）。
// 旧桶顶层键（旧 get/set 直写）兼容读：快照优先、顶层兜底，下一次
// 写入时并入快照并整桶只留快照，旧形态不复活。
const plainObject=value=>!!value&&typeof value==='object'&&!Array.isArray(value)
function bucketState(saved){
  if(!plainObject(saved))return {}
  const {qijianState,...rest}=saved
  return {...rest,...(plainObject(qijianState)?qijianState:{})}
}
function readBucket(storage,person,id,partition){
  const raw=storage.getItem(widgetStorageKey(person,id,partition))
  if(raw==null)return {}
  const saved=JSON.parse(raw)
  if(!plainObject(saved))throw Error('Invalid widget store')
  return saved
}
// 初值：当前桶为准，旧分叉桶（流式/L3/糖罐曾写的 shared-preview 桶）
// 兼容读垫底——同一张卡任何表面打开都是同一份状态。旧桶在首次
// 写入时折叠进当前桶并删除（见 handleWidgetRequest 的 legacy）。
export function readWidgetInitialState(storage,person,id,legacy){
  const read=(p,i)=>{try{return bucketState(readBucket(storage,p,i))}catch{return {}}}
  const legacyState=legacy?read(legacy.person,legacy.id):{}
  return {...legacyState,...read(person,id)}
}
export async function handleWidgetRequest(message,{person,id,storage=localStorage,read=readWidgetContext,approved=false,partition,legacy}){
  if(message.op==='context'){
    if(!approved)throw Error('未授权微件读取私人上下文')
    const {emotion,memories,dream}=await read(person,partition)
    return {emotion,memories,dream}
  }
  if(!['get','set'].includes(message.op)||!safeKey(message.key))throw Error('微件键无效')
  if(typeof person!=='string'||!person.trim()||typeof id!=='string'||!id.trim())throw Error('缺少微件存储范围')
  const storageKey=widgetStorageKey(person,id,partition)
  let saved,legacySaved={}
  try{saved=readBucket(storage,person,id,partition)}
  catch{throw Error('微件存档无法读取，原数据已保留')}
  if(legacy){
    // 旧分叉桶读坏不挡当前桶：保留原文不折叠、不删除。
    try{legacySaved=readBucket(storage,legacy.person,legacy.id)}catch{legacySaved=null}
  }
  const state={...(legacySaved?bucketState(legacySaved):{}),...bucketState(saved)}
  if(message.op==='get')
    return message.key==='qijianState'?state:Object.hasOwn(state,message.key)?state[message.key]:null
  centralAssertNoLeftover(storage,'微件存档写入')
  if(message.value===undefined)throw Error('值必须可序列化为 JSON')
  let value
  try{value=JSON.stringify(message.value)}catch{throw Error('值必须可序列化为 JSON')}
  if(value===undefined)throw Error('值必须可序列化为 JSON')
  if(bytes(value)>VALUE_BYTES)throw Error('微件单项数据最多 64 KB')
  const parsed=JSON.parse(value)
  let next
  if(message.key==='qijianState'){
    if(!plainObject(parsed))throw Error('微件状态必须是对象')
    next=parsed
  }else next={...state,[message.key]:parsed}
  const raw=JSON.stringify({qijianState:next})
  if(Object.keys(next).length>30||bytes(raw)>WIDGET_BYTES)throw Error('微件存储已满（最多 160 KB）')
  try{centralSet(storage,storageKey,raw)}catch{throw Error('本地存储空间不足，原存档未改动')}
  // 写入回执只认当前桶回读验证，无法确认时不得删除旧分叉桶。
  let verified=false
  try{verified=storage.getItem(storageKey)===raw}catch{/* 回读失败 */}
  if(!verified)throw Error('微件存档回读校验失败，无法确认保存成功')
  // 旧分叉桶已折叠进当前桶：删旧桶，状态不再分叉。删失败不回滚
  // 已落盘的当前桶（兼容读仍以当前桶为准）。
  if(legacy&&legacySaved&&Object.keys(legacySaved).length){
    try{centralRemove(storage,widgetStorageKey(legacy.person,legacy.id))}catch{/* 旧桶残留只作垫底读 */ }
  }
  return true
}
export async function albumChatContext(person,lastSeen,db,partition){
  const album=await listAlbum(person,db,partition)
  const changed=album.filter(row=>!row.deletedAt&&row.activityAt>lastSeen).sort((a,b)=>b.activityAt-a.activityAt).slice(0,3)
  if(!changed.length)return null
  return {through:changed[0].activityAt,rows:changed.map(row=>({date:row.date,note:row.note.slice(0,180),action:row.activity==='edited'?'更新批注':'新增照片'}))}
}
