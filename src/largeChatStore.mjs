// Only chat history moves out of the browser's small synchronous quota.
// Legacy keys remain authoritative until the IndexedDB transaction commits and
// the mode marker is written. Do not truncate any owner or conversation.
import {pickActiveConversationIds,pickActiveMessagesFromSnapshot,restoreConversationLists} from './cloudRecovery.mjs'
import {bootLog} from './bootLog.mjs'
import {purgeStateHeavyFields} from './idbStateStore.mjs'

export const CHAT_STORE_MARKER='ai-home.chatStorage.v1'
export const CHAT_CONVERSATIONS='ai-home.conversations'
export const CHAT_ACTIVE='ai-home.activeConversationIds'
export const CHAT_MESSAGES='ai-home.messages'
export const CHAT_KEYS=[CHAT_CONVERSATIONS,CHAT_ACTIVE,CHAT_MESSAGES]
const STATE='ai-home.local.state'
const SLOT='current'
let dbPromise, warming, cache, pending=0, saving=null, queuedSave=null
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
// 附件字节已单独存在附件库（assetId 可取回）时，消息里内嵌的 base64
// data: 预览只是重复副本：历史越长，它把快照和内存撑得越大。原地剥掉，
// 下一次保存落盘后快照也随之瘦身；没有 assetId 的预览是唯一副本，绝不动。
export function stripInlineAttachmentPreviews(conversations) {
  if (!object(conversations)) return 0
  let stripped = 0
  for (const list of Object.values(conversations)) {
    if (!Array.isArray(list)) continue
    for (const conversation of list) {
      if (!Array.isArray(conversation?.messages)) continue
      for (const message of conversation.messages) {
        if (!Array.isArray(message?.attachments)) continue
        for (const attachment of message.attachments) {
          if (!attachment?.assetId) continue
          if (typeof attachment.preview === 'string' && attachment.preview.startsWith('data:')) { delete attachment.preview; stripped++ }
          if (typeof attachment.dataUrl === 'string' && attachment.dataUrl.startsWith('data:')) { delete attachment.dataUrl; stripped++ }
        }
      }
    }
  }
  return stripped
}
export async function warmupLargeChats() {
  if (!largeChatEnabled()||cache) return
  bootLog('idb-read-start')
  warming ??= access(false).then(data=>{
    bootLog('idb-read-done')
    if (!object(data?.conversations)||!object(data?.activeConversationIds)) throw new Error('本机聊天库读取失败，未覆盖现有聊天')
    const stripped=stripInlineAttachmentPreviews(data.conversations)
    bootLog('idb-strip-previews',`stripped=${stripped}`)
    // 剥掉的预览只在内存里生效，下一次真实保存时顺带落盘。不再定时整包
    // 重写快照瘦身：整包 put 的结构化克隆会长时间占主线程，正好撞上用户
    // 点进聊天的时刻就是一次假死。旧快照原样保留，不覆盖、不清数据。
    // activeIds 的小键比快照新（切换会话只写小键，见 noteActiveConversationIds），
    // 启动时以它为准合并。
    try{
      const localActive=JSON.parse(globalThis.localStorage?.getItem(CHAT_ACTIVE)||'null')
      if(object(localActive))for(const [owner,id] of Object.entries(localActive))
        if(typeof id==='string'&&id)data.activeConversationIds[owner]=id
    }catch{/* 小键损坏就用快照里的 */}
    cache ??= data
  }).finally(()=>{warming=undefined})
  await warming
  bootLog('idb-warmup-done')
}
export function currentLargeChats(){return largeChatEnabled()?cache:undefined}
// 只切换了当前会话时不要整包重写快照：put() 要把全部历史结构化克隆一遍，
// 历史越大主线程卡得越久、内存涨得越高（点卡片进聊天就假死的元凶）。
// activeIds 只是几个 id，写 localStorage 小键即可；内存 cache 同步更新，
// 下一次真实保存会把最新 activeIds 一并写进快照，启动时小键优先合并。
export function noteActiveConversationIds(activeConversationIds){
  if(!object(activeConversationIds))return
  if(cache)cache.activeConversationIds=activeConversationIds
  try{globalThis.localStorage?.setItem(CHAT_ACTIVE,JSON.stringify(activeConversationIds))}catch{/* 快照里仍有旧值，下次保存修正 */}
}
export function readChatStorage(key,storage=globalThis.localStorage){
  const row=currentLargeChats()
  if (storage===globalThis.localStorage&&row){
    if(key===CHAT_CONVERSATIONS)return JSON.stringify(row.conversations)
    if(key===CHAT_ACTIVE)return storage.getItem(key)??JSON.stringify(row.activeConversationIds)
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
    // 快照大字段在 IndexedDB 时同步清掉其中的聊天副本，防 GET 合并复活。
    void purgeStateHeavyFields(['conversations','messages','activeConversationIds'])
  } catch { /* The marker still prevents stale copies being used by this app. */ }
}
async function writeLargeChats(row) {
  const storage=globalThis.localStorage
  if(!storage)throw new Error('本机聊天存储无法打开')
  const enabled=largeChatEnabled(storage)
  bootLog('idb-save-start')
  await access(true,row)
  bootLog('idb-save-done')
  if(!enabled){
    storage.setItem(CHAT_STORE_MARKER,'indexed')
    removeLegacyCopies(storage)
  }else{
    // 小键与快照保持一致，避免恢复/回滚后小键残留旧值盖过快照。
    try{storage.setItem(CHAT_ACTIVE,JSON.stringify(row.activeConversationIds))}catch{/* 快照仍是权威 */}
  }
  cache=row
  return row
}
// 保存合并（latest-wins）：整包快照写入很慢，启动/流式期间若每次变更都排队
// 一份完整副本，队列本身就会把内存撑爆。正在写时只保留最新一份待写，
// 旧的等待者随最新一份落盘一起完成（最新状态即权威状态）。
export function saveLargeChats(conversations,activeConversationIds) {
  if(!object(conversations)||!object(activeConversationIds))return Promise.reject(new Error('本机聊天数据格式无效'))
  const row={conversations,activeConversationIds}
  pending++
  return new Promise((resolve,reject)=>{
    const waiter={resolve:value=>{pending--;resolve(value)},reject:error=>{pending--;reject(error)}}
    if(saving){
      if(queuedSave){queuedSave.row=row;queuedSave.waiters.push(waiter)}
      else queuedSave={row,waiters:[waiter]}
      return
    }
    const run=async(current)=>{
      saving=current
      try{
        const saved=await writeLargeChats(current.row)
        for(const w of current.waiters)w.resolve(saved)
      }catch(error){
        for(const w of current.waiters)w.reject(error)
      }finally{
        saving=null
        const next=queuedSave
        queuedSave=null
        if(next)void run(next)
      }
    }
    void run({row,waiters:[waiter]})
  })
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
