import {CHAT_KEYS, GROUP_CHAT_KEY_PREFIX, GROUP_REPLY_KEY_PREFIX, currentGroupChat, currentLargeChats, largeChatEnabled, largeChatGroupWarmupError, readChatStorage, warmupLargeChats} from './largeChatStore.mjs'
import {overlayIdbBackupLocal, heavyLocalEntries, warmupIdbState} from './idbStateStore.mjs'
import {exportAlbumSnapshot} from './albumStore.mjs'
import { exportEmotionMemorySnapshot } from './emotionStore.mjs'
import { LEGACY_MEMORY_KEY } from './memoryDatabase.mjs'
import {apiFetch, isLocalMode} from './apiBase.mjs'
import {backupKind, collectBackupLocal, cropBackupLocalToKind, makeBackupEnvelope, backupFileName, isWholeBackupKey} from './backups.mjs'
import {isAssistantBackupKind, scopeAssistantBackup, scopedChatAssetIds} from './backupAssistant.mjs'
import {collectBackupIndexed} from './backupIndexed.mjs'
import {backupFilesAvailable, saveBackupFile, readBackupFile, listBackupFiles, deleteBackupFile} from './nativeSystem.mjs'
import {attachBackupManifest, verifyBackupManifest} from './backupManifest.mjs'
import {parseBackup} from './backups.mjs'
import {isRestoreWriteGateActive, isRestoreCommittedAwaitingReload, restoreCommittedError, leftoverRestoreJournal, restoreJournalError, restoreWriteGateError} from './restoreWriteGate.mjs'
import {createChunkedHasher, createValueHashCache, hashTextSync, noteFingerprintScan} from './fingerprintHash.mjs'

