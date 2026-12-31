// 图片池（媒体池）同步与恢复对账：池是备份副本，本机附件库/相册库
// 不动（拍板 B）。同一张图同哈希池里只一份，聊天附件/相册/分享/
// 壁纸/头像引用同一份。增量追加：池里已有的不重写，中断后下次
// 跳过已写的续跑；失败明示、旧备份不动。池文件被手动删只影响
// 恢复，恢复时缺图列清单、文字照常恢复（拍板 G）。
import {
  POOL_REF_PREFIX, applyRosterToLocal, bytesToBase64Local,
  isPoolFileName, poolFileName, poolHashFromName, poolRefsInLocal,
  restoreEmbeddedMedia, sha256HexBytes,
} from './backupSlim.mjs'
import { attachBackupManifest } from './backupManifest.mjs'
import { yieldToMain } from './perfYield.mjs'
import { centralSet } from './centralWriteGate.mjs'

// All producers and destructive housekeeping share one lock per storage.
const activeBackupOperations = new WeakSet()
export function beginBackupOperation(storage) {
  if (activeBackupOperations.has(storage)) return null
  activeBackupOperations.add(storage)
  let released = false
  return () => { if (!released) { released = true; activeBackupOperations.delete(storage) } }
}

export const POOL_KNOWN_INDEX_KEY = 'qijian.backupPool.index.v1'
export function readPoolKnownIndex(storage) {
  try {
    const parsed = JSON.parse(storage?.getItem(POOL_KNOWN_INDEX_KEY) || 'null')
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {}
  } catch { return {} }
}
export function writePoolKnownIndex(storage, index) {
  try { return centralSet(storage, POOL_KNOWN_INDEX_KEY, JSON.stringify(index || {}), { bypass: 'diagnostic' }) }
  catch { return false }
}

// descriptors: [{hash?, mime, size?, kind, id?, label?, stamp?, loadBytes}]
// loadBytes: async () => Uint8Array（池文件哈希验证通过时不重读本机原件）。
// pool: {list, save(name,bytes,mime), read(name), remove(name), ensureNomedia}
// 返回 {index:[{hash,mime,size,kind,id?}], added, skipped, bytesAdded,
//       totalBytes, nomedia, known} —— index 随包走，known 回写本地索引
// （附件 id+戳 → 哈希，下次不用重读字节算哈希）。
async function verifyPoolFileContents(pool,name,hash){
  if(typeof pool.verify==='function'){
    const result=await pool.verify(name,hash)
    if(result!==null&&result!==undefined){
      if(result.ok!==true||typeof result.match!=='boolean')throw Error(result.error||'无法确认图片池文件')
      return result.match
    }
  }
  const back=await pool.read(name)
  if(!back?.ok)throw Error(back?.error||'无法读取图片池文件')
  return !!back.bytes?.length&&await sha256HexBytes(back.bytes)===hash
}

