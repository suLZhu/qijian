import {readChatStorage} from './largeChatStore.mjs'
import {readHeavyLocal} from './idbStateStore.mjs'
import {phoneLayoutKey} from './phoneGrid.mjs'
import {sharedWidgetStorageId,widgetStorageKey} from './widgetContext.mjs'
import {CANDY_KEY} from './candyCabinet.mjs'
import {isChatComponentKey} from './backups.mjs'
// Project a backup by stable assistant ID, never by its displayed name.
import { assetIdsOfMessages, collectReferencedAssetIds } from './attachmentRefs.mjs'
import { pickActiveConversationIds, pickActiveMessagesFromSnapshot, restoreConversationLists } from './cloudRecovery.mjs'
import { LEGACY_MEMORY_KEY } from './memoryDatabase.mjs'
import { DREAM_TABLES } from './dreamStore.mjs'
import { backupStorageMode } from './backupStorage.mjs'
import { mergeTokenLedgerValues } from './tokenLedger.mjs'
import { mergeMediaUsageRows } from './usageLedger.mjs'
import { backupPolicyRows, mergeBackupPolicyValues, mergeBackupBoundaryValue, SETTINGS_SMALL_KEYS, isSettingsSmallKey, mergeSettingsSmallValue } from './backupSlim.mjs'