// 指纹成本（scan77 P1-12）：全量哈希口径不变，重复扫描靠精确值
// 缓存（逐字相等才复用）+ 分片 yield + 在飞去重控成本。缓存按
// storage 分桶，假 storage 与真 localStorage 不串。
const fingerprintCaches = new WeakMap()
function fingerprintCacheFor(storage) {
  if (!storage || (typeof storage !== 'object' && typeof storage !== 'function'))
    return createValueHashCache()
  let cache = fingerprintCaches.get(storage)
  if (!cache) { cache = createValueHashCache(); fingerprintCaches.set(storage, cache) }
  return cache
}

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
async function collectBackupPayloadOnce(kindId, people, options = {}) {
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
    // 记忆分项同样叠镜像（接缝 P1-4）：旧记忆镜像 spill 到 IDB 后
    // 只读 localStorage 会静默缺项；快照里的 core/身份分片也靠
    // overlay 叠回完整快照再裁。按助手记忆备份走同一收集路。
    if(localMode&&(kindId==='full'||kindId==='world'||kindId==='chat'||kindId==='memory')) await overlayIdbBackupLocal(local,storage,{allowLeftoverJournal:!!options.allowLeftoverJournal})
    // overlay 叠的是全部重镜像+完整快照：分项（世界书/聊天/记忆）裁回本类，
    // 文件不夹带其他类明文（完整备份不裁）。
    if(kindId==='world'||kindId==='chat'||kindId==='memory'){
      const cropped=cropBackupLocalToKind(local,kindId)
      for(const key of Object.keys(local)) if(!Object.hasOwn(cropped,key)) delete local[key]
      Object.assign(local,cropped)
    }
    if((kindId==='chat'||kindId==='full')&&storage===globalThis.localStorage){
      // 专库不可用且未迁移时走 legacy 键导出，不因预热失败丢备份；
      // 已迁移（indexed）时预热失败必须拒绝出缺项备份。
      await warmupLargeChats().catch(error=>{if(largeChatEnabled(storage))throw error})
      // 群聊记录损坏被隔离时专库无群聊可投影：拒绝出缺群聊的备份。
      if(largeChatGroupWarmupError())throw largeChatGroupWarmupError()
      if(largeChatEnabled(storage)){
        // The conversation list is complete. Do not duplicate the active thread in the backup.
        for(const key of CHAT_KEYS) local[key]=key==='ai-home.messages'?'{}':readChatStorage(key,storage)
      }
      // 群聊在专库：投影回同构 legacy 键导出，旧备份恢复路径不变；
      // 专库无群聊记录时保留 overlay 的 legacy 群聊键（迁移前兼容）。
      const group=currentGroupChat()
      if(group){
        for(const key of Object.keys(local))
          if(key.startsWith(GROUP_CHAT_KEY_PREFIX)||key.startsWith(GROUP_REPLY_KEY_PREFIX))delete local[key]
        const legacyGroupKey=group.legacyGroupKey||JSON.stringify([...(group.memberIds||[])].sort())
        local[GROUP_CHAT_KEY_PREFIX+legacyGroupKey]=JSON.stringify(group.messages)
        if(group.replyPrefs)local[GROUP_REPLY_KEY_PREFIX+legacyGroupKey]=JSON.stringify(group.replyPrefs)
      }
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
    server.mcp = {...mcp,services:mcp.services.map(svc=>({...svc,credentials:{token:'',headers:{}}}))}
  }
  if (!localMode && (kindId === 'full' || kindId === 'chat')) server.attachments = await collectServerAttachments(fetchApi,ids)
  if (new TextEncoder().encode(JSON.stringify(server)).length > 60 * 1024 * 1024) throw new Error('服务器数据超过单次恢复上限，请先备份服务器数据库')
  const local = chatLocal ?? await readLocal()
  let emotionStates, dreaming, memoryTombstones
  if (kind.serverMemory) {
    delete local[LEGACY_MEMORY_KEY]
    if (localMode) {
      const snapshot = await (options.collectMemorySnapshot || exportEmotionMemorySnapshot)()
      emotionStates = snapshot.emotions
      dreaming = snapshot.dreams
      memoryTombstones = snapshot.tombstones || []
    }
  }
  const payload = makeBackupEnvelope(kindId, local, server)
  payload.data.storageMode = localMode ? 'local' : 'server'
  if (kindId === 'full' || kindId === 'chat') payload.data.indexed = await (options.collectIndexed || collectBackupIndexed)(kindId,undefined,ids)
  // 相册随普通完整/记忆备份走（行+原件）；收集失败直接抛错拒绝出包，
  // 不生成缺相册却自称完整的备份。旧备份没有 albums 段，恢复时不动相册。
  if (kindId === 'full' || kindId === 'memory')
    payload.data.albums = await (options.collectAlbum || exportAlbumSnapshot)()
  if (dreaming !== undefined) payload.data.dreaming = dreaming
  if (memoryTombstones !== undefined) payload.data.memoryTombstones = memoryTombstones
  if (emotionStates !== undefined) payload.data.emotionStates = emotionStates
  const scoped = selected ? scopeAssistantBackup(payload,kindId,selected.id,{exporting:true,name:selected.name}) : payload
  // 完整性清单最后附（按助手裁剪之后），恢复前逐段校验。
  return attachBackupManifest(scoped)
}

