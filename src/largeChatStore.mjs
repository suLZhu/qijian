// 聊天专库（阶段2唯一写入源）：私聊与群聊同库不同记录，各自双代
// 槽轮换写（新代写另一槽，上一完整代保留可回退），形状校验后才
// 落盘，坏形状不固化、损坏不当空。legacy 镜像/快照聊天字段/
// messages 镜像只留旧读与旧备份恢复兼容，写路已删：首次保存即
// 迁移进专库并清 legacy 副本。备份导出契约同构（见 backupService
// 把专库投影回三键+群聊键），旧备份文件恢复不受影响。
import {pickActiveConversationIds,pickActiveMessagesFromSnapshot,restoreConversationLists} from './cloudRecovery.mjs'
import {bootLog} from './bootLog.mjs'
import {idbDelete,mergeColdValues,purgeStateHeavyFields,removeHeavyLocal} from './idbStateStore.mjs'
import {isRestoreCommittedAwaitingReload,isRestoreWriteGateActive,leftoverRestoreJournal,restoreCommittedError,restoreJournalError,restoreWriteGateError} from './restoreWriteGate.mjs'
import {preserveCorruptRaw} from './corruptBackup.mjs'
import {createChatChunkStorage, CHAT_HOT_DAYS} from './chatChunkStorage.mjs'
import {msSinceInteraction} from './perfYield.mjs'
import {collapseConversationVersions,collapseRowVersions} from './messageVersions.mjs'

export const CHAT_STORE_MARKER='ai-home.chatStorage.v1'
export const CHAT_CONVERSATIONS='ai-home.conversations'
export const CHAT_ACTIVE='ai-home.activeConversationIds'
export const CHAT_MESSAGES='ai-home.messages'
export const CHAT_KEYS=[CHAT_CONVERSATIONS,CHAT_ACTIVE,CHAT_MESSAGES]
export const GROUP_CHAT_KEY_PREFIX='ai-home.companionCircle.chat.v1.'
export const GROUP_REPLY_KEY_PREFIX='ai-home.companionCircle.reply.v1.'
export const GROUP_CHAT_EVENT='qijian:group-chat'
export const CHAT_ARCHIVE_EVENT='qijian:chat-archive'
const STATE='ai-home.local.state'
const PRIVATE_SLOTS=['current','previous']
const GROUP_SLOTS=['group.current','group.previous']
let dbPromise, warming, cache, cacheSlot, groupCache, groupSlot, groupLoaded=false
let pending=0, saving=null, saveQueue=[], groupSaving=null, groupSaveQueue=[]
let lastGeneration=0, lastGroupGeneration=0
// 预热状态（P0）：indexed 模式下 cache 未装载 = 真历史还没读到，
// 此时基于空读派生的保存绝不能整包覆盖 IDB 快照。预热失败记
// lastWarmupError，保存先重试预热、仍失败明示拒绝不写。
let lastWarmupError=null,lastGroupWarmupError=null
export function largeChatWarmupError(){return lastWarmupError}
export function largeChatGroupWarmupError(){return lastGroupWarmupError}
// 群历史真实水合（审计3衍生）：预热完成且无损坏隔离时，空历史
// 才是真空；未水合/损坏时空读不作裁决依据（队列孤儿不误删、
// 也不拿空历史提前退出恢复）。
export function groupChatHydrated(){return groupLoaded&&!lastGroupWarmupError}
export function __resetLargeChatForTests(){
  dbPromise=undefined;warming=undefined;cache=undefined;cacheSlot=undefined
  chunks.reset()
  groupCache=undefined;groupSlot=undefined;groupLoaded=false
  pending=0;saving=null;saveQueue=[];groupSaving=null;groupSaveQueue=[]
  lastGeneration=0;lastGroupGeneration=0;lastWarmupError=null;lastGroupWarmupError=null
}
const object=x=>!!x&&typeof x==='object'&&!Array.isArray(x)
export function largeChatEnabled(storage=globalThis.localStorage) {
  try { return storage===globalThis.localStorage && storage?.getItem(CHAT_STORE_MARKER)==='indexed' }
  catch { return false }
}
export function largeChatPending(){return pending>0}
export function groupChatPending(){return !!groupSaving||groupSaveQueue.length>0}
export function reserveChatMarker(){
  try{const storage=globalThis.localStorage;if(storage&&storage.getItem(CHAT_STORE_MARKER)===null) storage.setItem(CHAT_STORE_MARKER,'legacy0')}
  catch{/* A low-quota browser can still use its existing legacy chats. */}
}
export function isChatQuota(error){return error?.name==='QuotaExceededError'||error?.code===22||/quota/i.test(String(error?.message||''))}

