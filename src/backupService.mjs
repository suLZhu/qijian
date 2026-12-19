import {CHAT_KEYS, currentLargeChats, largeChatEnabled, readChatStorage, warmupLargeChats} from './largeChatStore.mjs'
import {overlayIdbBackupLocal} from './idbStateStore.mjs'
import { exportEmotionMemorySnapshot } from './emotionStore.mjs'
import { LEGACY_MEMORY_KEY } from './memoryDatabase.mjs'
import {apiFetch, isLocalMode} from './apiBase.mjs'
import {backupKind, collectBackupLocal, makeBackupEnvelope, backupFileName} from './backups.mjs'
import {isAssistantBackupKind, scopeAssistantBackup, scopedChatAssetIds} from './backupAssistant.mjs'
import {collectBackupIndexed} from './backupIndexed.mjs'
import {backupFilesAvailable, saveBackupFile, readBackupFile, listBackupFiles, deleteBackupFile} from './nativeSystem.mjs'
import {attachBackupManifest, verifyBackupManifest} from './backupManifest.mjs'
import {parseBackup} from './backups.mjs'

const MAX_SERVER_ATTACHMENT_BYTES = 36 * 1024 * 1024
async function collectServerAttachments(fetchApi, ids) {
  if (ids?.size === 0) return []
  const response = await fetchApi('/api/backups/attachments', {credentials:'include'})
  if (!response.ok) throw new Error('服务器不支持附件备份，请更新服务器后重试')
  const list = await response.json()
  if (list?.version !== 1 || !Array.isArray(list.attachments)) throw new Error('服务器附件列表无效')
  let total = 0
  const records = []
  for (const item of list.attachments) {
    if (ids && !ids.has(item?.id)) continue
    if (!item || !/^[0-9a-f-]{36}$/i.test(item.id) || !Number.isSafeInteger(item.size) || item.size <= 0 || !/^[0-9a-f]{64}$/.test(item.sha256 || '')) throw new Error('服务器附件信息无效')
    total += item.size
    if (total > MAX_SERVER_ATTACHMENT_BYTES) throw new Error('服务器附件超过单次备份上限，请先备份服务器数据库')
    const file = await fetchApi('/api/attachments/' + encodeURIComponent(item.id), {credentials:'include'})
    if (!file.ok) throw new Error('服务器附件读取失败，备份未保存')
    const bytes = new Uint8Array(await file.arrayBuffer())
    if (bytes.length !== item.size) throw new Error('服务器附件长度不一致，备份未保存')
    if (!globalThis.crypto?.subtle) throw new Error('当前环境无法校验服务器附件，请使用安全连接')
    const hash = [...new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))].map(x=>x.toString(16).padStart(2,'0')).join('')
    if (hash !== item.sha256) throw new Error('服务器附件校验失败，备份未保存')
    let binary = ''
    for (let i = 0; i < bytes.length; i += 8192) binary += String.fromCharCode(...bytes.subarray(i, i + 8192))
    records.push({...item, data:btoa(binary)})
  }
  return records
}