// 备份收集原子（P1）：收集跨 local/镜像/聊天/记忆/附件/相册多
// 存储顺序读取，期间并发写入会让备份拼代（聊天是新代、记忆是旧
// 代）。收集前后各取一次数据指纹（cheapBackupFingerprint 覆盖
// local+镜像+聊天+记忆表；取不到时退回 local+镜像戳），变化则
// 整份重收集一次，仍在变明示拒绝出包，旧备份不动。恢复进行中/
// 上次恢复未完成时直接拒绝收集。
// P2-5：回退戳改异步分片。此前同步回退路径聊天部分同步
// stringify+addSync 全量扫、冷大值 hashSync 同步扫，完整指纹
// 取不到时反而在前台制造最长长任务。现在与完整指纹同口径：
// 精确值缓存 + 分片 yield + 聊天逐行 await 让行；哈希算法与
// 拼接格式不变，戳值与同步版逐字一致。正确性口径不变：仍是
// 全量内容哈希，不抽样。
export async function localCollectStamp(storage) {
  try {
    const cache = fingerprintCacheFor(storage)
    const parts = []
    const keys = []
    for (let i = 0; i < storage.length; i++) { const k = storage.key(i); if (k) keys.push(k) }
    keys.sort()
    for (const key of keys) {
      if (!isWholeBackupKey(key)) continue
      const value = storage.getItem(key) || ''
      parts.push(key + ':' + value.length + ':' + (await cache.hash('local:' + key, value)).toString(36))
    }
    for (const [key, value] of heavyLocalEntries().sort((a, b) => a[0].localeCompare(b[0])))
      parts.push('heavy:' + key + ':' + value.length + ':' + (await cache.hash('heavy:' + key, value)).toString(36))
    const group = currentGroupChat()
    if (group) parts.push('group:'+group.id+':'+(await cache.hash('group:'+group.id, JSON.stringify(group.messages))).toString(36))
    const chats = currentLargeChats()?.conversations
    if (chats) for(const [person,list] of Object.entries(chats)){
      const hasher = createChunkedHasher()
      for(const c of list||[]){const {messages,...meta}=c;await hasher.add(JSON.stringify(meta)+';');for(const row of messages||[])await hasher.add(JSON.stringify(row)+';')}
      parts.push('chat:'+person+':'+hasher.value().toString(36))
    }
    return fnv(parts.join('\n')) + ':' + parts.length
  } catch { return '' }
}
async function collectStamp(storage) {
  const cheap = await cheapBackupFingerprint(storage).catch(() => '')
  return cheap || await localCollectStamp(storage)
}
export async function buildBackupPayload(kindId, people, options = {}) {
  const storage = options.storage || localStorage
  const localMode = options.localMode ?? isLocalMode()
  function assertReadableGeneration() {
    if (isRestoreWriteGateActive()) throw restoreWriteGateError('备份收集')
    if (isRestoreCommittedAwaitingReload()) throw restoreCommittedError('备份收集')
    if (!options.allowLeftoverJournal && leftoverRestoreJournal(storage)) throw restoreJournalError('备份收集')
  }
  assertReadableGeneration()
  if (!localMode) {
    const result = await collectBackupPayloadOnce(kindId, people, options)
    assertReadableGeneration()
    return result
  }
  // allowLeftoverJournal 只给恢复前保险备份：存当前混合状态原样，
  // 文件名另标「恢复未完成保险」，不冒充干净恢复点。普通备份/
  // 自动备份仍拒绝，不把拼代状态当正常备份轮换掉好恢复点。
  // 先预热完成迁移/装载，迁移写不算收集期间的变化。
  if (storage === globalThis.localStorage) {
    await warmupIdbState(storage).catch(() => {})
    if (largeChatEnabled(storage)) await warmupLargeChats()
  }
  for (let attempt = 0; attempt < 2; attempt++) {
    const before = await collectStamp(storage)
    const payload = await collectBackupPayloadOnce(kindId, people, options)
    assertReadableGeneration()
    const after = await collectStamp(storage)
    assertReadableGeneration()
    if (!before || !after || before === after) return payload
    if (attempt === 1) throw new Error('备份收集期间本机数据持续变化，已拒绝生成可能拼代的备份；请稍后重试，旧备份未动')
  }
}