// ── 形状校验：写前验、读时选代验。坏形状的代不选、不固化。──
export function validConversationsShape(conversations){
  if(!object(conversations))return false
  for(const list of Object.values(conversations)){
    if(!Array.isArray(list))return false
    for(const conversation of list){
      if(!object(conversation)||typeof conversation.id!=='string')return false
      if(conversation.messages!==undefined&&!Array.isArray(conversation.messages))return false
      for(const message of conversation.messages||[])
        if(!object(message)||typeof message.role!=='string')return false
    }
  }
  return true
}
export function validChatRowShape(row){
  return object(row)&&validConversationsShape(row.conversations)&&object(row.activeConversationIds)
    &&Object.values(row.activeConversationIds).every(id=>typeof id==='string')
}
export function validGroupShape(group){
  return object(group)&&typeof group.id==='string'&&!!group.id
    &&Array.isArray(group.messages)
    &&group.messages.every(row=>object(row)&&typeof row.id==='string'&&typeof row.text==='string')
    &&(group.memberIds===undefined||(Array.isArray(group.memberIds)&&group.memberIds.every(id=>typeof id==='string')))
}
const generationOf=row=>Number.isSafeInteger(row?.generation)&&row.generation>0?row.generation:0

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
const chunks=createChatChunkStorage(database)
async function access(mode,slot,row,options) {
  if(mode==='delete')return chunks.remove(slot)
  return chunks.write(slot,row,slot.startsWith('group.')?groupSlot:cacheSlot,slot.startsWith('group.')?groupCache:cache,options)
}
// Read both small directories, but only decode the latest valid generation.
// An older legacy snapshot remains a fallback until both slots have migrated.
async function readDualSlots(slots,valid,label){
  const rows=await Promise.all(slots.map(slot=>chunks.raw(slot)))
  const candidates=rows.map((row,index)=>({row,slot:slots[index]}))
    .filter(entry=>entry.row!==undefined&&entry.row!==null)
  if(!candidates.length)return null
  candidates.sort((a,b)=>generationOf(b.row)-generationOf(a.row)||slots.indexOf(a.slot)-slots.indexOf(b.slot))
  for(const candidate of candidates){
    try{
      const row=await chunks.decode(candidate.slot,candidate.row,{hotOnly:true})
      if(valid(row))return {row,slot:candidate.slot}
      chunks.invalidate(candidate.slot)
    }catch{chunks.invalidate(candidate.slot)/* corrupted latest generation: try independent previous slot */}
  }
  throw new Error(label+'记录形状损坏，未覆盖现有聊天；请从备份恢复')
}
const otherSlot=(slots,slot)=>slots.find(name=>name!==slot)||slots[0]