export async function syncMediaPool(descriptors, pool, { known = {}, onProgress } = {}) {
  if (!pool || typeof pool.list !== 'function' || typeof pool.save !== 'function' || typeof pool.read !== 'function')
    throw new Error('图片池不可用（需要新版 App 的原生桥），已中止备份，旧备份未动；聊天文字不会单独冒充完整备份')
  let files
  try { files = pool.list() } catch (error) {
    throw new Error('无法确认图片池现有文件，已中止备份，未覆盖任何旧备份（' + String(error?.message || error) + '）', { cause: error })
  }
  if (!Array.isArray(files)) throw new Error('无法确认图片池现有文件，已中止备份，未覆盖任何旧备份')
  // pending 残文件清理（上次写入中断留下的），只删 pending 前缀。
  for (const file of files)
    if (String(file?.name || '').startsWith('.pending-')) { try { pool.remove(file.name) } catch { /* 清不掉不拦，池对账会明示 */ } }
  let nomedia = false
  if (typeof pool.ensureNomedia === 'function') {
    const result = pool.ensureNomedia()
    nomedia = result?.ok === true
    if (!nomedia) throw new Error('图片池 .nomedia 创建失败（' + String(result?.error || '原生桥未确认') + '），已中止备份以免图片进手机相册，旧备份未动')
  }
  const existing = new Map()
  for (const file of files) {
    const hash = poolHashFromName(file?.name)
    if (hash) existing.set(hash, file)
  }
  const nextKnown = { ...known }
  const indexByHash = new Map()
  const attachmentHashes = new Map()
  const verified = new Set()
  let added = 0, skipped = 0, bytesAdded = 0
  const list = descriptors || []
  for (let i = 0; i < list.length; i++) {
    const item = list[i]
    onProgress?.({ stage: 'pool', done: i, total: list.length, label: '正在把图片放进图片池（' + (i + 1) + '/' + list.length + '）…' })
    let hash = item.hash || ''
    if (!hash && item.id && item.stamp && nextKnown[item.id]?.stamp === item.stamp)
      hash = nextKnown[item.id].hash || ''
    // 同名、同大小也不证明内容无损；一轮内同哈希只校验一次。
    const existingUsable = async candidate => {
      const file = existing.get(candidate)
      if (!file) return false
      if (verified.has(candidate)) return true
      await yieldToMain()
      let match
      try{match=await verifyPoolFileContents(pool,file.name,candidate)}
      catch(error){throw new Error('无法读取已有图片池文件（'+file.name+'），已中止备份，未删除旧图',{cause:error})}
      if(!match)return false
      verified.add(candidate)
      return true
    }
    if (hash && await existingUsable(hash)) {
      skipped++
      if (item.id) attachmentHashes.set(item.id, hash)
      if (item.id && item.stamp) nextKnown[item.id] = { hash, stamp: item.stamp }
      if (!indexByHash.has(hash))
        indexByHash.set(hash, { hash, mime: item.mime || 'application/octet-stream', size: Number(item.size) || Number(existing.get(hash)?.size) || 0, kind: item.kind || 'media', ...(item.id ? { id: item.id } : {}) })
      continue
    }
    const bytes = item.bytes || (item.loadBytes ? await item.loadBytes() : null)
    if (!bytes || !bytes.length)
      throw new Error('图片读取失败（' + (item.label || item.id || item.kind || '媒体') + '），已中止备份，旧备份未动')
    const actualHash = await sha256HexBytes(bytes)
    if (hash && hash !== actualHash)
      throw new Error('图片校验失败（' + (item.label || item.id || '媒体') + ' 哈希对不上），已中止备份，旧备份未动')
    hash = actualHash
    if (item.id) attachmentHashes.set(item.id, hash)
    if (item.id && item.stamp) nextKnown[item.id] = { hash, stamp: item.stamp }
    if (await existingUsable(hash)) {
      skipped++
    } else {
      const name = poolFileName(hash, item.mime)
      // 坏池文件（同名大小对不上）先删再写；删不掉明示中止，
      // 不让备份引用一张已知的坏图冒充完整。
      if (existing.has(hash)) {
        const badName = existing.get(hash)?.name || name
        let removed = false
        try { removed = pool.remove(badName) !== false } catch { removed = false }
        if (!removed) throw new Error('图片池文件已损坏且删不掉（' + badName + '），已中止备份，旧备份未动')
        existing.delete(hash)
      }
      const saved = await pool.save(name, bytes, item.mime || 'application/octet-stream')
      if (!saved?.ok)
        throw new Error('图片写入图片池失败（' + name + '）：' + String(saved?.error || '原生桥未给出原因') + '；已写入的图片保留，下次备份续跑，旧备份未动')
      // MediaStore 竞态可能把文件改名成「hash (1).png」：恢复按
      // 哈希文件名找图，改名文件等于没存。删掉改名份明示中止，
      // 下次备份重写，不冒充已入池。
      if (saved.name && saved.name !== name) {
        try { pool.remove(saved.name) } catch { /* 残文件下次对账明示 */ }
        throw new Error('图片池写入被系统改名（' + saved.name + '），已中止备份以免恢复时找不到图，旧备份未动；请重试备份')
      }
      // 回读验哈希：写进去的必须真是这张图，验不过删本次文件明示。
      if (typeof pool.read === 'function') {
        let match=false
        try{match=await verifyPoolFileContents(pool,saved.name||name,hash)}catch{}
        if (!match) {
          try { pool.remove(saved.name || name) } catch { /* 残文件下次对账明示 */ }
          throw new Error('图片池回读校验失败（' + name + '），已中止备份，旧备份未动')
        }
      }
      verified.add(hash)
      existing.set(hash, { name: saved.name || name, size: bytes.length })
      added++
      bytesAdded += bytes.length
    }
    if (!indexByHash.has(hash))
      indexByHash.set(hash, { hash, mime: item.mime || 'application/octet-stream', size: bytes.length, kind: item.kind || 'media', ...(item.id ? { id: item.id } : {}) })
  }
  const index = [...indexByHash.values()].sort((a, b) => a.hash.localeCompare(b.hash))
  return {
    index, added, skipped, bytesAdded, nomedia,
    totalFiles: existing.size,
    totalBytes: [...existing.values()].reduce((sum, file) => sum + (Number(file?.size) || 0), 0),
    known: nextKnown, attachmentHashes,
  }
}

