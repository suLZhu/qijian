// 图片池（媒体池）同步与恢复对账：池是备份副本，本机附件库/相册库
// 不动（拍板 B）。同一张图同哈希池里只一份，聊天附件/相册/分享/
// 壁纸/头像引用同一份。增量追加：池里已有的不重写，中断后下次
// 跳过已写的续跑；失败明示、旧备份不动。池文件被手动删只影响
// 恢复，恢复时缺图列清单、文字照常恢复（拍板 G）。
import {
  POOL_REF_PREFIX, applyRosterToLocal, base64ToBytesLocal, bytesToBase64Local,
  isPoolFileName, poolFileName, poolHashFromName, poolRefsInLocal,
  restoreEmbeddedMedia, sha256HexBytes,
} from './backupSlim.mjs'
import { centralSet } from './centralWriteGate.mjs'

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
// loadBytes: async () => Uint8Array（按需读，池里已有且哈希已知时不读）。
// pool: {list, save(name,bytes,mime), read(name), remove(name), ensureNomedia}
// 返回 {index:[{hash,mime,size,kind,id?}], added, skipped, bytesAdded,
//       totalBytes, nomedia, known} —— index 随包走，known 回写本地索引
// （附件 id+戳 → 哈希，下次不用重读字节算哈希）。
export async function syncMediaPool(descriptors, pool, { known = {}, onProgress } = {}) {
  if (!pool || typeof pool.list !== 'function' || typeof pool.save !== 'function')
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
  let added = 0, skipped = 0, bytesAdded = 0
  const list = descriptors || []
  for (let i = 0; i < list.length; i++) {
    const item = list[i]
    onProgress?.({ stage: 'pool', done: i, total: list.length, label: '正在把图片放进图片池（' + (i + 1) + '/' + list.length + '）…' })
    let hash = item.hash || ''
    if (!hash && item.id && item.stamp && nextKnown[item.id]?.stamp === item.stamp)
      hash = nextKnown[item.id].hash || ''
    if (hash && existing.has(hash)) {
      skipped++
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
    if (item.id && item.stamp) nextKnown[item.id] = { hash, stamp: item.stamp }
    if (existing.has(hash)) {
      skipped++
    } else {
      const name = poolFileName(hash, item.mime)
      const saved = pool.save(name, bytes, item.mime || 'application/octet-stream')
      if (!saved?.ok)
        throw new Error('图片写入图片池失败（' + name + '）：' + String(saved?.error || '原生桥未给出原因') + '；已写入的图片保留，下次备份续跑，旧备份未动')
      // 回读验哈希：写进去的必须真是这张图，验不过删本次文件明示。
      if (typeof pool.read === 'function') {
        const back = pool.read(saved.name || name)
        const backBytes = back?.bytes || null
        if (!back?.ok || !backBytes || await sha256HexBytes(backBytes) !== hash) {
          try { pool.remove(saved.name || name) } catch { /* 残文件下次对账明示 */ }
          throw new Error('图片池回读校验失败（' + name + '），已中止备份，旧备份未动')
        }
      }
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
    known: nextKnown,
  }
}

// 池对账（状态卡/补8）：包内索引 vs 池里实际文件。
export function poolReconcile(mediaIndex, poolFiles) {
  const present = new Map()
  for (const file of poolFiles || []) {
    const hash = poolHashFromName(file?.name)
    if (hash) present.set(hash, file)
  }
  const wanted = new Map()
  for (const entry of mediaIndex || []) if (entry?.hash) wanted.set(entry.hash, entry)
  const missing = [...wanted.values()].filter(entry => !present.has(entry.hash))
  return {
    wanted: wanted.size,
    present: wanted.size - missing.length,
    missing,
    poolFiles: present.size,
    poolBytes: [...present.values()].reduce((sum, file) => sum + (Number(file?.size) || 0), 0),
    nomedia: (poolFiles || []).some(file => file?.name === '.nomedia'),
  }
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
  const wanted = new Set()
  for (const entry of mediaIndex) if (entry?.hash) wanted.add(entry.hash)
  for (const hash of poolRefsInLocal(data.local || {})) wanted.add(hash)
  for (const row of data.indexed?.attachments || []) if (row?.pool) wanted.add(row.pool)
  for (const asset of data.albums?.assets || []) if (asset?.pool) wanted.add(asset.pool)
  const rosterText = JSON.stringify(data.roster || {})
  for (const match of rosterText.matchAll(/qijian-pool:\/\/([a-f0-9]{64})/g)) wanted.add(match[1])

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
      try {
        const read = pool.read(name)
        if (read?.ok && read.bytes?.length && await sha256HexBytes(read.bytes) === hash) bytes = read.bytes
      } catch { bytes = null }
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

// 手动清理计划（补9/拍板F）：保险留最近 3 份、手动/整体旧份可整批
// 清理，永不自动。返回待删名单，调用方确认后逐个删并明示结果。
export function manualCleanupPlan(files, { keepInsurance = 3 } = {}) {
  const sorted = [...(files || [])].sort((a, b) =>
    (Number(b.modifiedAt) || 0) - (Number(a.modifiedAt) || 0) || String(b.name).localeCompare(String(a.name)))
  const insurance = sorted.filter(file => /恢复前保险|恢复未完成保险/.test(file.name))
  const manual = sorted.filter(file => /^栖间-(手动备份|整体|聊天|记忆|模型|世界书|MCP)-/.test(file.name)
    && !/恢复前保险|恢复未完成保险/.test(file.name))
  return {
    insuranceTotal: insurance.length,
    insurancePrune: insurance.slice(Math.max(0, keepInsurance)).map(file => file.name),
    manualTotal: manual.length,
    manualNames: manual.map(file => file.name),
  }
}
// 旧备份含密钥提示（拍板H）：只提示、可手动删，永不自动删。
export function legacySecretBackupNames(files) {
  return (files || []).filter(file =>
    /^栖间-(整体|模型)-/.test(file.name) || /恢复前保险/.test(file.name)).map(file => file.name)
}
export { base64ToBytesLocal }
