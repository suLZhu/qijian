import {GROUP_CHAT_KEY_PREFIX, GROUP_REPLY_KEY_PREFIX, readCompleteGroupChat, readCompleteLargeChats, largeChatEnabled, largeChatGroupWarmupError, warmupLargeChats} from './largeChatStore.mjs'
import {overlayIdbBackupLocal, heavyLocalEntries, warmupIdbState} from './idbStateStore.mjs'
import {exportAlbumIndex, exportAlbumSnapshot, readAlbumAssetBytes} from './albumStore.mjs'
import { exportEmotionMemorySnapshot } from './emotionStore.mjs'
import { LEGACY_MEMORY_KEY } from './memoryDatabase.mjs'
import {isLocalMode} from './apiBase.mjs'
import {backupKind, collectBackupLocal, collectLegacyWholeLocal, cropBackupLocalToKind, makeBackupEnvelope, backupFileName, ROSTER_SOURCE_KEYS} from './backups.mjs'
import {isAssistantBackupKind, scopeAssistantBackup, scopedChatAssetIds} from './backupAssistant.mjs'
import {collectBackupIndexed} from './backupIndexed.mjs'
import {assetIdsOfStoredValues} from './attachmentRefs.mjs'
import {backupFilesAvailable, saveBackupFile, readBackupFile, listBackupFilesStrict, deleteBackupFile, nativePoolOps} from './nativeSystem.mjs'
import {attachBackupManifest, verifyBackupManifest} from './backupManifest.mjs'
import {parseBackup} from './backups.mjs'
import {isRestoreWriteGateActive, isRestoreCommittedAwaitingReload, restoreCommittedError, leftoverRestoreJournal, restoreJournalError, restoreWriteGateError} from './restoreWriteGate.mjs'
import {createChunkedHasher, createValueHashCache, hashTextSync, noteFingerprintScan} from './fingerprintHash.mjs'
import { buildRoster, collectSecretValues, collectSecretValuesFromLocal, countImportedThemePacks, extractEmbeddedMedia, redactSecretValues, slimCategoryOfKey, SLIM_SNAPSHOT_FIELDS } from './backupSlim.mjs'
import { appLockStatus } from './appLock.mjs'
import { beginBackupOperation, syncSlimPayloadMedia } from './backupPool.mjs'
import { buildBundle, saveVerifiedBackupFile, splitFullPayload } from './backupPlan.mjs'
import {yieldToMain} from './perfYield.mjs'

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

// 瘦身收集（2026-12-27）：只收集聊天文字+记忆白名单键、名册最小
// 身份、相册索引、附件引用；内嵌图片/语音抽成池引用。模型/世界书/
// MCP/主题/设置不收集，密钥值出现在哪都剥除。服务器模式新收集已
// 删（拍板I，就本地已定），旧服务器包跨模式恢复保留。
// Export the same portable JSON keys without one giant main-thread stringify.
// A captured committed conversation/group reference is immutable while later
// saves replace it. Restoration still verifies the same backup manifest.
async function stringifyChatRows(rows){
  const pieces=[]
  for(let i=0;i<rows.length;i+=64){
    pieces.push(JSON.stringify(rows.slice(i,i+64)).slice(1,-1))
    if(i+64<rows.length)await yieldToMain()
  }
  return '['+pieces.join(',')+']'
}
async function stringifyChatConversations(conversations){
  const owners=[]
  for(const [owner,list] of Object.entries(conversations)){
    const convs=[]
    for(const conv of list){
      const {messages,...meta}=conv
      const json=JSON.stringify(meta)
      convs.push(messages===undefined?json:json.slice(0,-1)+',"messages":'+await stringifyChatRows(messages)+'}')
      await yieldToMain()
    }
    owners.push(JSON.stringify(owner)+':['+convs.join(',')+']')
  }
  return '{'+owners.join(',')+'}'
}
async function overlayChatBackupLocal(local,storage){
  if(storage!==globalThis.localStorage)return
  await warmupLargeChats().catch(error => { if (largeChatEnabled(storage)) throw error })
  if (largeChatGroupWarmupError()) throw largeChatGroupWarmupError()
  const [group,chats] = await Promise.all([readCompleteGroupChat(), readCompleteLargeChats()])
  if (largeChatEnabled(storage)) {
    if(!chats)throw Error('聊天库未加载，备份已中止')
    local['ai-home.conversations']=await stringifyChatConversations(chats.conversations)
    local['ai-home.activeConversationIds']=JSON.stringify(chats.activeConversationIds)
    local['ai-home.messages']='{}'
  }
  if (group) {
    for (const key of Object.keys(local))
      if (key.startsWith(GROUP_CHAT_KEY_PREFIX) || key.startsWith(GROUP_REPLY_KEY_PREFIX)) delete local[key]
    const legacyGroupKey = group.legacyGroupKey || JSON.stringify([...(group.memberIds || [])].sort())
    local[GROUP_CHAT_KEY_PREFIX + legacyGroupKey] = await stringifyChatRows(group.messages)
    if (group.replyPrefs) local[GROUP_REPLY_KEY_PREFIX + legacyGroupKey] = JSON.stringify(group.replyPrefs)
  }
}