// The index deduplicates physical files, never the individual attachment bindings.
export function mediaReferences(data = {}) {
  const wanted = new Set()
  for (const hash of poolRefsInLocal(data.local || {})) wanted.add(hash)
  for (const row of data.indexed?.attachments || []) if (row?.pool) wanted.add(row.pool)
  for (const asset of data.albums?.assets || []) if (asset?.pool) wanted.add(asset.pool)
  const rosterText = JSON.stringify(data.roster || {})
  for (const match of rosterText.matchAll(/qijian-pool:\/\/([a-f0-9]{64})/g)) wanted.add(match[1])

  return wanted
}
function unboundMedia(data) {
  if ((data.indexed?.attachments || []).some(row => !row?.data && !row?.pool)) return true
  const key = row => JSON.stringify([row.workspaceId, row.userId, row.assistantId, row.personaVersion, row.id])
  const assets = new Set((data.albums?.assets || []).filter(row => row?.data || row?.pool).map(key))
  return (data.albums?.rows || []).some(row => !assets.has(key(row)))
}

async function readVerifiedPoolBytes(pool, name, hash) {
  try {
    const back = await pool.read(name)
    return back?.ok && back.bytes?.length && await sha256HexBytes(back.bytes) === hash ? back.bytes : null
  } catch { return null }
}

// Read one image at a time; never materialize the entire pool for certification.
export async function inspectPoolReferences(data, pool, { includeIndex = false } = {}) {
  const refs = mediaReferences(data)
  if (includeIndex) for (const row of data.mediaIndex || []) if (row?.hash) refs.add(row.hash)
  const unbound = unboundMedia(data)
  if (!refs.size) return { wanted: 0, missing: 0, unbound, complete: !unbound }
  if (!pool?.list || !pool?.read) return { wanted: refs.size, missing: refs.size, unbound, complete: false }
  const files = pool.list()
  if (!Array.isArray(files)) throw new Error('图片池目录不可确认')
  const names = new Map(files.map(file => [poolHashFromName(file.name), file.name]))
  let missing = 0
  for (const hash of refs) {
    if (!names.has(hash)) { missing++; continue }
    await yieldToMain()
    try{if(!await verifyPoolFileContents(pool,names.get(hash),hash))missing++}catch{missing++}
  }
  return { wanted: refs.size, missing, unbound, complete: !missing && !unbound }
}
export async function verifyPoolReferences(data, pool) {
  try { return (await inspectPoolReferences(data, pool)).complete }
  catch { return false }
}