// 附件字节已单独存在附件库（assetId 可取回）时，消息里内嵌的 base64
// data: 预览只是重复副本：原地剥掉（含旧版本附件），下一次保存
// 落盘后快照也随之瘦身；没有 assetId 的预览是唯一副本，绝不动。
export function stripInlineAttachmentPreviews(conversations) {
  if (!object(conversations)) return 0
  let stripped = 0
  const stripList=list=>{
    for (const message of list||[]) {
      const holders=[message,...(Array.isArray(message?.versions)?message.versions:[])]
      for(const holder of holders){
        if (!Array.isArray(holder?.attachments)) continue
        for (const attachment of holder.attachments) {
          if (!attachment?.assetId) continue
          if (typeof attachment.preview === 'string' && attachment.preview.startsWith('data:')) { delete attachment.preview; stripped++ }
          if (typeof attachment.dataUrl === 'string' && attachment.dataUrl.startsWith('data:')) { delete attachment.dataUrl; stripped++ }
        }
      }
    }
  }
  for (const list of Object.values(conversations)) {
    if (!Array.isArray(list)) continue
    for (const conversation of list) stripList(conversation?.messages)
  }
  return stripped
}
// 新源稳定后清残余整份副本：legacyBackup（快照迁移保险）与
// recoveryBackup（云覆盖前整份聊天）无人读、含已删会话，销毁与
// 日常清理都覆盖它们。旧备份文件是另一回事，恢复不受影响。
export async function cleanupResidualChatCopies(storage=globalThis.localStorage){
  try{storage?.removeItem('ai-home.recoveryBackup.v1')}catch{/* 清理失败下次再清 */}
  try{await idbDelete('state.legacyBackup')}catch{/* 同上 */}
}
export async function warmupLargeChats() {
  if (cache&&groupLoaded) return
  bootLog('idb-read-start')
  warming ??= (async()=>{
    // 专库不可用且尚未迁移：legacy 旧读仍可用，不把快照读打成 500；
    // 已迁移（indexed）时库不可用必须明示失败，绝不当空。
    if(!globalThis.indexedDB&&!largeChatEnabled()){groupLoaded=true;return}
    // 群聊记录坏形状只隔离群聊：私聊照常装载，不被群聊连坐；
    // groupLoaded 保持 false，群聊保存会重试预热并明示失败，
    // 不拿空群聊覆盖损坏原文；备份侧凭 largeChatGroupWarmupError 拒绝缺项。
    try{
      const group=await readDualSlots(GROUP_SLOTS,validGroupShape,'群聊库')
      if(group){groupCache=group.row;groupSlot=group.slot;lastGroupGeneration=Math.max(lastGroupGeneration,generationOf(group.row))
        // 存量分支版本取当前版删净（240 重生成覆盖），下次保存落盘。
        if(collapseRowVersions(group.row.messages))chunks.invalidateHot(group.slot)
        try{globalThis.window?.dispatchEvent(new CustomEvent(GROUP_CHAT_EVENT,{detail:{id:group.row.id}}))}catch{/* Node 无 window */}}
      groupLoaded=true;lastGroupWarmupError=null
    }catch(error){lastGroupWarmupError=error}
    if(!largeChatEnabled()||cache)return
    const picked=await readDualSlots(PRIVATE_SLOTS,validChatRowShape,'本机聊天库')
    if(!picked)throw new Error('本机聊天库读取失败，未覆盖现有聊天')
    const data=picked.row
    bootLog('idb-read-done')
    const stripped=stripInlineAttachmentPreviews(data.conversations)
    const collapsed=collapseConversationVersions(data.conversations)
    if(stripped||collapsed)chunks.invalidateHot(picked.slot) // 删除内嵌重复字节/旧版本后不得复用其旧 revision
    bootLog('idb-strip-previews',`stripped=${stripped}`)
    // activeIds 的小键比快照新（切换会话只写小键），启动时以它为准合并。
    const localActiveRaw=globalThis.localStorage?.getItem(CHAT_ACTIVE)??null
    try{
      const localActive=JSON.parse(localActiveRaw||'null')
      if(object(localActive))for(const [owner,id] of Object.entries(localActive))
        if(typeof id==='string'&&id)data.activeConversationIds[owner]=id
      else if(localActiveRaw)preserveCorruptRaw(globalThis.localStorage,CHAT_ACTIVE,localActiveRaw)
    }catch{/* 小键损坏就用快照里的，原文保留不被下次小键写抹掉 */
      preserveCorruptRaw(globalThis.localStorage,CHAT_ACTIVE,localActiveRaw)}
    cache ??= data
    cacheSlot ??= picked.slot
    lastGeneration=Math.max(lastGeneration,generationOf(data))
    lastWarmupError=null
    void cleanupResidualChatCopies()
  })().catch(error=>{lastWarmupError=error;throw error}).finally(()=>{warming=undefined})
  await warming
  bootLog('idb-warmup-done')
}
export function currentLargeChats(){return largeChatEnabled()?cache:undefined}
export function currentGroupChat(){return groupCache}
// Synchronous getters intentionally expose only the live seven-day projection.
// Any consumer asserting complete history (backup/restore/destroy/export) must
// explicitly await this read. A rotation during the read invalidates it; never
// combine one generation's raw chunks with another generation's metadata.
export async function readCompleteLargeChats(){
  await warmupLargeChats()
  const hot=cache,slot=cacheSlot
  if(!hot||!largeChatEnabled())return undefined
  const complete=await chunks.complete(slot)
  if(cache!==hot||cacheSlot!==slot)throw Error('聊天记录正在变化，请重试完整读取')
  return complete?{...complete,activeConversationIds:hot.activeConversationIds}:hot
}
export async function readCompleteGroupChat(){
  await warmupLargeChats()
  if(lastGroupWarmupError)throw lastGroupWarmupError
  const hot=groupCache,slot=groupSlot
  if(!hot)return undefined
  const complete=await chunks.complete(slot)
  if(groupCache!==hot||groupSlot!==slot)throw Error('群聊记录正在变化，请重试完整读取')
  return complete||hot
}
export function frozenChatCount(owner,id){return cacheSlot?chunks.coldCount(cacheSlot,owner,id):0}
export function frozenGroupCount(id){return groupSlot?chunks.coldCount(groupSlot,'',id===groupCache?.id||id?.startsWith('circle:')?groupCache.id:id):0}
export function hasFrozenChatMessage(owner,id,messageId){return !!cacheSlot&&chunks.hasFrozenId(cacheSlot,owner,id,messageId)}
export function hasFrozenGroupMessage(id,messageId){return !!groupSlot&&chunks.hasFrozenId(groupSlot,'',id===groupCache?.id||id?.startsWith('circle:')?groupCache.id:id,messageId)}
export function hasFrozenPrivateSource(owner,record){
  const points=[record?.anchor,...(Array.isArray(record?.life?.points)?record.life.points:[])].filter(Boolean)
  const source=record?.source,id=source?.sessionId||record?.sourceConversationId
  if(id)points.push({sessionId:id,ids:[source?.startMessageId,source?.endMessageId,...(Array.isArray(record.sourceMessageIds)?record.sourceMessageIds:[])].filter(Boolean)})
  return points.some(point=>{
    const sessionId=point.conversationId||point.sessionId
    const ids=point.ids||[point.messageId].filter(Boolean)
    if(typeof sessionId!=='string'||!sessionId)return false
    if(groupSlot&&(sessionId===groupCache?.id||sessionId.startsWith('circle:')))return chunks.hasFrozenPrivateSource(groupSlot,'',groupCache.id,ids)
    return !!cacheSlot&&chunks.hasFrozenPrivateSource(cacheSlot,owner,sessionId,ids)
  })
}
export function hasFrozenWorkflowReceipt(owner,taskRunId){return !!cacheSlot&&chunks.hasFrozenReceipt(cacheSlot,owner,taskRunId)}
export async function readFrozenChatPage(owner,id,options={}){
  const row=cache,slot=cacheSlot
  const result=slot?await chunks.readFrozen(slot,owner,id,options):{rows:[],start:0,total:0}
  collapseRowVersions(result.rows)
  if(cache!==row||cacheSlot!==slot)throw Error('聊天记录正在变化，请重试翻页')
  return result
}
export async function readFrozenGroupPage(id,options={}){
  const row=groupCache,slot=groupSlot
  const result=slot?await chunks.readFrozen(slot,'',id===groupCache?.id||id?.startsWith('circle:')?groupCache.id:id,options):{rows:[],start:0,total:0}
  collapseRowVersions(result.rows)
  if(groupCache!==row||groupSlot!==slot)throw Error('群聊记录正在变化，请重试翻页')
  return result
}
export function historyGenerationChanged(){return Object.assign(Error('聊天记录正在变化，请重试历史检索'),{code:'CHAT_HISTORY_GENERATION_CHANGED'})}
// Not a second archive or a cache: just the logical cold directory identity.
// It stays stable through ordinary dual-slot hot appends; deleting/replacing,
// marking private, restoring or freezing a segment changes the identity.
export function frozenRecallVersion(owners){
  return JSON.stringify([cacheSlot?chunks.coldVersion(cacheSlot,owners):[],groupSlot?chunks.coldVersion(groupSlot):[]])
}
export async function readFrozenRecall(owners,options={}){
  const privateRow=cache,privateSlot=cacheSlot,groupRow=groupCache,circleSlot=groupSlot
  const [privateRows,groupRows]=await Promise.all([
    privateSlot?chunks.candidates(privateSlot,{...options,owners}):[],
    circleSlot?chunks.candidates(circleSlot,options):[],
  ])
  if(cache!==privateRow||cacheSlot!==privateSlot||groupCache!==groupRow||groupSlot!==circleSlot)
    throw historyGenerationChanged()
  const conversations={}
  for(const r of privateRows)(conversations[r.owner]??=[]).push({...r.meta,messages:r.messages})
  return {conversations,group:groupRows.length?{...groupRows[0].meta,messages:groupRows[0].messages}:null}
}
const duePrefix=messages=>{const m=messages?.[0],at=Date.parse(m?.at||m?.createdAt||'');return !!m?.id&&Number.isFinite(at)&&at<Date.now()-CHAT_HOT_DAYS*86400000&&!m.pending&&!m.streaming}
// Called only in a quiet foreground window; the usual serialization/writability
// guards still hold. No backup file is rotated or created as an archive.
export async function freezeDueChatHistory(expected){
  if(cache&&cache.conversations===expected&&!largeChatPending()&&Object.values(cache.conversations).some(list=>list.some(c=>duePrefix(c.messages))))
    await saveLargeChats(cache.conversations,cache.activeConversationIds,{freeze:true})
  if(groupCache&&!groupChatPending()&&duePrefix(groupCache.messages))await saveGroupChat(groupCache,{freeze:true})
}
// 合成 id 双认：存量锚点 conversationId='circle:[成员id]' 与群聊
// 记录 id（首次迁移时原样捕获、之后与成员解耦）都认作同一群聊。
export function isGroupConversationId(id){
  return typeof id==='string'&&(id===groupCache?.id||id.startsWith('circle:'))
}
// 只切换了当前会话时不要整包重写快照：activeIds 写小键即可，
// 内存 cache 同步更新，下一次真实保存一并写进专库。
export function noteActiveConversationIds(activeConversationIds){
  if(!object(activeConversationIds))return
  if(isRestoreWriteGateActive()||isRestoreCommittedAwaitingReload())return
  if(leftoverRestoreJournal(globalThis.localStorage))return
  if(largeChatEnabled()&&!cache)return
  if(cache)cache.activeConversationIds=activeConversationIds
  try{
    const raw=globalThis.localStorage?.getItem(CHAT_ACTIVE)
    if(raw){try{if(!object(JSON.parse(raw)))preserveCorruptRaw(globalThis.localStorage,CHAT_ACTIVE,raw)}catch{preserveCorruptRaw(globalThis.localStorage,CHAT_ACTIVE,raw)}}
    globalThis.localStorage?.setItem(CHAT_ACTIVE,JSON.stringify(activeConversationIds))
  }catch{/* 专库里仍有旧值，下次保存修正 */}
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
function removeLegacyCopies(storage) {
  // 专库新代已落盘后清 legacy 镜像与快照聊天字段，防复活占配额。
  try {
    for (const key of CHAT_KEYS) storage.removeItem(key)
    const raw=storage.getItem(STATE)
    if(raw) storage.setItem(STATE, JSON.stringify(stripChatSnapshot(JSON.parse(raw))))
    void purgeStateHeavyFields(['conversations','messages','activeConversationIds'])
  } catch { /* marker 已阻止旧副本被本应用使用 */ }
}
async function writeLargeChats(conversations,activeConversationIds,{complete=false,freeze=false}={}) {
  const storage=globalThis.localStorage
  if(!storage)throw new Error('本机聊天存储无法打开')
  const enabled=largeChatEnabled(storage)
  collapseConversationVersions(conversations)
  const generation=Math.max(lastGeneration,generationOf(cache))+1
  const row={version:2,generation,conversations,activeConversationIds}
  if(!validChatRowShape(row))throw new Error('本机聊天数据格式无效，未写入')
  const oldSlot=cacheSlot,old=cache
  const pureFreeze=freeze&&old?.conversations===conversations
  const slot=cacheSlot?otherSlot(PRIVATE_SLOTS,cacheSlot):PRIVATE_SLOTS[0]
  bootLog('idb-save-start')
  const saved=await access('put',slot,row,{complete,freeze})
  bootLog('idb-save-done')
  lastGeneration=generation
  if(!enabled){
    storage.setItem(CHAT_STORE_MARKER,'indexed')
    removeLegacyCopies(storage)
    void cleanupResidualChatCopies(storage)
  }else{
    try{storage.setItem(CHAT_ACTIVE,JSON.stringify(activeConversationIds))}catch{/* 专库仍是权威 */}
  }
  cache=saved;cacheSlot=slot
  lastWarmupError=null
  if(saved.conversations!==conversations)try{globalThis.window?.dispatchEvent(new CustomEvent(CHAT_ARCHIVE_EVENT,{detail:{before:conversations,after:saved.conversations}}))}catch{}
  // A pure idle freeze does not change logical history. Normalize the
  // independent former current generation to the same immutable segments
  // while retaining its original generation number. Subsequent ordinary
  // append need not copy the whole cold directory into a legacy slot.
  if(pureFreeze&&oldSlot&&generationOf(old)>0&&saved.conversations!==conversations&&!saveQueue.length&&!globalThis.document?.hidden&&msSinceInteraction()>=8000){
    try{await chunks.write(oldSlot,{...saved,generation:old.generation},slot,saved,{interruptible:true})}
    catch(error){bootLog('chat-archive-second-slot-deferred',String(error?.message||error))}
  }
  return saved
}
function chatGateError(options){
  if(options?.restoreBypass)return null
  if(isRestoreWriteGateActive())return restoreWriteGateError('聊天保存')
  if(isRestoreCommittedAwaitingReload())return restoreCommittedError('聊天保存')
  if(leftoverRestoreJournal(globalThis.localStorage))return restoreJournalError('聊天保存')
  return null
}
// 保存合并（latest-wins）+ 预热闸：indexed 未预热先等预热，失败
// 明示拒绝不写；冷窗口保存与真历史结构合并。恢复走 bypass 权威替换。
export function saveLargeChats(conversations,activeConversationIds,options={}) {
  if(!validConversationsShape(conversations)||!object(activeConversationIds)
    ||!Object.values(activeConversationIds).every(id=>typeof id==='string'))
    return Promise.reject(new Error('本机聊天数据格式无效'))
  const gated=chatGateError(options)
  if(gated)return Promise.reject(gated)
  const row={conversations,activeConversationIds}
  const warmedAtCall=!!cache
  const enabledAtCall=largeChatEnabled()
  pending++
  return new Promise((resolve,reject)=>{
    const waiter={resolve:value=>{pending--;resolve(value)},reject:error=>{pending--;reject(error)}}
    const bypass=!!options?.restoreBypass
    const job={row,waiters:[waiter],bypass,complete:bypass||!!options?.complete,freeze:!!options?.freeze,warmedAtCall,enabledAtCall}
    if(saving){
      const tail=saveQueue[saveQueue.length-1]
      if(tail&&!tail.purge&&tail.bypass===bypass&&tail.complete===job.complete&&tail.freeze===job.freeze){
        tail.row=row;tail.waiters.push(waiter)
        tail.warmedAtCall=tail.warmedAtCall&&warmedAtCall
        tail.enabledAtCall=tail.enabledAtCall||enabledAtCall
      }else saveQueue.push(job)
      return
    }
    void runSaveJob(job)
  })
}
async function runSaveJob(current){
  saving=current
  try{
    const gatedNow=chatGateError({restoreBypass:current.bypass})
    if(gatedNow)throw gatedNow
    let finalRow=current.row
    if(largeChatEnabled()&&!cache)await warmupLargeChats()
    if(current.purge){
      if(largeChatEnabled()&&!cache)throw Error('聊天库未装载，上一代副本未能覆盖')
      if(cache&&cacheSlot)await access('put',otherSlot(PRIVATE_SLOTS,cacheSlot),cache)
      for(const w of current.waiters)w.resolve(cache)
      return
    }
    if(largeChatEnabled()&&cache&&!current.warmedAtCall&&!current.bypass){
      finalRow={
        conversations:mergeColdValues(cache.conversations,current.row.conversations),
        activeConversationIds:{...cache.activeConversationIds,...Object.fromEntries(
          Object.entries(current.row.activeConversationIds).filter(([,id])=>typeof id==='string'&&id))},
      }
    }
    const saved=await writeLargeChats(finalRow.conversations,finalRow.activeConversationIds,{complete:current.complete,freeze:current.freeze})
    if(!current.enabledAtCall)for(const q of saveQueue)q.warmedAtCall=true
    for(const w of current.waiters)w.resolve(saved)
  }catch(error){
    for(const w of current.waiters)w.reject(error)
  }finally{
    saving=null
    const next=saveQueue.shift()
    if(next)void runSaveJob(next)
  }
}

// ── 群聊记录：与私聊同库独立记录、独立双代，保存只克隆群聊行，
// 不整包克隆私聊。id 首次迁移原样捕获合成 id，之后键与成员解耦：
// 换成员不换 id、不成孤儿，存量锚点双认（isGroupConversationId）。
// 群聊保存串行队列（接缝 P1-1/2）：不再 latest-wins 合并——旧合并
// 把排队中的整行换掉，旁路追加与整份保存互相覆盖且 waiter 仍
// resolve 假成功。现每个 job FIFO 独立落盘、resolve 实际写入行；
// 旁路追加走 mutateGroupChat 在执行时读最新缓存读-改-写；整行
// 保存带 baseMessages（调用方编辑前的行集）时，执行时把缓存里
// base 之后并发追加的行并回（base 里有、incoming 里没有 = 调用方
// 删除，照删不复活）。恢复 bypass 权威替换不合并。
export function saveGroupChat(group,options={}){
  if(!validGroupShape(group))return Promise.reject(new Error('群聊数据格式无效，未写入'))
  const gated=chatGateError(options)
  if(gated)return Promise.reject(gated)
  return enqueueGroupSave({group,baseMessages:Array.isArray(options?.baseMessages)?options.baseMessages:null,
    bypass:!!options?.restoreBypass,complete:!!options?.restoreBypass||!!options?.complete,freeze:!!options?.freeze})
}
export function mutateGroupChat(mutator,options={}){
  if(typeof mutator!=='function')return Promise.reject(new Error('群聊修改无效，未写入'))
  const gated=chatGateError(options)
  if(gated)return Promise.reject(gated)
  return enqueueGroupSave({mutator,bypass:!!options?.restoreBypass,complete:!!options?.restoreBypass||!!options?.complete,freeze:!!options?.freeze})
}
function enqueueGroupSave(job){
  return new Promise((resolve,reject)=>{
    job.waiters=[{resolve,reject}]
    if(groupSaving){groupSaveQueue.push(job);return}
    void runGroupSaveJob(job)
  })
}
async function runGroupSaveJob(current){
  groupSaving=current
  try{
    const gatedNow=chatGateError({restoreBypass:current.bypass})
    if(gatedNow)throw gatedNow
    if(!groupLoaded){
      // 预热：群聊双槽损坏时 warmup 只隔离群聊不抛（私聊照常），
      // 这里必须查 lastGroupWarmupError 明示拒绝，绝不拿界面空
      // 历史整份覆盖损坏原文。恢复 bypass 是权威修复路，放行。
      // 私聊损坏抛错但群聊已装载时不连坐群聊保存。
      try{await warmupLargeChats()}
      catch(error){if(!groupLoaded)throw lastGroupWarmupError||error}
      if(lastGroupWarmupError&&!current.bypass)throw lastGroupWarmupError
    }
    if(current.purge){
      if(lastGroupWarmupError)throw lastGroupWarmupError
      if(groupCache&&groupSlot)await access('put',otherSlot(GROUP_SLOTS,groupSlot),groupCache)
      for(const w of current.waiters)w.resolve(groupCache)
      return
    }
    if(current.mutator){
      const next=current.mutator(groupCache)
      if(next==null){for(const w of current.waiters)w.resolve(groupCache);return}
      if(!validGroupShape(next))throw new Error('群聊数据格式无效，未写入')
      current.group=next
    }else if(!current.bypass&&current.baseMessages&&groupCache&&groupCache.id===current.group.id){
      const baseIds=new Set(current.baseMessages.map(row=>row?.id))
      const incomingIds=new Set(current.group.messages.map(row=>row.id))
      const concurrent=groupCache.messages.filter(row=>!baseIds.has(row.id)&&!incomingIds.has(row.id))
      if(concurrent.length)current.group={...current.group,
        messages:[...current.group.messages,...concurrent]
          .sort((a,b)=>String(a.at||'').localeCompare(String(b.at||'')))}
    }
    collapseRowVersions(current.group.messages)
    const generation=Math.max(lastGroupGeneration,generationOf(groupCache))+1
    const row={...current.group,version:2,generation}
    if(!validGroupShape(row))throw new Error('群聊数据格式无效，未写入')
    const oldSlot=groupSlot,old=groupCache,pureFreeze=current.freeze&&current.group===old
    const slot=groupSlot?otherSlot(GROUP_SLOTS,groupSlot):GROUP_SLOTS[0]
    const saved=await access('put',slot,row,{complete:current.complete,freeze:current.freeze})
    lastGroupGeneration=generation
    groupCache=saved;groupSlot=slot;groupLoaded=true
    if(pureFreeze&&oldSlot&&generationOf(old)>0&&saved.messages!==row.messages&&!groupSaveQueue.length&&!globalThis.document?.hidden&&msSinceInteraction()>=8000){
      try{await chunks.write(oldSlot,{...saved,generation:old.generation},slot,saved,{interruptible:true})}
      catch(error){bootLog('group-archive-second-slot-deferred',String(error?.message||error))}
    }
    // 专库已是新源：legacy 群聊键/回复偏好键清掉，不留第二份。
    if(typeof row.legacyGroupKey==='string'&&row.legacyGroupKey){
      const storage=globalThis.localStorage
      try{await removeHeavyLocal(GROUP_CHAT_KEY_PREFIX+row.legacyGroupKey,storage,{restoreBypass:current.bypass})}catch{/* 下次保存再清 */}
      try{storage?.removeItem(GROUP_REPLY_KEY_PREFIX+row.legacyGroupKey)}catch{/* 同上 */}
    }
    if(saved.messages!==row.messages)try{globalThis.window?.dispatchEvent(new CustomEvent(CHAT_ARCHIVE_EVENT,{detail:{group:true}}))}catch{}
    try{globalThis.window?.dispatchEvent(new CustomEvent(GROUP_CHAT_EVENT,{detail:{id:row.id}}))}catch{/* Node 无 window */}
    for(const w of current.waiters)w.resolve(saved)
  }catch(error){
    for(const w of current.waiters)w.reject(error)
  }finally{
    groupSaving=null
    const next=groupSaveQueue.shift()
    if(next)void runGroupSaveJob(next)
  }
}
// 销毁覆盖双代旧槽：上一代整份聊天含已销毁内容，销毁时把旧槽
// 覆盖成当前代（或删旧槽），残余副本一并清。无缓存时无事可做
// （旧槽若存在会在预热时装载，销毁入口都在预热之后）。
export async function purgeChatPreviousGenerations(){
  // 未预热就销毁：先预热装载当前代再覆盖旧槽；预热失败明示抛错，
  // 不静默 no-op 让已销毁内容留在上一代里还报清理成功。
  if((largeChatEnabled()&&!cache)||!groupLoaded)await warmupLargeChats()
  if(largeChatEnabled()&&!cache)throw new Error('聊天库未装载，上一代副本未能覆盖')
  if(lastGroupWarmupError)throw lastGroupWarmupError
  // Take the actual newest cache inside each existing serial queue. A
  // purge must not overwrite a generation concurrently being saved.
  const privatePurge=new Promise((resolve,reject)=>{
    pending++
    const job={purge:true,bypass:false,waiters:[{
      resolve:value=>{pending--;resolve(value)},reject:error=>{pending--;reject(error)}
    }]}
    if(saving)saveQueue.push(job);else void runSaveJob(job)
  })
  await Promise.all([privatePurge,enqueueGroupSave({purge:true,bypass:false})])
  await cleanupResidualChatCopies()
}

// Restore only the provided logical keys. Callers still own the rest of the
// backup transaction (remembered facts, attachments, preferences).
// 群聊键（旧备份同构）在此收进专库群聊记录，不再落回 legacy 键；
// 回滚同时回私聊与群聊旧代。
export async function applyLargeChatRestore(storage, values, allowMigration=false, force=false, {mergeGroup=false,clearMissingGroup=false}={}) {
  if(storage!==globalThis.localStorage)return {values}
  const groupKeys=Object.keys(values).filter(key=>
    key.startsWith(GROUP_CHAT_KEY_PREFIX)||key.startsWith(GROUP_REPLY_KEY_PREFIX))
  const hasChat=CHAT_KEYS.some(key=>Object.hasOwn(values,key))
  if(!hasChat&&!groupKeys.length&&!clearMissingGroup)return {values}
  const needed=largeChatEnabled(storage)||allowMigration&&(force||hasChat&&Math.max(values[CHAT_CONVERSATIONS]?.length??0,values[CHAT_MESSAGES]?.length??0)>600_000)
  if(!needed&&!groupKeys.length&&!clearMissingGroup)return {values}
  await warmupLargeChats()
  const current=key=>JSON.parse(readChatStorage(key,storage)||'{}')
  const complete=await readCompleteLargeChats()
  const oldConvs=largeChatEnabled(storage)&&complete?complete.conversations
    :restoreConversationLists({conversations:current(CHAT_CONVERSATIONS),messages:current(CHAT_MESSAGES)})
  const oldActive=pickActiveConversationIds(oldConvs,
    largeChatEnabled(storage)&&cache?cache.activeConversationIds:current(CHAT_ACTIVE))
  const oldGroup=await readCompleteGroupChat()
  const light=Object.fromEntries(Object.entries(values).filter(([key])=>
    !(needed&&CHAT_KEYS.includes(key))&&!groupKeys.includes(key)))
  if(needed&&typeof light[STATE]==='string') light[STATE]=JSON.stringify(stripChatSnapshot(JSON.parse(light[STATE])))
  // 群聊恢复：取备份里第一份群聊记录（同构备份只有一份），
  // id 按其 legacy 键原样重建合成 id，存量锚点继续双认。
  let nextGroup=oldGroup
  const chatKeys=groupKeys.filter(key=>key.startsWith(GROUP_CHAT_KEY_PREFIX))
  if(chatKeys.length){
    // 旧备份换过成员会有多份群聊键：全部合并进一份专库记录
    // （按 messageId 去重、按时间排），不静默丢掉第二份；
    // 存量锚点 circle:[旧成员] 仍双认。回复偏好取最后一份带偏好的。
    const byId=new Map();const memberIds=new Set();let replyPrefs
    for(const chatKey of chatKeys){
      const rows=JSON.parse(values[chatKey])
      if(!Array.isArray(rows))throw new Error('备份群聊数据格式无效，未恢复')
      const key=chatKey.slice(GROUP_CHAT_KEY_PREFIX.length)
      try{const parsed=JSON.parse(key);if(Array.isArray(parsed))for(const id of parsed)if(typeof id==='string')memberIds.add(id)}catch{/* 键名非成员数组时只合并消息 */}
      for(const row of rows){if(!row||typeof row.id!=='string'||typeof row.text!=='string')throw new Error('备份群聊数据格式无效，未恢复');if(!byId.has(row.id))byId.set(row.id,row)}
      const replyRaw=values[GROUP_REPLY_KEY_PREFIX+key]
      if(replyRaw)replyPrefs=JSON.parse(replyRaw)
    }
    if(mergeGroup&&oldGroup){
      for(const row of oldGroup.messages)byId.set(row.id,row)
      // 群聊身份、成员与偏好以当前为准，避免恢复旧群时改掉成员。
      memberIds.clear();for(const id of oldGroup.memberIds||[])memberIds.add(id)
      replyPrefs=oldGroup.replyPrefs
    }
    const legacyGroupKey=mergeGroup&&oldGroup?.legacyGroupKey||chatKeys[0].slice(GROUP_CHAT_KEY_PREFIX.length)
    nextGroup={
      id:mergeGroup&&oldGroup?.id||'circle:'+legacyGroupKey,legacyGroupKey,
      memberIds:[...memberIds],
      messages:[...byId.values()].sort((a,b)=>String(a.at||'').localeCompare(String(b.at||''))),
      ...(replyPrefs?{replyPrefs}:{}),
    }
    if(!validGroupShape(nextGroup))throw new Error('备份群聊数据格式无效，未恢复')
  }else if(clearMissingGroup&&oldGroup){nextGroup={...oldGroup,messages:[]}}
  let privateWritten=false,groupWritten=false
  const rollback=async()=>{
    let failure
    if(privateWritten)try{await saveLargeChats(oldConvs,oldActive,{restoreBypass:true})}catch(error){failure=error}
    if(groupWritten)try{
      if(oldGroup)await saveGroupChat(oldGroup,{restoreBypass:true})
      else{
        await Promise.all(GROUP_SLOTS.map(slot=>access('delete',slot)))
        groupCache=undefined;groupSlot=undefined
      }
    }catch(error){failure ||= error}
    if(failure)throw failure
  }
  try{
    if(needed&&hasChat){
      const nextVal=key=>Object.hasOwn(values,key)?JSON.parse(values[key]):undefined
      const nextConvs=Object.hasOwn(values,CHAT_CONVERSATIONS)||Object.hasOwn(values,CHAT_MESSAGES)
        ? restoreConversationLists({conversations:nextVal(CHAT_CONVERSATIONS),messages:nextVal(CHAT_MESSAGES)})
        :oldConvs
      const nextActive=pickActiveConversationIds(nextConvs,nextVal(CHAT_ACTIVE)??oldActive)
      await saveLargeChats(nextConvs,nextActive,{restoreBypass:true})
      privateWritten=true
    }
    if(nextGroup!==oldGroup){await saveGroupChat(nextGroup,{restoreBypass:true});groupWritten=true}
  }catch(error){
    // 任何一个子库失败，都先撤销已完成的另一个；撤销失败则保留外层 journal。
    try{await rollback()}catch(rollbackError){throw Object.assign(new Error('聊天恢复回滚不完整',{cause:rollbackError}),{restoreRollbackIncomplete:true})}
    if(privateWritten)error.chatPrivateRolledBack=true
    throw error
  }
  return {values:light,privateRestored:privateWritten,groupRestored:groupWritten,rollback:privateWritten||groupWritten?rollback:undefined}
}