// 手动备份的数据收集（自动备份走 backupPlan 按时间计划，更新不触发备份），读取失败即终止，不生成缺项的成功备份。
export async function buildBackupPayload(kindId, people, options = {}) {
  const kind = backupKind(kindId)
  if (!kind) throw new Error('未知备份类型')
  const storage = options.storage || localStorage
  const fetchApi = options.fetchApi || apiFetch
  const localMode = options.localMode ?? isLocalMode()
  const selected = options.assistant
  if (selected && (!isAssistantBackupKind(kindId) || !(people || []).includes(selected.id))) throw new Error('请先选择有效的助手')
  async function readLocal(){
    const local=collectBackupLocal(storage,kindId)
    // 冷热分离后大字段在 IndexedDB：导出时叠回完整快照与大镜像键，
    // 备份文件格式与迁移前 100% 同构。读取失败即终止，不出缺项备份。
    if(localMode&&(kindId==='full'||kindId==='world'||kindId==='chat')) await overlayIdbBackupLocal(local,storage)
    if(largeChatEnabled(storage)&&(kindId==='chat'||kindId==='full')){
      await warmupLargeChats()
      // The conversation list is complete. Do not duplicate the active thread in the backup.
      for(const key of CHAT_KEYS) local[key]=key==='ai-home.messages'?'{}':readChatStorage(key,storage)
    }
    return local
  }
  const chatLocal = selected && kindId === 'chat' ? await readLocal() : undefined
  const ids = chatLocal ? scopedChatAssetIds(chatLocal,selected.id) : undefined
  const server = {}
  if (!localMode && kind.serverKeys) {
    const response = await fetchApi('/api/keys', {credentials:'include'})
    if (!response.ok) throw new Error('服务器 API Key 读取失败，备份未保存')
    const data = await response.json()
    if (!data?.keys || typeof data.keys !== 'object' || Array.isArray(data.keys)) throw new Error('服务器 API Key 数据无效，备份未保存')
    server.keys = data.keys
  }
  if (!localMode && kindId === 'full') {
    const response = await fetchApi('/api/backups/records', {credentials:'include'})
    if (!response.ok) throw new Error('服务器不支持任务备份，请更新服务器后重试')
    const records = await response.json()
    if (records?.version !== 1 || !records.tables || ['scheduled_tasks'].some(key => !Array.isArray(records.tables[key]))) throw new Error('服务器记录备份数据无效')
    server.records = records
  }
  if (!localMode && kind.serverMcp) {
    const response = await fetchApi('/api/backups/mcp', {credentials:'include'})
    if (!response.ok) throw new Error('服务器不支持 MCP 完整备份，请更新服务器后重试')
    const mcp = await response.json()
    if (mcp?.version !== 1 || !Array.isArray(mcp.services) || !Array.isArray(mcp.bindings)) throw new Error('服务器 MCP 备份数据无效')
    server.mcp = mcp
  }
  if (!localMode && kind.serverMemory) {
    const memory = {}
    await Promise.all((selected ? [selected.id] : people || []).map(async person => {
      const records = []
      for (let offset = 0; ; offset += 500) {
        if (offset > 1000000) throw new Error('记忆数量超出备份上限')
        const response = await fetchApi('/api/memory/records?person=' + encodeURIComponent(person) + '&includeEmbedding=1&limit=500&offset=' + offset, {credentials:'include'})
        if (!response.ok) throw new Error('助手记忆读取失败，备份未保存')
        const data = await response.json()
        if (!Array.isArray(data?.records)) throw new Error('助手记忆数据无效，备份未保存')
        if (data.records.some(record => record?.hasEmbedding && (!Array.isArray(record.embedding) || !record.embedding.length || record.embedding.length > 4096 || !record.embedding.every(Number.isFinite)))) throw new Error('服务器未提供有效的记忆向量，请更新服务器后备份')
        records.push(...data.records)
        if (data.records.length < 500) break
      }
      memory[person] = records
    }))
    server.memory = memory
  }
  if (!localMode && (kindId === 'full' || kindId === 'chat')) server.attachments = await collectServerAttachments(fetchApi,ids)
  if (new TextEncoder().encode(JSON.stringify(server)).length > 60 * 1024 * 1024) throw new Error('服务器数据超过单次恢复上限，请先备份服务器数据库')
  const local = chatLocal ?? await readLocal()
  let emotionStates, dreaming, memoryTombstones
  if (kind.serverMemory) {
    delete local[LEGACY_MEMORY_KEY]
    if (localMode) {
      const snapshot = await (options.collectMemorySnapshot || exportEmotionMemorySnapshot)()
      local[LEGACY_MEMORY_KEY] = JSON.stringify(snapshot.memories)
      emotionStates = snapshot.emotions
      dreaming = snapshot.dreams
      memoryTombstones = snapshot.tombstones || []
    }
  }
  const payload = makeBackupEnvelope(kindId, local, server)
  payload.data.storageMode = localMode ? 'local' : 'server'
  if (kindId === 'full' || kindId === 'chat') payload.data.indexed = await (options.collectIndexed || collectBackupIndexed)(kindId,undefined,ids)
  if (dreaming !== undefined) payload.data.dreaming = dreaming
  if (memoryTombstones !== undefined) payload.data.memoryTombstones = memoryTombstones
  if (emotionStates !== undefined) payload.data.emotionStates = emotionStates
  const scoped = selected ? scopeAssistantBackup(payload,kindId,selected.id,{exporting:true,name:selected.name}) : payload
  // 完整性清单最后附（按助手裁剪之后），恢复前逐段校验。
  return attachBackupManifest(scoped)
}