export async function syncSlimPayloadMedia(payload, pool, { storage, onProgress, attachManifest = true } = {}) {
  if (payload?.data?.slim !== 1) return null
  const referenced = mediaReferences(payload.data)
  const attachmentIds = new Set((payload.data.indexed?.attachments || []).map(row => row?.id).filter(Boolean))
  const descriptors = (payload.__mediaDescriptors || []).filter(item =>
    (item.id && attachmentIds.has(item.id)) || (item.hash && referenced.has(item.hash)))
  const result = await syncMediaPool(descriptors, pool, { known: storage ? readPoolKnownIndex(storage) : {}, onProgress })
  for (const row of payload.data.indexed?.attachments || []) {
    if (result.attachmentHashes.has(row.id)) { row.pool = result.attachmentHashes.get(row.id); row.sha256 = row.pool }
  }
  const hashes = new Set(result.index.map(row => row.hash))
  if (unboundMedia(payload.data) || [...mediaReferences(payload.data)].some(hash => !hashes.has(hash)))
    throw new Error('图片池引用不完整，已中止备份，旧备份未动')
  payload.data.mediaIndex = result.index
  if (storage) {
    // Scoped exports must not erase other assistants' index entries.
    if (payload.kind === 'full' && !payload.assistant)
      result.known = Object.fromEntries(Object.entries(result.known).filter(([id]) => attachmentIds.has(id)))
    writePoolKnownIndex(storage, result.known)
  }
  delete payload.__mediaDescriptors
  delete payload.manifest
  if (attachManifest) await attachBackupManifest(payload)
  return result
}

// 孤儿清理计划（补5）：池文件没被本机引用、也没被保留期内任何
// 瘦包引用才可删。referencedHashes 由调用方扫齐（本机已知索引 +
// 全部保留瘦包的 mediaIndex）；扫不齐时调用方不得执行。
export function poolOrphanPlan(poolFiles, referencedHashes) {
  const referenced = referencedHashes instanceof Set ? referencedHashes : new Set(referencedHashes || [])
  const orphans = (poolFiles || []).filter(file => isPoolFileName(file?.name) && !referenced.has(poolHashFromName(file.name)))
  return {
    orphans: orphans.map(file => ({ name: file.name, size: Number(file.size) || 0 })),
    count: orphans.length,
    bytes: orphans.reduce((sum, file) => sum + (Number(file.size) || 0), 0),
  }
}

