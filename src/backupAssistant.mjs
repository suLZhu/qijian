import {readChatStorage} from './largeChatStore.mjs'
// Project a backup by stable assistant ID, never by its displayed name.
import { collectReferencedAssetIds } from './attachmentRefs.mjs'
import { pickActiveConversationIds, pickActiveMessagesFromSnapshot, restoreConversationLists } from './cloudRecovery.mjs'
import { LEGACY_MEMORY_KEY } from './memoryDatabase.mjs'
import { DREAM_TABLES } from './dreamStore.mjs'
import { backupStorageMode } from './backupStorage.mjs'

const CONVS = 'ai-home.conversations', MESSAGES = 'ai-home.messages', ACTIVE = 'ai-home.activeConversationIds'
const chatKeys = [CONVS, MESSAGES, ACTIVE]
const memoryPreferences = ['ai-home.memoryAuto.', 'ai-home.memoryModels.', 'ai-home.midTermMemory.', 'ai-home.destroyedIntercept.v1.']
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
  // Older saved previews can have a stable attachment URL but no assetId.
  const visit = messages => {
    for (const message of messages ?? []) for (const attachment of message?.attachments ?? []) {
      const match = typeof attachment?.preview === 'string' && attachment.preview.match(/^\/api\/attachments\/([0-9a-f-]{36})$/i)
      if (match) assets.add(match[1])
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
      for (const row of rows(read(value,null),'群聊备份')) {
        for (const field of ['imageId','stickerId'])
          if (typeof row?.[field]==='string'&&/^[0-9a-f-]{36}$/i.test(row[field])) assets.add(row[field])
      }
    }
    circle[key]=value
  }
  return {conversations,messages,active,assets,circle}
}
function chatValues({conversations,messages,active,circle}, id, exportedAt) {
  const at = Number.isFinite(Date.parse(exportedAt)) ? new Date(exportedAt).toISOString() : '1970-01-01T00:00:00.000Z'
  const lists = restoreConversationLists({conversations,messages}, {}, at)
  const chosen = pickActiveConversationIds(lists,active)
  const current = pickActiveMessagesFromSnapshot(lists,chosen)
  return {[CONVS]:JSON.stringify({[id]:lists[id] ?? []}),[MESSAGES]:JSON.stringify({[id]:current[id] ?? []}),[ACTIVE]:JSON.stringify({[id]:chosen[id] ?? ''}),...(circle||{})}
}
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
    data.local = chatValues(chat,id,payload.exportedAt)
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
    for (const key of ['ai-home.memory', 'ai-home.memoryEntries']) {
      const mirror = scopedMirrorMap(source, key, id)
      if (mirror) { data.local[key] = mirror; found = true }
    }
    const memorySnapshot = scopedSnapshot(source, id, ['memory', 'memoryEntries'])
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
  return {app:payload.app,kind,version:payload.version,exportedAt:payload.exportedAt,assistant:{id,name:name ?? payload.assistant?.name ?? id},data}
}

export function mergeAssistantChatRestore(storage, incoming, id) {
  checkOwner(id)
  const merged = Object.fromEntries(chatKeys.map(key=>{
    const projected = readChat(incoming,key)
    if (!Object.hasOwn(projected,id) || Object.keys(projected).length !== 1) throw new Error('聊天恢复范围无效')
    const current = map(read(readChatStorage(key,storage),{}),'当前聊天')
    return [key,JSON.stringify({...current,[id]:projected[id]})]
  }))
  // 群聊键与快照分片不是 per-assistant map，原样带回（快照由恢复侧
  // 字段级合并，群聊键本身即该群的完整记录）。
  for (const [key, value] of Object.entries(incoming))
    if (!chatKeys.includes(key) && typeof value === 'string') merged[key] = value
  return merged
}