const CONVS = 'ai-home.conversations', MESSAGES = 'ai-home.messages', ACTIVE = 'ai-home.activeConversationIds'
const chatKeys = [CONVS, MESSAGES, ACTIVE]
const memoryPreferences = ['ai-home.midTermMemory.', 'ai-home.destroyedIntercept.v1.'] // memoryModels/memoryAuto 是模型配置，不进瘦包（修6）
const SNAPSHOT_KEY = 'ai-home.local.state'
// 按助手裁剪时快照只带该助手自己的字段分片（聊天/记忆 map 只留本人），
// 恢复侧字段级合并进当前快照——不带则启动时旧快照盖回镜像，恢复
// 静默不生效；整包带则串代覆盖另一位。
function scopedSnapshot(source, id, fields) {
  const raw = source[SNAPSHOT_KEY]
  if (typeof raw !== 'string') return null
  let snapshot
  try { snapshot = JSON.parse(raw) } catch { return null }
  if (!snapshot || typeof snapshot !== 'object' || Array.isArray(snapshot)) return null
  const part = {}
  for (const field of fields) {
    const value = snapshot[field]
    if (field === 'identityCard') {
      if (value && typeof value === 'object' && !Array.isArray(value)) part[field] = value
      continue
    }
    if (value && typeof value === 'object' && !Array.isArray(value))
      part[field] = Object.hasOwn(value, id) ? { [id]: value[id] } : {}
  }
  return Object.keys(part).length ? JSON.stringify(part) : null
}
function scopedMirrorMap(source, key, id) {
  const raw = source[key]
  if (typeof raw !== 'string') return null
  let value
  try { value = JSON.parse(raw) } catch { return null }
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  return JSON.stringify(Object.hasOwn(value, id) ? { [id]: value[id] } : {})
}
export const isAssistantBackupKind = kind => kind === 'chat' || kind === 'memory'
const validId = id => typeof id === 'string' && /^assistant-[a-zA-Z0-9-]{4,}$/.test(id) && id.length <= 64
const map = (value, label) => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(label + '格式无效')
  return value
}
const read = (raw, fallback) => {
  if (raw == null) return fallback
  try { return JSON.parse(raw) } catch { throw new Error('备份或当前数据不是有效的 JSON，未修改数据') }
}
const rows = (value, label) => {
  if (!Array.isArray(value)) throw new Error(label + '格式无效')
  return value
}
const checkOwner = id => {
  if (!validId(id)) throw new Error('请先选择要备份或恢复的助手')
}
const ownEntry = (data, id) => Object.hasOwn(data,id) ? {[id]:data[id]} : {}
function readChat(local, key) { return map(read(local[key], {}), '聊天备份') }
function chatLocal(source, id, exporting) {
  const conversations = ownEntry(readChat(source,CONVS),id)
  const messages = ownEntry(readChat(source,MESSAGES),id)
  const active = ownEntry(readChat(source,ACTIVE),id)
  if (!exporting && !Object.hasOwn(conversations,id) && !Object.hasOwn(messages,id)) throw new Error('这份备份没有所选助手的聊天记录，未恢复')
  if (Object.hasOwn(conversations,id)) {
    for (const c of rows(conversations[id], '会话')) {
      if (!c || typeof c.id !== 'string' || !c.id || (c.assistantId != null && c.assistantId !== id)) throw new Error('会话归属或编号无效')
      rows(c.messages,'会话消息')
    }
  }
  if (Object.hasOwn(messages,id)) rows(messages[id],'聊天消息')
  if (Object.hasOwn(active,id) && typeof active[id] !== 'string') throw new Error('当前会话编号无效')
  // Keep legacy messages and their attachment references if there is no modern conversation list.
  if (!Object.hasOwn(conversations,id) && !Object.hasOwn(messages,id)) conversations[id] = []
  const assets = collectReferencedAssetIds({conversations,messages})
  const widgetIds = new Set()
  // Older saved previews can have a stable attachment URL but no assetId.
  const visit = messages => {
    for (const message of messages ?? []) for (const attachment of message?.attachments ?? []) {
      const widgetId=attachment?.widgetId||attachment?.assetId
      if(attachment?.type==='application/x-qijian-widget'&&typeof widgetId==='string'&&/^[\w-]{1,80}$/.test(widgetId))widgetIds.add(widgetId)
    }
  }
  visit(messages[id])
  for (const conversation of conversations[id] ?? []) visit(conversation.messages)
  // 三人群聊随聊天分类走：按前缀扫描现存键（不按当前成员重算键名），
  // 只带成员数组含所选助手的群，防串号；群聊图片附件 id 并入 assets。
  const circle={}
  for (const [key,value] of Object.entries(source)) {
    const isChat=key.startsWith('ai-home.companionCircle.chat.v1.')
    const isReply=key.startsWith('ai-home.companionCircle.reply.v1.')
    if ((!isChat&&!isReply)||typeof value!=='string') continue
    let members
    try { members=JSON.parse(key.slice(key.indexOf('.v1.')+4)) } catch { continue }
    if (!Array.isArray(members)||!members.includes(id)) continue
    if (isChat) {
      for (const asset of assetIdsOfMessages(rows(read(value,null),'群聊备份'),{includeBody:true})) assets.add(asset)
    }
    circle[key]=value
  }
  return {conversations,messages,active,assets,circle,widgetIds}
}
function chatValues({conversations,messages,active,circle}, id, exportedAt) {
  const at = Number.isFinite(Date.parse(exportedAt)) ? new Date(exportedAt).toISOString() : '1970-01-01T00:00:00.000Z'
  const lists = restoreConversationLists({conversations,messages}, {}, at)
  const chosen = pickActiveConversationIds(lists,active)
  const current = pickActiveMessagesFromSnapshot(lists,chosen)
  return {[CONVS]:JSON.stringify({[id]:lists[id] ?? []}),[MESSAGES]:JSON.stringify({[id]:current[id] ?? []}),[ACTIVE]:JSON.stringify({[id]:chosen[id] ?? ''}),...(circle||{})}
}
function candyCabinets(raw){
  const state=map(read(raw,null),'糖果柜备份')
  return map(state.cabinets,'糖果柜归属')
}
function layoutDocument(raw){
  const layout=map(read(raw,null),'互动组件备份')
  if(typeof raw!=='string'||raw.length>128000||layout.schemaVersion!==1||layout.kind!=='desktop'||!Array.isArray(layout.items)||layout.items.length>48)throw Error('互动组件备份格式无效')
  const seen=new Set()
  const sizes={'1×1':[1,1],'2×1':[2,1],'2×2':[2,2],'4×2':[4,2],'4×4':[4,4]}
  for(const row of layout.items){
    if(!row||typeof row.id!=='string'||! /^[\w-]{1,80}$/.test(row.id)||seen.has(row.id))throw Error('互动组件编号无效')
    const size=sizes[row.size]
    if(!size||!['memory','dream','album','custom'].includes(row.type)||!Number.isInteger(row.x)||!Number.isInteger(row.y)||row.x<0||row.y<0||row.x+size[0]>4||row.y+size[1]>120)throw Error('互动组件尺寸或位置无效')
    seen.add(row.id)
  }
  return layout
}
function ownBackupBoundaryKeys(id) {
  return ['ai-home.skills.'+id, 'ai-home.phoneCalls.v1.'+encodeURIComponent(id), 'ai-home.chat.voiceReplies.'+id]
}
function scopeChatComponents(source,id,widgetIds){
  const out={}
  // 设置小件是全局的（工具/通知开关、定位城市）：按助手包也带，
  // 恢复时走合并语义（本机显式优先），不因选一位助手恢复就丢。
  for (const key of SETTINGS_SMALL_KEYS) if (typeof source[key] === 'string') out[key] = source[key]
  for (const key of ownBackupBoundaryKeys(id)) if (typeof source[key] === 'string') out[key] = source[key]
  if (typeof source['ai-home.local.policies'] === 'string')
    out['ai-home.local.policies'] = JSON.stringify(backupPolicyRows(source['ai-home.local.policies']).filter(row => row.person === id))
  // 助手自己的糖罐代码卡随聊天分类走（与糖果柜同口径按助手裁剪）；
  // 顾惟收藏罐（__user__）不进按助手备份，恢复时不覆盖他的收藏。
  const sugarKey='ai-home.sugarJar.v1.'+encodeURIComponent(id)
  if(typeof source[sugarKey]==='string'){
    rows(read(source[sugarKey],null),'糖罐备份')
    out[sugarKey]=source[sugarKey]
  }
  if(typeof source[CANDY_KEY]==='string'){
    const cabinets=candyCabinets(source[CANDY_KEY])
    if(Object.hasOwn(cabinets,id))out[CANDY_KEY]=JSON.stringify({version:1,cabinets:{[id]:cabinets[id]}})
  }
  const layoutKey=phoneLayoutKey(id)
  if(widgetIds.size&&typeof source[layoutKey]==='string'){
    const doc=layoutDocument(source[layoutKey])
    const items=doc.items.filter(row=>row.type==='custom'&&widgetIds.has(row.id))
    if(items.length)out[layoutKey]=JSON.stringify({...doc,items})
  }
  for(const widgetId of widgetIds){
    for(const scopeId of [widgetId,sharedWidgetStorageId(widgetId)]){
      const key=widgetStorageKey(id,scopeId)
      for(const candidate of [key,key+'.interactive-state'])if(typeof source[candidate]==='string')out[candidate]=source[candidate]
    }
  }
  return out
}
// 按助手账（补29）：只带本人 media 用量、本人累计账行与本人价格；
// 中转账本站点配置是共用的，不进按助手包（整包才带）。seen 全带
// （只有哈希），恢复合并时防双计。
function scopeLedger(source,id){
  const out={}
  const mediaKey='ai-home.mediaUsage.'+id
  if(typeof source[mediaKey]==='string'){rows(read(source[mediaKey],null),'用量记录备份');out[mediaKey]=source[mediaKey]}
  if(typeof source['ai-home.tokenLedger.v1']==='string'){
    const ledger=read(source['ai-home.tokenLedger.v1'],null)
    if(ledger&&typeof ledger==='object'&&!Array.isArray(ledger)&&ledger.rows&&typeof ledger.rows==='object'){
      const ownRows=Object.fromEntries(Object.entries(ledger.rows).filter(([,row])=>row?.assistantId===id))
      out['ai-home.tokenLedger.v1']=JSON.stringify({...ledger,rows:ownRows})
    }
  }
  if(typeof source['ai-home.usagePricing']==='string'){
    const pricing=read(source['ai-home.usagePricing'],null)
    if(pricing&&typeof pricing==='object'&&!Array.isArray(pricing)){
      const own={}
      if(pricing[id])own[id]=pricing[id]
      if(pricing['*'])own['*']=pricing['*']
      if(Object.keys(own).length)out['ai-home.usagePricing']=JSON.stringify(own)
    }
  }
  return out
}
const currentComponent=(storage,key)=>storage===globalThis.localStorage?readHeavyLocal(key,storage):storage.getItem(key)
function attachmentRows(container, ids) {
  if (!container || !Object.hasOwn(container,'attachments')) return {}
  return {attachments:rows(container.attachments,'附件备份').filter(row=>ids.has(row?.id))}
}
function recordsFor(input, id, label, ownerField, secondField) {
  return rows(input,label).filter(row=>{
    const owner = row?.[ownerField]
    const second = secondField ? row?.[secondField] : undefined
    if (!validId(owner) || (second != null && second !== owner)) throw new Error(label + '的助手归属无效')
    return owner === id
  })
}
export function scopedChatAssetIds(local,id) {
  checkOwner(id)
  return chatLocal(local,id,true).assets
}