// 恢复解析：瘦包引用 → 字节。payload 原样克隆后改写：
// - indexed.attachments 引用补 data（缺图剔除并记 missing，keepIds
//   让 replace 不删本机已有同 id 附件）
// - albums.assets 引用补 data（缺图行剔除，keepAlbumKeys 同理）
// - local 内嵌池引用换回 data URL（缺图清空并记 missing）
// - roster 头像引用换回，合并进 currentLocal 的名册键
// pool.read(name) -> {ok, bytes}；池不可用时全部算缺图明示，不假装。
export async function resolveSlimRestore(payload, pool, { currentLocal = {} } = {}) {
  const data = payload?.data || {}
  const mediaIndex = Array.isArray(data.mediaIndex) ? data.mediaIndex : []
  const mimeByHash = new Map(mediaIndex.map(entry => [entry.hash, entry.mime]))
  // 只读真正被本次恢复引用的图：mediaIndex 是对账索引，里面可能
  // 有别的助手/已删附件的图，全读进来既费大库内存、缺图还会
  // 误报到本次恢复头上。引用来源：local 内嵌、附件、相册、名册。
  const wanted = mediaReferences(data)

  let poolFiles = []
  let poolError = ''
  if (pool && typeof pool.list === 'function') {
    try { poolFiles = pool.list() || [] } catch (error) { poolError = String(error?.message || error) }
  } else poolError = '图片池不可用（需要新版 App 的原生桥）'
  const nameByHash = new Map()
  for (const file of poolFiles) {
    const hash = poolHashFromName(file?.name)
    if (hash) nameByHash.set(hash, file.name)
  }
  const bytesByHash = new Map()
  const missing = []
  for (const hash of wanted) {
    const name = nameByHash.get(hash)
    let bytes = null
    if (name && pool && typeof pool.read === 'function') {
      bytes = await readVerifiedPoolBytes(pool, name, hash)
    }
    if (bytes) bytesByHash.set(hash, { bytes, mime: mimeByHash.get(hash) || 'application/octet-stream' })
    else missing.push(hash)
  }

  const next = structuredClone(payload)
  const missingLabels = []
  const labelFor = hash => {
    const entry = mediaIndex.find(row => row.hash === hash)
    return entry ? (entry.kind || 'media') + ' ' + hash.slice(0, 8) : hash.slice(0, 8)
  }
  // 附件引用补字节
  const keepAttachmentIds = []
  if (Array.isArray(next.data?.indexed?.attachments)) {
    const kept = []
    for (const row of next.data.indexed.attachments) {
      if (row?.data) { kept.push(row); continue }
      const hit = row?.pool ? bytesByHash.get(row.pool) : null
      if (hit) kept.push({ ...row, data: bytesToBase64Local(hit.bytes), sha256: row.pool, size: hit.bytes.length })
      else { keepAttachmentIds.push(row?.id); missingLabels.push('聊天附件 ' + (row?.name || row?.id || '')) }
    }
    next.data.indexed = { ...next.data.indexed, attachments: kept }
  }
  // 相册引用补字节（缺图行剔除，本机同行保留不删）
  const keepAlbumKeys = []
  if (next.data?.albums && Array.isArray(next.data.albums.rows)) {
    const assetByKey = new Map((next.data.albums.assets || []).map(asset =>
      [JSON.stringify([asset?.workspaceId, asset?.userId, asset?.assistantId, asset?.personaVersion, asset?.id]), asset]))
    const rows = [], assets = []
    for (const row of next.data.albums.rows) {
      const key = JSON.stringify([row?.workspaceId, row?.userId, row?.assistantId, row?.personaVersion, row?.id])
      const asset = assetByKey.get(key)
      if (asset?.data) { rows.push(row); assets.push(asset); continue }
      const hit = asset?.pool ? bytesByHash.get(asset.pool) : null
      if (hit) {
        rows.push(row)
        assets.push({ workspaceId: row.workspaceId, userId: row.userId, assistantId: row.assistantId, personaVersion: row.personaVersion, id: row.id, data: bytesToBase64Local(hit.bytes) })
      } else {
        keepAlbumKeys.push(key)
        missingLabels.push('相册照片 ' + (row?.note || row?.date || row?.id || ''))
      }
    }
    next.data.albums = { rows, assets }
  }
  // local 内嵌引用 + 名册
  const restoredLocal = restoreEmbeddedMedia(next.data?.local || {}, bytesByHash)
  next.data.local = restoredLocal.local
  let roster = next.data?.roster || null
  if (roster) {
    const swap = value => {
      if (typeof value === 'string' && value.startsWith(POOL_REF_PREFIX)) {
        const hit = bytesByHash.get(value.slice(POOL_REF_PREFIX.length))
        if (!hit) missingLabels.push('头像 ' + labelFor(value.slice(POOL_REF_PREFIX.length)))
        return hit ? 'data:' + hit.mime + ';base64,' + bytesToBase64Local(hit.bytes) : ''
      }
      return value
    }
    roster = {
      assistants: (roster.assistants || []).map(row => ({ ...row, avatar: swap(row.avatar || '') })),
      userAvatars: Object.fromEntries(Object.entries(roster.userAvatars || {}).map(([k, v]) => [k, swap(v)])),
    }
    next.data.roster = roster
    const merged = applyRosterToLocal({ ...currentLocal, ...next.data.local }, roster)
    for (const key of ['ai-home.assistants', 'ai-home.characters', 'ai-home.userSettings'])
      if (typeof merged[key] === 'string') next.data.local[key] = merged[key]
  }
  for (const hash of restoredLocal.missing) missingLabels.push('内嵌图片 ' + labelFor(hash))
  return {
    payload: next,
    missing: [...new Set(missingLabels)],
    missingHashes: missing,
    present: bytesByHash.size,
    wanted: wanted.size,
    poolError,
    keepAttachmentIds: keepAttachmentIds.filter(Boolean),
    keepAlbumKeys,
  }
}

