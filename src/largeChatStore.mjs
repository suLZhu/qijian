// Only chat history moves out of the browser's small synchronous quota.
// Legacy keys remain authoritative until the IndexedDB transaction commits and
// the mode marker is written. Do not truncate any owner or conversation.
import {pickActiveConversationIds,pickActiveMessagesFromSnapshot,restoreConversationLists} from './cloudRecovery.mjs'

export const CHAT_STORE_MARKER='ai-home.chatStorage.v1'
export const CHAT_CONVERSATIONS='ai-home.conversations'
export const CHAT_ACTIVE='ai-home.activeConversationIds'
export const CHAT_MESSAGES='ai-home.messages'
export const CHAT_KEYS=[CHAT_CONVERSATIONS,CHAT_ACTIVE,CHAT_MESSAGES]
const STATE='ai-home.local.state'
const SLOT='current'
let dbPromise, warming, cache, tail=Promise.resolve(), pending=0
const object=x=>!!x&&typeof x==='object'&&!Array.isArray(x)
export function largeChatEnabled(storage=globalThis.localStorage) {
  try { return storage===globalThis.localStorage && storage?.getItem(CHAT_STORE_MARKER)==='indexed' }
  catch { return false }
}
export function largeChatPending(){return pending>0}
export function reserveChatMarker(){
  try{const storage=globalThis.localStorage;if(storage&&storage.getItem(CHAT_STORE_MARKER)===null) storage.setItem(CHAT_STORE_MARKER,'legacy0')}
  catch{/* A low-quota browser can still use its existing legacy chats. */}
}
export function isChatQuota(error){return error?.name==='QuotaExceededError'||error?.code===22||/quota/i.test(String(error?.message||''))}
function database() {
  if (!dbPromise) dbPromise=new Promise((resolve,reject)=>{
    if(!globalThis.indexedDB) return reject(new Error('此设备的聊天数据库不可用'))
    const req=indexedDB.open('qijian-local-chats',1)
    req.onupgradeneeded=()=>req.result.createObjectStore('snapshots')
    req.onerror=()=>reject(req.error)
    req.onblocked=()=>reject(new Error('聊天数据库被另一个窗口占用'))
    req.onsuccess=()=>{const db=req.result;db.onversionchange=()=>{db.close();dbPromise=undefined};resolve(db)}
  }).catch(error=>{dbPromise=undefined;throw error})
  return dbPromise
}
async function access(put,row) {
  const db=await database()
  return new Promise((resolve,reject)=>{
    const tx=db.transaction('snapshots',put?'readwrite':'readonly')
    const table=tx.objectStore('snapshots')
    const req=put?table.put(row,SLOT):table.get(SLOT)
    tx.oncomplete=()=>resolve(req.result)
    tx.onabort=()=>reject(tx.error || new Error('聊天数据库写入未完成'))
  })
}
export async function warmupLargeChats() {
  if (!largeChatEnabled()||cache) return
  warming ??= access(false).then(data=>{
    if (!object(data?.conversations)||!object(data?.activeConversationIds)) throw new Error('本机聊天库读取失败，未覆盖现有聊天')
    cache ??= data
  }).finally(()=>{warming=undefined})
  await warming
}
export function currentLargeChats(){return largeChatEnabled()?cache:undefined}
export function readChatStorage(key,storage=globalThis.localStorage){
  const row=currentLargeChats()
  if (storage===globalThis.localStorage&&row){
    if(key===CHAT_CONVERSATIONS)return JSON.stringify(row.conversations)
    if(key===CHAT_ACTIVE)return JSON.stringify(row.activeConversationIds)
    if(key===CHAT_MESSAGES)return JSON.stringify(pickActiveMessagesFromSnapshot(row.conversations,row.activeConversationIds))
  }
  return storage?.getItem(key)??null
}
export function stripChatSnapshot(state) {
  if(!object(state))return state
  const {conversations,messages,activeConversationIds,...settings}=state
  return settings
}
export function durableSnapshot(state) {
  const row=currentLargeChats()
  return row?{...(object(state)?stripChatSnapshot(state):{}),...row,messages:pickActiveMessagesFromSnapshot(row.conversations,row.activeConversationIds)}:state
}
function removeLegacyCopies(storage) {
  // This is an optional space recovery after the new authoritative copy exists.
  // Keep unrelated settings; never delete attachment or memory stores.
  try {
    for (const key of CHAT_KEYS) storage.removeItem(key)
    const raw=storage.getItem(STATE)
    if(raw) storage.setItem(STATE, JSON.stringify(stripChatSnapshot(JSON.parse(raw))))
  } catch { /* The marker still prevents stale copies being used by this app. */ }
}
export function saveLargeChats(conversations,activeConversationIds) {
  if(!object(conversations)||!object(activeConversationIds))return Promise.reject(new Error('本机聊天数据格式无效'))
  const row={conversations,activeConversationIds}
  pending++
  const task=tail.then(async()=>{
    const storage=globalThis.localStorage
    if(!storage)throw new Error('本机聊天存储无法打开')
    const enabled=largeChatEnabled(storage)
    await access(true,row)
    if(!enabled){
      storage.setItem(CHAT_STORE_MARKER,'indexed')
      removeLegacyCopies(storage)
    }
    cache=row
    return row
  }).finally(()=>pending--)
  tail=task.catch(()=>{})
  return task
}

// Restore only the provided logical keys. Callers still own the rest of the
// backup transaction (remembered facts, attachments, preferences).
export async function applyLargeChatRestore(storage, values, allowMigration=false, force=false) {
  if(storage!==globalThis.localStorage||!CHAT_KEYS.some(key=>Object.hasOwn(values,key)))return {values}
  const needed=largeChatEnabled(storage)||allowMigration&&(force||Math.max(values[CHAT_CONVERSATIONS]?.length??0,values[CHAT_MESSAGES]?.length??0)>600_000)
  if(!needed)return {values}
  await warmupLargeChats()
  const current=key=>JSON.parse(readChatStorage(key,storage)||'{}')
  const oldConvs=restoreConversationLists({conversations:current(CHAT_CONVERSATIONS),messages:largeChatEnabled(storage)?{}:current(CHAT_MESSAGES)})
  const oldActive=pickActiveConversationIds(oldConvs,current(CHAT_ACTIVE))
  const nextVal=key=>Object.hasOwn(values,key)?JSON.parse(values[key]):undefined
  const nextConvs=Object.hasOwn(values,CHAT_CONVERSATIONS)||Object.hasOwn(values,CHAT_MESSAGES)
    ? restoreConversationLists({conversations:nextVal(CHAT_CONVERSATIONS),messages:nextVal(CHAT_MESSAGES)})
    :oldConvs
  const nextActive=pickActiveConversationIds(nextConvs,nextVal(CHAT_ACTIVE)??oldActive)
  const light=Object.fromEntries(Object.entries(values).filter(([key])=>!CHAT_KEYS.includes(key)))
  if(typeof light[STATE]==='string') light[STATE]=JSON.stringify(stripChatSnapshot(JSON.parse(light[STATE])))
  await saveLargeChats(nextConvs,nextActive)
  return {values:light,rollback:async()=>{await saveLargeChats(oldConvs,oldActive)}}
}