// 写一份整体备份并读回校验（内容一致 + 完整性清单），失败抛错不留假成功。
// 文件名带随机唯一后缀，永不覆盖已有恢复点；写入/校验失败时清掉本次
// 残文件（不能冒充保险备份），已有备份一份不动。
async function saveVerifiedFullBackup(people, label, action, options = {}) {
  if (!(options.available || backupFilesAvailable)()) throw new Error('本机备份服务不可用，已取消' + action)
  let payload = await (options.build || buildBackupPayload)('full', people, options.buildOptions)
  if (options.requiredState?.conversations && payload.data?.local?.['ai-home.conversations'] !== JSON.stringify(options.requiredState.conversations)) throw new Error('最新聊天尚未保存到本机，已取消' + action + '，请稍后重试')
  if (options.verify && !options.verify()) throw new Error('备份期间数据发生变化，已取消' + action + '，请重试')
  // 紧凑序列化（恢复前保险/手动整体不 pretty）：pretty 在 212MB 级
  // 白白多出三成体积与峰值。旧 pretty 文件照常可恢复，格式同构。
  const content = JSON.stringify(payload)
  payload = null // 串已成，payload 对象引用放掉再过分块桥
  const unique = globalThis.crypto?.randomUUID?.() || (Date.now().toString(36) + Math.random().toString(36).slice(2))
  const name = backupFileName('full').replace(/\.json$/, '-' + label + '-' + unique + '.json')
  const removePartial = target => { try { (options.remove || deleteBackupFile)(target) } catch { /* 残文件清理失败不掩盖原错误 */ } }
  const saved = (options.save || saveBackupFile)(name, content)
  if (!saved?.ok) {
    if (!saved?.collision&&saved?.errorCode!=='collision'&&!saved?.cleanupHandled) removePartial(name)
    const failure = new Error((saved?.error ? saved.error + '，' : label + '备份写入失败，') + '已取消' + action + '，已有备份未动')
    if (saved?.errorCode) failure.errorCode = saved.errorCode
    throw failure
  }
  const actualName = saved.name || name
  try {
    const read = (options.read || readBackupFile)(actualName)
    if (!read?.ok || read.content !== content) {
      const failure = new Error(label + '备份校验失败' + (read?.error ? '：' + read.error : '') + '，已取消' + action + '，已有备份未动')
      if (read?.errorCode) failure.errorCode = read.errorCode
      throw failure
    }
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
  const storage = options.storage || globalThis.localStorage
  const leftover = leftoverRestoreJournal(storage)
  return saveVerifiedFullBackup(people, leftover ? '恢复未完成保险' : '恢复前保险', '恢复',
    { ...options, buildOptions: { ...options.buildOptions, storage, allowLeftoverJournal: true } })
}

// 每日指纹：实际备份键完整内容哈希、spill 镜像键、聊天消息指纹、
// 记忆库各表内容哈希。旧版只看记忆 4 表条数：改记忆正文/确认画像/
// 梦记/相册这类纯记忆库编辑条数不变，指纹盲区最长约 7 天（到周全量）。
// 现在各表逐行哈希备份字段（正文/状态/时间/向量，不含 blob 本体，
// 相册原件由行 digest 代表），任一内容变化指纹就变。取不到完整指纹
// 返回 ''，调用方走全量判变化，绝不误跳过。
const fnv = text => hashTextSync(text).toString(36)
export const MEMORY_FINGERPRINT_TABLES = ['items', 'memoryControls', 'dreamNotes', 'emotionStates',
  'userProfiles', 'assistantProfiles', 'procedures', 'dreamJobs', 'memoryRelations', 'albums']
export function memoryRowFingerprintText(table, row) {
  if (!row || typeof row !== 'object') return ''
  const { blob, ...rest } = row
  return table + ':' + JSON.stringify(rest)
}
export async function memoryTablesFingerprint(db) {
  const names = MEMORY_FINGERPRINT_TABLES.filter(n => db.objectStoreNames.contains(n))
  if (!names.length) throw new Error('记忆库表缺失')
  // 各表共用同一个 readonly 事务，避免两表之间插入一次写入而
  // 得到从未真实存在过的混合代指纹；逐行游标仍不 getAll 整表。
  // 游标每行一个 IDB 任务、天然分片；getAll 回退路径整表到手后
  // 改分片 yield 哈希，不在事务完成回调里同步扫完整表。
  const parts = await new Promise((resolve, reject) => {
    const tx = db.transaction(names, 'readonly')
    const collected = new Map()
    for (const name of names) {
      const store = tx.objectStore(name)
      const part = { count: 0, h: 5381 }
      collected.set(name, part)
      const hash = row => {
        part.count++
        part.h = hashTextSync(memoryRowFingerprintText(name, row) + '\n', part.h)
      }
      if (typeof store.openCursor !== 'function') {
        const all = store.getAll()
        part.readAll = all
        all.onerror = () => reject(all.error || new Error('记忆库指纹读取失败'))
      } else {
        const req = store.openCursor()
        req.onsuccess = () => {
          const cursor = req.result
          if (!cursor) return
          hash(cursor.value)
          cursor.continue()
        }
        req.onerror = () => reject(req.error || new Error('记忆库指纹读取失败'))
      }
    }
    tx.oncomplete = () => resolve(collected)
    tx.onabort = () => reject(tx.error || new Error('记忆库指纹读取失败'))
  })
  const out = []
  for (const name of names) {
    const part = parts.get(name)
    if (part.readAll) {
      const hasher = createChunkedHasher(part.h)
      for (const row of part.readAll.result || []) {
        part.count++
        await hasher.add(memoryRowFingerprintText(name, row) + '\n')
      }
      part.h = hasher.value()
    }
    out.push(name + '=' + part.count + ':' + part.h.toString(36))
  }
  return out.join(',')
}
// 在飞去重：计划指纹与收集前戳若重叠，只扫一遍。收集前后戳是
// 先后 await 的，不会共用同一次扫描把收集期间的变化吞掉。
const fingerprintInflight = new WeakMap()
export function cheapBackupFingerprint(storage = localStorage) {
  if (storage && (typeof storage === 'object' || typeof storage === 'function')) {
    const inflight = fingerprintInflight.get(storage)
    if (inflight) return inflight
    const run = cheapBackupFingerprintOnce(storage)
      .finally(() => { if (fingerprintInflight.get(storage) === run) fingerprintInflight.delete(storage) })
    fingerprintInflight.set(storage, run)
    return run
  }
  return cheapBackupFingerprintOnce(storage)
}
async function cheapBackupFingerprintOnce(storage) {
  noteFingerprintScan()
  const cache = fingerprintCacheFor(storage)
  const parts = []
  try {
    const keys = []
    for (let i = 0; i < storage.length; i++) { const k = storage.key(i); if (k) keys.push(k) }
    keys.sort()
    for (const key of keys) {
      if (!isWholeBackupKey(key)) continue
      const value = storage.getItem(key) || ''
      parts.push(key + ':' + value.length + ':' + (await cache.hash('local:' + key, value)).toString(36))
    }
  } catch { return '' }
  try {
    // spill 镜像键不在 localStorage 里：预热后把缓存键也纳入，
    // 群聊/世界书/记忆镜像变化不再是指纹盲区。预热不安全则无指纹。
    if (storage === globalThis.localStorage) {
      const status = await warmupIdbState(storage)
      if (status && status.backupSafe === false) return ''
      for (const [key, value] of heavyLocalEntries().sort((a, b) => a[0].localeCompare(b[0])))
        parts.push('heavy:' + key + ':' + value.length + ':' + (await cache.hash('heavy:' + key, value)).toString(36))
    }
  } catch { return '' }
  try {
    const chats = currentLargeChats()?.conversations
    if (chats) for (const [person, list] of Object.entries(chats)) {
      let messages = 0
      const hasher = createChunkedHasher()
      for (const c of list || []) {
        const {messages:rows,...meta}=c
        await hasher.add(JSON.stringify(meta)+';')
        for (const m of rows || []) {
          messages++
          await hasher.add(JSON.stringify(m)+';')
        }
      }
      parts.push('chat:' + person + ':' + messages + ':' + hasher.value().toString(36))
    }
  } catch { /* 聊天缓存未热时 LS/镜像键已覆盖 */ }
  try {
    // 附件库纳入指纹（残留 P1）：只新增/替换附件字节、聊天文本不变
    // 时旧指纹不变，每日备份误跳过、附件最长一周后才进周全量。
    // 全量哈希（分片+精确值缓存控成本），取不到附件库返回 '' 不误跳过。
    if (storage === globalThis.localStorage) {
      const { localAttachmentsFingerprint } = await import('./localBackend.mjs')
      parts.push('attachments:' + await localAttachmentsFingerprint())
    }
  } catch { return '' }
  try {
    const { warmupLocalMemory } = await import('./memoryDatabase.mjs')
    const db = await warmupLocalMemory()
    parts.push('memory:' + await memoryTablesFingerprint(db))
  } catch { /* 记忆库不可用时不假装指纹完整 */ return '' }
  return fnv(parts.join('\n')) + ':' + parts.length
}