// Reused by export and restore of current, old multi-assistant, and overall files.
export function scopeAssistantBackup(payload, kind, id, {exporting = false, name} = {}) {
  if (!isAssistantBackupKind(kind)) throw new Error('这个备份类型不能按助手恢复')
  checkOwner(id)
  if (payload.kind !== kind && payload.kind !== 'full') throw new Error('备份类型不匹配')
  if (Object.hasOwn(payload,'assistant') && (payload.kind !== kind || payload.assistant?.id !== id)) throw new Error('此备份属于另一位助手，不能恢复到当前助手')
  const source = map(payload.data.local ?? {}, '本机备份')
  const remote = map(payload.data.server ?? {}, '服务器备份')
  const data = {local:{},server:{}, storageMode:backupStorageMode(payload,payload.kind)}
  if (kind === 'chat') {
    const chat = chatLocal(source,id,exporting)
    data.local = {...chatValues(chat,id,payload.exportedAt),...scopeChatComponents(source,id,chat.widgetIds),...scopeLedger(source,id)}
    const chatSnapshot = scopedSnapshot(source, id, ['conversations', 'messages', 'activeConversationIds'])
    if (chatSnapshot) data.local[SNAPSHOT_KEY] = chatSnapshot
    if (payload.data.indexed !== undefined) data.indexed = attachmentRows(payload.data.indexed,chat.assets)
    data.server = attachmentRows(remote,chat.assets)
  } else {
    let found = false
    if (Object.hasOwn(source,LEGACY_MEMORY_KEY)) {
      const own = recordsFor(read(source[LEGACY_MEMORY_KEY],null),id,'本机记忆','person','assistantId')
      data.local[LEGACY_MEMORY_KEY] = JSON.stringify(own)
      found ||= own.length > 0
    }
    if (Object.hasOwn(remote,'memory')) {
      const memory = map(remote.memory,'服务器记忆')
      if (Object.hasOwn(memory,id)) {
        const own = rows(memory[id],'服务器记忆')
        if (own.some(row=>!row || (row.person != null && row.person !== id) || (row.assistantId != null && row.assistantId !== id))) throw new Error('服务器记忆助手归属无效')
        data.server.memory = {[id]:own}
        found = true
      }
    }
    for (const prefix of memoryPreferences) {
      const key = prefix + encodeURIComponent(id)
      if (typeof source[key] === 'string') { data.local[key] = source[key]; found = true }
    }
    if (payload.data.memoryTombstones !== undefined) {
      data.memoryTombstones = recordsFor(payload.data.memoryTombstones,id,'记忆销毁标记','assistantId')
      found ||= data.memoryTombstones.length > 0
    }
    if (payload.data.emotionStates !== undefined) {
      data.emotionStates = recordsFor(payload.data.emotionStates,id,'情绪备份','assistantId')
      found ||= data.emotionStates.length > 0
    }
    if (payload.data.dreaming !== undefined) {
      const dream = map(payload.data.dreaming,'做梦备份')
      data.dreaming = {}
      for (const table of DREAM_TABLES) if (Object.hasOwn(dream,table)) {
        const own = recordsFor(dream[table],id,'做梦备份','assistantId')
        data.dreaming[table] = own
        found ||= own.length > 0
      }
    }
    // 画像状态键（未编码 id 后缀）与记忆镜像/快照分片只带本人。
    const profileKey = 'ai-home.profileTraits.' + id
    if (typeof source[profileKey] === 'string') { data.local[profileKey] = source[profileKey]; found = true }
    for (const key of ['ai-home.memoryCore.' + id, 'ai-home.memoryCoreMigrated.v2.' + id, 'ai-home.nightDream.' + id, 'ai-home.identityCard', 'ai-home.identityMigrated'])
      if (typeof source[key] === 'string') { data.local[key] = source[key]; found = true }
    for (const key of ['ai-home.memory', 'ai-home.memoryEntries']) {
      const mirror = scopedMirrorMap(source, key, id)
      if (mirror) { data.local[key] = mirror; found = true }
    }
    const memorySnapshot = scopedSnapshot(source, id, ['memory', 'memoryEntries', 'memoryCore', 'identityCard'])
    if (memorySnapshot) { data.local[SNAPSHOT_KEY] = memorySnapshot; found = true }
    if (payload.data.albums !== undefined) {
      const albums = map(payload.data.albums, '相册备份')
      const albumRows = rows(albums.rows ?? [], '相册备份').filter(row => row?.assistantId === id)
      const ownKeys = new Set(albumRows.map(row => JSON.stringify([row.workspaceId, row.userId, row.assistantId, row.personaVersion, row.id])))
      data.albums = {
        rows: albumRows,
        assets: rows(albums.assets ?? [], '相册备份').filter(asset =>
          ownKeys.has(JSON.stringify([asset?.workspaceId, asset?.userId, asset?.assistantId, asset?.personaVersion, asset?.id]))),
      }
      found ||= albumRows.length > 0
    }
    if (!found && !exporting && !payload.assistant) throw new Error('这份备份没有所选助手的记忆，未恢复')
  }
  // 瘦包段随裁剪走：名册只留本人、池索引原样（恢复对账用）。
  if (payload.data.slim === 1) {
    data.slim = 1
    if (payload.data.mediaIndex !== undefined) data.mediaIndex = payload.data.mediaIndex
    if (payload.data.settingsMeta !== undefined) data.settingsMeta = payload.data.settingsMeta
    if (payload.data.roster) data.roster = {
      assistants: (payload.data.roster.assistants || []).filter(row => row?.id === id),
      userAvatars: payload.data.roster.userAvatars || {},
    }
  }
  return {app:payload.app,kind,version:payload.version,exportedAt:payload.exportedAt,assistant:{id,name:name ?? payload.assistant?.name ?? id},data}
}