// 写一份整体备份并读回校验（内容一致 + 完整性清单），失败抛错不留假成功。
// 文件名带随机唯一后缀，永不覆盖已有恢复点；写入/校验失败时清掉本次
// 残文件（不能冒充保险备份），已有备份一份不动。
async function saveVerifiedFullBackup(people, label, action, options = {}) {
  if (!(options.available || backupFilesAvailable)()) throw new Error('本机备份服务不可用，已取消' + action)
  const payload = await (options.build || buildBackupPayload)('full', people)
  if (options.requiredState?.conversations && payload.data?.local?.['ai-home.conversations'] !== JSON.stringify(options.requiredState.conversations)) throw new Error('最新聊天尚未保存到本机，已取消' + action + '，请稍后重试')
  if (options.verify && !options.verify()) throw new Error('备份期间数据发生变化，已取消' + action + '，请重试')
  const content = JSON.stringify(payload)
  const unique = globalThis.crypto?.randomUUID?.() || (Date.now().toString(36) + Math.random().toString(36).slice(2))
  const name = backupFileName('full').replace(/\.json$/, '-' + label + '-' + unique + '.json')
  const removePartial = target => { try { (options.remove || deleteBackupFile)(target) } catch { /* 残文件清理失败不掩盖原错误 */ } }
  const saved = (options.save || saveBackupFile)(name, content)
  if (!saved?.ok) {
    removePartial(name)
    throw new Error((saved?.error ? saved.error + '，' : label + '备份写入失败，') + '已取消' + action + '，已有备份未动')
  }
  const actualName = saved.name || name
  try {
    const read = (options.read || readBackupFile)(actualName)
    if (!read?.ok || read.content !== content) throw new Error(label + '备份校验失败' + (read?.error ? '：' + read.error : '') + '，已取消' + action + '，已有备份未动')
    // 完整性清单再验一遍（真实备份必带清单；无清单的旧形状只做内容一致校验）。
    let parsed = null
    try { parsed = parseBackup(read.content) } catch { parsed = null }
    if (parsed?.manifest) await verifyBackupManifest(parsed)
    if (options.verify && !options.verify()) throw new Error('备份期间数据发生变化，已取消' + action + '，请重试')
  } catch (error) {
    removePartial(actualName)
    throw error
  }
  return actualName
}

// 恢复前保险：覆盖恢复前先把当前整体数据存一份并校验，存不好就不恢复。
export async function savePreRestoreBackup(people, options = {}) {
  return saveVerifiedFullBackup(people, '恢复前保险', '恢复', options)
}

// 225 便宜指纹：不收集全库，只看 localStorage 各键长度+头中尾抽样哈希、
// 聊天会话/消息计数与每会话末条 id/时间、记忆库条数。任一变化指纹就变；
// 同长度同抽样的极端编辑可能漏判一天，每周全量仍兜底（不走指纹跳过）。
const fnv = text => { let h = 5381; for (let i = 0; i < text.length; i++) h = ((h << 5) + h + text.charCodeAt(i)) >>> 0; return h.toString(36) }
export async function cheapBackupFingerprint(storage = localStorage) {
  const parts = []
  try {
    const keys = []
    for (let i = 0; i < storage.length; i++) { const k = storage.key(i); if (k) keys.push(k) }
    keys.sort()
    for (const key of keys) {
      if (key.startsWith('qijian.backupPlan') || key === 'ai-home.requestDiag.v1') continue
      const value = storage.getItem(key) || ''
      const sample = value.length <= 12288 ? value
        : value.slice(0, 4096) + value.slice((value.length >> 1) - 2048, (value.length >> 1) + 2048) + value.slice(-4096)
      parts.push(key + ':' + value.length + ':' + fnv(sample))
    }
  } catch { return '' }
  try {
    const chats = currentLargeChats()?.conversations
    if (chats) for (const [person, list] of Object.entries(chats)) {
      let messages = 0
      const tails = (list || []).map(c => { messages += c.messages?.length || 0; const last = c.messages?.at(-1); return c.id + '/' + (c.messages?.length || 0) + '/' + (last?.id || '') + '/' + (last?.at || '') })
      parts.push('chat:' + person + ':' + messages + ':' + fnv(tails.join('|')))
    }
  } catch { /* 聊天缓存未热时 LS 键长度已覆盖 */ }
  try {
    const { warmupLocalMemory } = await import('./memoryDatabase.mjs')
    const db = await warmupLocalMemory()
    const counts = await new Promise(resolve => {
      const names = ['items', 'memoryControls', 'dreamNotes', 'emotionStates'].filter(n => db.objectStoreNames.contains(n))
      if (!names.length) return resolve([])
      const tx = db.transaction(names, 'readonly')
      const reqs = names.map(n => tx.objectStore(n).count())
      tx.oncomplete = () => resolve(reqs.map(r => r.result || 0))
      tx.onabort = () => resolve([])
    })
    parts.push('memory:' + counts.join(','))
  } catch { /* 记忆库不可用时不假装指纹完整 */ return '' }
  return fnv(parts.join('\n')) + ':' + parts.length
}