async function collectBackupPayloadOnce(kindId, people, options = {}) {
  const kind = backupKind(kindId)
  if (!kind) throw new Error('未知备份类型')
  if (kind.exportDisabled)
    throw new Error('「' + kind.label + '」已停用新备份：按瘦身设计不备模型/世界书/MCP 与密钥，换手机时重填；旧备份文件仍可恢复')
  const storage = options.storage || localStorage
  const localMode = options.localMode ?? isLocalMode()
  if (!localMode)
    throw new Error('服务器模式已停用新备份收集（栖间就本地）；旧服务器备份仍可跨模式恢复，新备份请在本机模式存')
  const selected = options.assistant
  if (selected && (!isAssistantBackupKind(kindId) || !(people || []).includes(selected.id))) throw new Error('请先选择有效的助手')
  async function readLocal() {
    const local = collectBackupLocal(storage, kindId)
    if (kindId === 'full' || kindId === 'chat' || kindId === 'memory')
      await overlayIdbBackupLocal(local, storage, { allowLeftoverJournal: !!options.allowLeftoverJournal })
    if (kindId === 'chat' || kindId === 'memory') {
      const cropped = cropBackupLocalToKind(local, kindId)
      for (const key of Object.keys(local)) if (!Object.hasOwn(cropped, key)) delete local[key]
      Object.assign(local, cropped)
    }
    if(kindId==='chat'||kindId==='full')await overlayChatBackupLocal(local,storage)
    // 快照只抽本类字段补镜像缺失 + 名册来源，随后整键删（删9不重复进包）
    const roster = buildRoster(local)
    let snapshot = null
    try { snapshot = JSON.parse(local['ai-home.local.state'] || 'null') } catch { snapshot = null }
    if (snapshot && typeof snapshot === 'object' && !Array.isArray(snapshot)) {
      const mirrorOf = { conversations: 'ai-home.conversations', messages: 'ai-home.messages',
        activeConversationIds: 'ai-home.activeConversationIds', memory: 'ai-home.memory',
        memoryEntries: 'ai-home.memoryEntries', identityCard: 'ai-home.identityCard' }
      for (const [field, category] of Object.entries(SLIM_SNAPSHOT_FIELDS)) {
        if (kindId !== 'full' && category !== kindId) continue
        if (field === 'memoryCore' && snapshot.memoryCore && typeof snapshot.memoryCore === 'object')
          for (const [person, core] of Object.entries(snapshot.memoryCore))
            if (local['ai-home.memoryCore.' + person] === undefined)
              local['ai-home.memoryCore.' + person] = typeof core === 'string' ? core : JSON.stringify(core)
        const mirror = mirrorOf[field]
        if (mirror && local[mirror] === undefined && snapshot[field] !== undefined)
          local[mirror] = JSON.stringify(snapshot[field])
      }
    }
    if(kindId==='full'&&!Object.hasOwn(local,'ai-home.conversations')&&!Object.hasOwn(local,'ai-home.messages'))local['ai-home.conversations']='{}'
    for (const key of ROSTER_SOURCE_KEYS) delete local[key]
    // 白名单外键一律不进包（overlay 叠回的重镜像也在此过滤）
    for (const key of Object.keys(local)) {
      const category = slimCategoryOfKey(key)
      if (!category || (kindId !== 'full' && category !== kindId)) delete local[key]
    }
    return { local, roster }
  }
  const { local, roster } = await readLocal()
  // The slim export contains only references that are actually in its scope.
  // Never pass undefined (all bytes) to the IndexedDB collector for ordinary backups.
  const ids = selected && kindId === 'chat' ? scopedChatAssetIds(local, selected.id) : assetIdsOfStoredValues(local)
  let emotionStates, dreaming, memoryTombstones
  if (kind.serverMemory) {
    delete local[LEGACY_MEMORY_KEY]
    const snapshot = await (options.collectMemorySnapshot || exportEmotionMemorySnapshot)()
    emotionStates = snapshot.emotions
    dreaming = snapshot.dreams
    memoryTombstones = snapshot.tombstones || []
  }
  // 内嵌媒体抽池 + 密钥值剥除（聊天里引用了 Key 也剥）
  const secretValues = [...new Set([
    ...collectSecretValues(storage),
    ...collectSecretValuesFromLocal(local),
  ])].sort((a, b) => b.length - a.length)
  const extracted = await extractEmbeddedMedia(local)
  const cleanLocal = {}
  for (const [key, value] of Object.entries(extracted.local))
    cleanLocal[key] = redactSecretValues(value, secretValues).text
  const rosterExtracted = await extractEmbeddedMedia({
    roster: JSON.stringify(roster),
  })
  const cleanRoster = JSON.parse(redactSecretValues(rosterExtracted.local.roster, secretValues).text)
  const descriptors = [...extracted.media, ...rosterExtracted.media]
    .map(row => ({ kind: 'embedded', hash: row.hash, mime: row.mime, size: row.size, bytes: row.bytes, label: '内嵌图片/语音' }))
  const payload = makeBackupEnvelope(kindId, cleanLocal, {})
  payload.data.storageMode = 'local'
  payload.data.slim = 1
  payload.data.roster = cleanRoster
  // settingsMeta 只记计数与有无：导入主题包个数（只读数，不碰包
  // 本体）+ 应用锁 PIN 设过没有（PIN 本体永不进包）。恢复后据此
  // 明示没跟过来的主题包个数与 PIN 需重设。假 storage/浏览器
  // 无原生桥时 appLockStatus 为 null，按未设记，不猜。
  payload.data.settingsMeta = {
    themePackCount: countImportedThemePacks(storage),
    appLockPinSet: appLockStatus()?.hasPin === true,
  }
  if (kindId === 'full' || kindId === 'chat') {
    const collected = options.collectIndexed
      ? await options.collectIndexed(kindId, undefined, ids)
      : await collectBackupIndexed(kindId, undefined, ids)
    // 旧注入形状（直接 indexed）兼容测试替身
    if (collected && collected.indexed) {
      payload.data.indexed = collected.indexed
      descriptors.push(...(collected.descriptors || []))
    } else payload.data.indexed = collected
    if (payload.data.indexed) delete payload.data.indexed.customAssets // 主题素材不进瘦包
  }
  if (kindId === 'full' || kindId === 'memory') {
    const albums = await (options.collectAlbum || exportAlbumIndex)()
    payload.data.albums = albums
    for (const row of albums.rows || [])
      descriptors.push({
        kind: 'album', hash: row.digest, mime: row.mime, size: row.bytes,
        label: '相册照片 ' + (row.note || row.date || row.id),
        loadBytes: () => (options.readAlbumBytes || readAlbumAssetBytes)(row),
      })
  }
  if (dreaming !== undefined) payload.data.dreaming = dreaming
  if (memoryTombstones !== undefined) payload.data.memoryTombstones = memoryTombstones
  if (emotionStates !== undefined) payload.data.emotionStates = emotionStates
  const scoped = selected ? scopeAssistantBackup(payload, kindId, selected.id, { exporting: true, name: selected.name }) : payload
  // 密钥值剥除覆盖全部段：梦记/情绪/相册说明/附件名里引用了
  // Key 同样不能明文进包（只剥 local+名册会漏这些段）。
  for (const field of ['dreaming', 'emotionStates', 'memoryTombstones', 'albums', 'indexed']) {
    if (scoped.data[field] === undefined) continue
    scoped.data[field] = JSON.parse(redactSecretValues(JSON.stringify(scoped.data[field]), secretValues).text)
  }
  scoped.__mediaDescriptors = descriptors
  // 清单在池同步补齐 mediaIndex 后由写路重附；这里先附一份供
  // 直接序列化分项时校验，写路同步后必须 re-attach（见 syncSlimPayloadMedia）。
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
// 群聊专库不再留 LS 镜像：两条指纹必须读同一权威源（含偏好）。
async function addGroupFingerprint(parts,cache,storage){
  if(storage!==globalThis.localStorage)return
  await warmupLargeChats().catch(error=>{if(largeChatEnabled(storage))throw error})
  if(largeChatGroupWarmupError())throw largeChatGroupWarmupError()
  const group=await readCompleteGroupChat()
  if(group)parts.push('group:'+group.id+':'+(await cache.hash('group:'+group.id,JSON.stringify([group.legacyGroupKey,group.memberIds,group.replyPrefs,group.messages]))).toString(36))
}
export async function localCollectStamp(storage) {
  try {
    const cache = fingerprintCacheFor(storage)
    const parts = []
    const keys = []
    for (let i = 0; i < storage.length; i++) { const k = storage.key(i); if (k) keys.push(k) }
    keys.sort()
    for (const key of keys) {
      if (!slimCategoryOfKey(key) && !ROSTER_SOURCE_KEYS.includes(key)) continue
      const value = storage.getItem(key) || ''
      parts.push(key + ':' + value.length + ':' + (await cache.hash('local:' + key, value)).toString(36))
    }
    for (const [key, value] of heavyLocalEntries().sort((a, b) => a[0].localeCompare(b[0]))) {
      if (!slimCategoryOfKey(key) && !ROSTER_SOURCE_KEYS.includes(key)) continue
      parts.push('heavy:' + key + ':' + value.length + ':' + (await cache.hash('heavy:' + key, value)).toString(36))
    }
    await addGroupFingerprint(parts,cache,storage)
    const chats = storage === globalThis.localStorage ? (await readCompleteLargeChats())?.conversations : undefined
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
  if (!localMode) throw new Error('服务器模式已停用新备份收集（栖间就本地）；旧服务器备份仍可跨模式恢复，新备份请在本机模式存')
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


// 恢复前保险（修2）：保险范围与恢复范围对齐。恢复瘦包/聊天/记忆
// 用瘦保险（聊天文字+记忆+图片池同步）；恢复旧整体包（会覆盖
// 设置/模型/世界书/Key）用旧整体保险，能救回被覆盖的范围——
// 这份保险含密钥，文件名明示、备份中心可手动清理、永不自动删。
// 存不好就不恢复；异名写+回读校验，失败清残文件、旧份不动。
export async function savePreRestoreBackup(people, options = {}) {
  const storage = options.storage || globalThis.localStorage
  const release = beginBackupOperation(storage || options)
  if (!release) throw new Error('另有备份或清理正在进行，请稍后重试恢复')
  try { return await savePreRestoreBackupOnce(people, options) }
  finally { release() }
}
async function savePreRestoreBackupOnce(people, options) {
  const storage = options.storage || globalThis.localStorage
  const leftover = leftoverRestoreJournal(storage)
  const label = leftover ? '恢复未完成保险' : '恢复前保险'
  if (!(options.available || backupFilesAvailable)()) throw new Error('本机备份服务不可用，已取消恢复')
  const unique = globalThis.crypto?.randomUUID?.() || (Date.now().toString(36) + Math.random().toString(36).slice(2))
  const name = backupFileName('full').replace(/\.json$/, '-' + label + '-' + unique + '.json')
  const deps = {
    list: options.list || listBackupFilesStrict,
    save: options.save || saveBackupFile,
    read: options.read || readBackupFile,
    remove: options.remove || deleteBackupFile,
  }
  if (options.scope === 'full') {
    // 旧整体保险：整键收集+附件/相册原件内嵌（旧形状），只为救回
    // 旧包覆盖的设置/Key；普通新备份永不走这里。
    const local = collectLegacyWholeLocal(storage)
    if (storage === globalThis.localStorage)
      await overlayIdbBackupLocal(local, storage, { allowLeftoverJournal: true })
    await overlayChatBackupLocal(local,storage)
    const payload = makeBackupEnvelope('full', local, {})
    payload.data.storageMode = 'local'
    const { exportLocalAttachments } = await import('./localBackend.mjs')
    const { prepareBackupAttachments } = await import('./backupAttachments.mjs')
    const attachments = await (options.collectLegacyAttachments || exportLocalAttachments)()
    payload.data.indexed = (await prepareBackupAttachments('chat', { attachments }, null, true)).indexed
    if(storage===globalThis.localStorage){const {readStoredCustomAssets}=await import('./assetStore.mjs');payload.data.indexed.customAssets=await readStoredCustomAssets()}
    payload.data.albums = await (options.collectLegacyAlbum || exportAlbumSnapshot)()
    const snapshot = await (options.collectMemorySnapshot || exportEmotionMemorySnapshot)()
    payload.data.dreaming = snapshot.dreams
    payload.data.memoryTombstones = snapshot.tombstones || []
    payload.data.emotionStates = snapshot.emotions
    await attachBackupManifest(payload)
    const content = JSON.stringify(payload)
    try {
      return await saveVerifiedBackupFile({ name, content, ...deps,
        validate: async text => { const parsed = parseBackup(text); if (parsed?.manifest) await verifyBackupManifest(parsed) } })
    } catch (error) { throw new Error('恢复前保险没存好，已取消恢复：' + String(error?.message || error), { cause: error }) }
  }
  const payload = await (options.build || buildBackupPayload)('full', people,
    { ...options.buildOptions, storage, allowLeftoverJournal: true })
  if (options.requiredState?.conversations && payload.data?.local?.['ai-home.conversations'] !== JSON.stringify(options.requiredState.conversations))
    throw new Error('最新聊天尚未保存到本机，已取消恢复，请稍后重试')
  if (options.verify && !options.verify()) throw new Error('备份期间数据发生变化，已取消恢复，请重试')
  await syncSlimPayloadMedia(payload, options.pool || nativePoolOps(), { storage })
  const content = await buildBundle({ mode: 'manual', categories: splitFullPayload(payload), slim: true })
  try { return await saveVerifiedBackupFile({ name, content, ...deps }) }
  catch (error) { throw new Error('恢复前保险没存好，已取消恢复：' + String(error?.message || error), { cause: error }) }
}

// 每日指纹（瘦身后）：只看聊天文字+记忆白名单键、聊天专库、附件元数据、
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
      if (!slimCategoryOfKey(key) && !ROSTER_SOURCE_KEYS.includes(key)) continue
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
      for (const [key, value] of heavyLocalEntries().sort((a, b) => a[0].localeCompare(b[0]))) {
        if (!slimCategoryOfKey(key) && !ROSTER_SOURCE_KEYS.includes(key)) continue
        parts.push('heavy:' + key + ':' + value.length + ':' + (await cache.hash('heavy:' + key, value)).toString(36))
      }
    }
  } catch { return '' }
  try {
    await addGroupFingerprint(parts,cache,storage)
    const chats = storage === globalThis.localStorage ? (await readCompleteLargeChats())?.conversations : undefined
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
  } catch { return '' }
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