// 孤儿清理引用扫齐（补5）：扫备份目录里全部栖间备份文件——
// 自动/手动束、恢复前保险、分项瘦包都在内，只扫表格索引会漏
// 保险与分项引用的图、误删。任一栖间文件读不了/解析不了/是
// 未来版本，都抛错中止清理（扫不齐不执行），一张图都不删。
// deps 注入解析器避免与 backupPlan 循环依赖。
export async function collectPoolReferencedHashes(files, { read, parseBundle, decodeBundle, parseBackup, futureVersion } = {}) {
  const referenced = new Set()
  const collectFromData = data => {
    for (const entry of data?.mediaIndex || []) if (entry?.hash) referenced.add(entry.hash)
    for (const hash of mediaReferences(data)) referenced.add(hash)
  }
  for (const file of files || []) {
    const name = String(file?.name || '')
    if (!name.startsWith('栖间-')) continue
    const back = read(name)
    if (!back?.ok || typeof back.content !== 'string')
      throw new Error('备份文件「' + name + '」读不了，无法确认图片引用，已中止清理，未删任何图片')
    if (futureVersion && futureVersion(back.content))
      throw new Error('备份文件「' + name + '」是未来版本，无法确认图片引用，已中止清理，未删任何图片')
    const bundle = parseBundle(back.content)
    if (bundle) {
      let payloads
      try { payloads = await decodeBundle(bundle) } catch (error) {
        throw new Error('备份文件「' + name + '」解析失败，无法确认图片引用，已中止清理，未删任何图片（' + String(error?.message || error) + '）', { cause: error })
      }
      for (const payload of payloads) collectFromData(payload.data)
      continue
    }
    let payload
    try { payload = parseBackup(back.content) } catch (error) {
      throw new Error('备份文件「' + name + '」解析失败，无法确认图片引用，已中止清理，未删任何图片（' + String(error?.message || error) + '）', { cause: error })
    }
    collectFromData(payload.data)
  }
  return referenced
}

// 名册合并的当前值：characters 是重键、可能已 spill 到
// IndexedDB，localStorage 里只剩空/旧副本——直读会把人物卡
// 当空、恢复时拿头像-only 覆盖整张卡。先预热再读重键缓存。
export async function readCurrentRosterLocal(storage, deps = {}) {
  let warmup = deps.warmup, readHeavy = deps.readHeavy
  if (!warmup || !readHeavy) {
    const idb = await import('./idbStateStore.mjs')
    warmup ||= idb.warmupIdbState
    readHeavy ||= idb.readHeavyLocal
  }
  await warmup(storage).catch(() => {})
  const currentLocal = {}
  for (const key of ['ai-home.assistants', 'ai-home.characters', 'ai-home.userSettings']) {
    const value = readHeavy(key, storage) ?? storage?.getItem(key)
    if (typeof value === 'string') currentLocal[key] = value
  }
  return currentLocal
}

// 旧备份含密钥提示（拍板H）：只提示、可手动删，永不自动删。
export function legacySecretBackupNames(files) {
  return (files || []).filter(file =>
    /^栖间-(整体|模型)-/.test(file.name) || /恢复前保险/.test(file.name)).map(file => file.name)
}