export function mergeAssistantChatRestore(storage, incoming, id, completeChat) {
  checkOwner(id)
  const merged = Object.fromEntries(chatKeys.map(key=>{
    const projected = readChat(incoming,key)
    if (!Object.hasOwn(projected,id) || Object.keys(projected).length !== 1) throw new Error('聊天恢复范围无效')
    const complete = completeChat && (key === CONVS ? completeChat.conversations : key === ACTIVE ? completeChat.activeConversationIds : pickActiveMessagesFromSnapshot(completeChat.conversations,completeChat.activeConversationIds))
    const current = map(complete ?? read(readChatStorage(key,storage),{}),'当前聊天')
    return [key,JSON.stringify({...current,[id]:projected[id]})]
  }))
  // 群聊键与快照分片不是 per-assistant map，原样带回（快照由恢复侧
  // 字段级合并，群聊键本身即该群的完整记录）。
  for (const [key, value] of Object.entries(incoming)) {
    if(chatKeys.includes(key)||typeof value!=='string')continue
    if(key===CANDY_KEY){
      const own=candyCabinets(value)
      if(Object.keys(own).length!==1||!Object.hasOwn(own,id))throw Error('糖果柜恢复归属无效')
      const raw=currentComponent(storage,key),current=raw==null?{}:candyCabinets(raw)
      merged[key]=JSON.stringify({version:1,cabinets:{...current,[id]:own[id]}})
    }else if(key===phoneLayoutKey(id)){
      const part=layoutDocument(value)
      if(part.items.some(row=>row.type!=='custom'))throw Error('互动组件恢复范围无效')
      const raw=currentComponent(storage,key),current=raw==null?[]:layoutDocument(raw).items
      const ids=new Set(part.items.map(row=>row.id))
      const items=[...current.filter(row=>!ids.has(row.id)),...part.items]
      if(items.length>48)throw Error('互动组件恢复超过上限，原桌面未修改')
      const rendered=JSON.stringify({...part,items})
      if(rendered.length>128000)throw Error('互动组件恢复超过存储上限，原桌面未修改')
      merged[key]=rendered
    }else if(isChatComponentKey(key)){
      // 范围二次校验：来自旧或手改文件的另一位助手存档不能混入。
      const prefix='ai-home.widgetContext.'
      if(!key.startsWith(prefix))throw Error('互动组件恢复范围无效')
      const scope=JSON.parse(decodeURIComponent(key.slice(prefix.length).replace(/\.interactive-state$/,'')))
      if(scope[2]!==id||key!==widgetStorageKey(id,scope[4])&&key!==widgetStorageKey(id,scope[4])+'.interactive-state')throw Error('互动组件恢复归属无效')
      merged[key]=value
    }else if(key.startsWith('ai-home.sugarJar.v1.')){
      if(key!=='ai-home.sugarJar.v1.'+encodeURIComponent(id))throw Error('糖罐恢复归属无效')
      rows(read(value,null),'糖罐备份')
      merged[key]=value
    }else if(key==='ai-home.local.policies'){
      if (backupPolicyRows(value).some(row => row.person !== id)) throw Error('工具权限恢复归属无效')
      merged[key]=mergeBackupPolicyValues(currentComponent(storage,key),value)
    }else if(key.startsWith('ai-home.skills.')||key.startsWith('ai-home.phoneCalls.v1.')||key.startsWith('ai-home.chat.voiceReplies.')){
      if(!ownBackupBoundaryKeys(id).includes(key))throw Error('助手小件恢复归属无效')
      // 按助手恢复同为合并语义（P1-9）：逐条并集、本地较新胜，
      // 不拿旧包整份盖掉备份后新建的技能/通话记录/语音开关。
      merged[key]=mergeBackupBoundaryValue(key,currentComponent(storage,key),value)
    }else if(key==='ai-home.homeLife.v1'){
      // 冰箱贴/邮局/收藏柜是三人共享键，不进按助手导出；旧/手改包
      // 带了也只逐条并集，绝不整份盖掉另外两人的便签信件物品。
      merged[key]=mergeBackupBoundaryValue(key,currentComponent(storage,key),value)
    }else if(key==='ai-home.tokenLedger.v1'){
      // 累计账只增不减：与本机账合并，不拿按助手包盖掉另一位。
      merged[key]=mergeTokenLedgerValues(currentComponent(storage,key),value)
    }else if(key.startsWith('ai-home.mediaUsage.')){
      if(key!=='ai-home.mediaUsage.'+id)throw Error('用量记录恢复归属无效')
      const incomingRows=rows(read(value,null),'用量记录备份')
      const raw=currentComponent(storage,key),currentRows=raw==null?[]:rows(read(raw,null),'用量记录备份')
      // 无 id 行内容键去重+盖稳定 id，与整包恢复同口径（P1-3）。
      merged[key]=JSON.stringify(mergeMediaUsageRows(currentRows,incomingRows))
    }else if(key==='ai-home.usagePricing'){
      const incomingPricing=map(read(value,null),'价格备份')
      const raw=currentComponent(storage,key),currentPricing=raw==null?{}:map(read(raw,null),'价格备份')
      merged[key]=JSON.stringify({...currentPricing,...incomingPricing})
    }else if(isSettingsSmallKey(key)){
      // 全局设置小件合并恢复：本机显式设过优先，关掉的不冲回开。
      merged[key]=mergeSettingsSmallValue(key,currentComponent(storage,key),value)
    }else if(key.startsWith('ai-home.phoneLayout.')||key.startsWith('ai-home.widgetContext.'))throw Error('互动组件恢复键无效或含授权信息')
    else merged[key]=value
  }
  return merged
}
