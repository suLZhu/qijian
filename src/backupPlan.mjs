// 备份瘦身机制（2026-12-27）：每日聊天文字+记忆、每周完整两类，
// 图片/语音进下载/栖间/图片/去重池，包里只留引用；模型/世界书/
// MCP/主题/设置不进新包。旧四类束/旧整体/旧快照照常恢复，完整
// 定义按包版本分开认（新包两类齐全、旧包四类齐全）。
// 束文件 {format:'qijian-backup-bundle', slim:1, categories:{chat/memory:
// {hash,rawBytes,gzBytes,data:base64(gzip(JSON))}}}，落下载/栖间/。
import { BACKUP_EXPORT_CONTRACT, BACKUP_KINDS, backupFutureVersion, isDiagnosticLocalKey, parseBackup, validateRestoreCoreKeys, validateCompleteRecoveryPayload } from './backups.mjs'
import { attachBackupManifest, canonicalJson, verifyBackupManifest } from './backupManifest.mjs'
import { yieldToMain } from './perfYield.mjs'
import { isCorruptBackupKey, parseStoredJson, preserveCorruptRaw } from './corruptBackup.mjs'
import { RELAY_LEDGER_KEY, sanitizeRelayLedgerBackupValue } from './relayLedger.mjs'
import {centralSet} from './centralWriteGate.mjs'
import { slimCategoryOfKey, SLIM_SNAPSHOT_FIELDS } from './backupSlim.mjs'
import { beginBackupOperation, syncSlimPayloadMedia, verifyPoolReferences, mediaReferences } from './backupPool.mjs'

export const BACKUP_CATEGORIES = [
  { id: 'chat', label: '聊天', kinds: ['chat'] },
  { id: 'memory', label: '记忆', kinds: ['memory'] },
]
// 旧四类束的分类表：只用于认旧包/恢复旧包，新写永不产生 settings/world。
export const LEGACY_BACKUP_CATEGORIES = [
  ...BACKUP_CATEGORIES,
  { id: 'settings', label: '设置主题', kinds: ['models'] },
  { id: 'world', label: '世界书工具', kinds: ['world', 'mcp'] },
]
export const categoryLabel = id => LEGACY_BACKUP_CATEGORIES.find(c => c.id === id)?.label || id
export const BACKUP_BUNDLE_FORMAT = 'qijian-backup-bundle'
export const BACKUP_PLAN_STATE_KEY = 'qijian.backupPlan.v1'
export const BACKUP_PLAN_INDEX_KEY = 'qijian.backupPlan.index.v1'
// 保留：每日文字 7 天、每周完整 4 周（最多一个月），按周数/天数
// 清理自动备份；手动/恢复前保险永不自动删、也不挤压自动保留
// （修10），只在备份中心报占用并给手动清理出口。图片池孤儿清理
// 单独明示确认，永不自动。
export const RETENTION = { dailyKeepDays: 7, weeklyKeepWeeks: 4, maxTotalBytes: 500 * 1024 * 1024 }

const kindKeys = id => {
  const kind = BACKUP_KINDS.find(item => item.id === id)
  return { keys: new Set(kind?.keys || []), prefixes: kind?.keyPrefixes || [] }
}
const CHAT = kindKeys('chat'), MEMORY = kindKeys('memory'), WORLD = kindKeys('world'), MCP = kindKeys('mcp')
const inKind = (key, spec) => spec.keys.has(key) || spec.prefixes.some(prefix => key.startsWith(prefix))

// 本地键归类：聊天/记忆/世界书工具按现有分项 kinds + 明确前缀，
// 其余（模型、主题、助手、偏好、自主生活…）全归设置主题，保证四类
// 是整体 payload 的无遗漏划分，拼回不丢键。
export function categoryOfLocalKey(key, slim = false) {
  const text = String(key || '')
  if (slim) return slimCategoryOfKey(text)
  // Old four-category bundles stored SKILL in world and permissions in settings.
  if (text.startsWith('ai-home.skills.')) return 'world'
  if (text === 'ai-home.local.policies' || text.startsWith('ai-home.phoneCalls.v1.') || text.startsWith('ai-home.chat.voiceReplies.')) return 'settings'
  const category = slimCategoryOfKey(text)
  if (category) return category
  // 以下只为旧包分类恢复裁剪认路（旧束 settings/world 格），
  // 新收集走白名单，未知键不进包、也不再默认归设置（删5）。
  if (inKind(text, WORLD) || inKind(text, MCP)
    || text.startsWith('ai-home.toolPolicies.') || text.startsWith('ai-home.toolMount.')
    || text === 'ai-home.chatPool' || text === 'ai-home.toolCalls.v1') return 'world'
  return 'settings'
}
// 快照键 ai-home.local.state 是整包状态：旧实现整键归「设置」，恢复
// 「记忆」格不带快照内记忆（启动又被旧快照盖回镜像）、恢复「设置」格
// 连带旧聊天旧记忆串代。现在按字段拆到各自分类，每类只带自己的
// 部分快照；拼回时字段级合并。未知字段归设置（与未知键同口径）。
export const SNAPSHOT_KEY = 'ai-home.local.state'
const SNAPSHOT_FIELD_CATEGORY = {
  ...SLIM_SNAPSHOT_FIELDS,
  worldEntries: 'world', worldbook: 'world', characters: 'world',
  projects: 'world', mcpConnections: 'world', chatPool: 'world',
}
export const snapshotFieldCategory = field => SNAPSHOT_FIELD_CATEGORY[field] || 'settings'
export function parseSnapshotValue(raw) {
  if (typeof raw !== 'string') return null
  try { const v = JSON.parse(raw); return v && typeof v === 'object' && !Array.isArray(v) ? v : null } catch { return null }
}
// 把一份（可能整包的）快照裁到某分类的字段；旧束「设置」格里的整包
// 快照恢复时也走这里，聊天/记忆/世界书字段绝不顺带覆盖。
export function cropSnapshotToCategory(raw, categoryId) {
  const snapshot = parseSnapshotValue(raw)
  if (!snapshot) return raw
  const out = {}
  for (const [field, value] of Object.entries(snapshot))
    if (snapshotFieldCategory(field) === categoryId) out[field] = value
  return JSON.stringify(out)
}
const SERVER_CATEGORY = { attachments: 'chat', memory: 'memory', keys: 'settings', records: 'settings', mcp: 'world' }
const INDEXED_CATEGORY = { attachments: 'chat', customAssets: 'settings' }
const EXTRA_CATEGORY = { dreaming: 'memory', memoryTombstones: 'memory', emotionStates: 'memory', albums: 'memory' }

function emptyCategoryPayload(source) {
  return {
    app: 'qijian', kind: 'full', version: source?.version ?? 1,
    exportedAt: source?.exportedAt || new Date().toISOString(),
    data: { local: {}, server: {} },
  }
}

// 整体 payload → 四类子集 payload（不带 manifest，调用方按需 attach）。
export function splitFullPayload(payload) {
  if (!payload || payload.app !== 'qijian' || !payload.data || typeof payload.data !== 'object') {
    throw new Error('不是栖间的整体备份，无法按分类切分')
  }
  const slim = payload.data.slim === 1
  const categories = slim ? BACKUP_CATEGORIES : LEGACY_BACKUP_CATEGORIES
  const out = Object.fromEntries(categories.map(c => [c.id, emptyCategoryPayload(payload)]))
  const data = payload.data
  if (data.storageMode !== undefined) for (const c of categories) out[c.id].data.storageMode = data.storageMode
  if (slim) for (const c of categories) {
    out[c.id].data.slim = 1
    if (data.roster !== undefined) out[c.id].data.roster = data.roster
    // settingsMeta（主题包计数/PIN 有无）与名册同口径共享，
    // 分类恢复也能明示没跟过来的主题包与 PIN 需重设。
    if (data.settingsMeta !== undefined) out[c.id].data.settingsMeta = data.settingsMeta
  }
  const local = data.local && typeof data.local === 'object' ? data.local : {}
  // 诊断原始查询/片段（记忆调试等）不进束文件，哪怕上游 payload 混了进来。
  for (const key of Object.keys(local).sort()) {
    if (isDiagnosticLocalKey(key)) continue
    // corrupt-backup 原文不进备份（rescan P2）：它是本机损坏保留，
    // 进束后 replace 恢复还可能把本机保留原文删掉。
    if (isCorruptBackupKey(key)) continue
    if (key === SNAPSHOT_KEY) {
      const snapshot = parseSnapshotValue(local[key])
      if (snapshot) {
        for (const category of categories) {
          const part = {}
          for (const [field, value] of Object.entries(snapshot))
            if (snapshotFieldCategory(field) === category.id) part[field] = value
          if (Object.keys(part).length) out[category.id].data.local[key] = JSON.stringify(part)
        }
        continue
      }
      // 快照解析不了：原样归设置，拼回不丢（恢复时裁剪/校验再拦）。
    }
    // 瘦包白名单外键不进束（上游混入设置/密钥也挡住）；旧包照旧划分。
    const category = slim ? slimCategoryOfKey(key) : categoryOfLocalKey(key)
    if (!category || !out[category]) continue
    out[category].data.local[key] = key === RELAY_LEDGER_KEY
      ? sanitizeRelayLedgerBackupValue(local[key]) : local[key]
  }
  const server = data.server && typeof data.server === 'object' ? data.server : {}
  if (!slim) for (const [field, value] of Object.entries(server)) {
    out[SERVER_CATEGORY[field] || 'settings'].data.server[field] = value
  }
  const indexed = data.indexed && typeof data.indexed === 'object' ? data.indexed : null
  if (indexed) {
    for (const [field, value] of Object.entries(indexed)) {
      if (slim && field !== 'attachments') continue // 主题素材不进瘦包
      const target = out[INDEXED_CATEGORY[field] || 'settings']
      if (!target) continue
      ;(target.data.indexed ||= {})[field] = value
    }
  }
  for (const [field, category] of Object.entries(EXTRA_CATEGORY)) {
    if (data[field] !== undefined) out[category].data[field] = data[field]
  }
  if (slim && Array.isArray(data.mediaIndex)) for (const c of categories) {
    const wanted = mediaReferences(out[c.id].data)
    out[c.id].data.mediaIndex = data.mediaIndex.filter(row => wanted.has(row?.hash))
  }
  // 旧包未知 data 段不丢：归设置主题，拼回时原样带回。瘦包未知段
  // 不进包（白名单，删5），roster 共享，各分类只带自身媒体索引。
  if (!slim) {
    const known = new Set(['local', 'server', 'indexed', 'storageMode', ...Object.keys(EXTRA_CATEGORY)])
    for (const [field, value] of Object.entries(data)) {
      if (!known.has(field) && value !== undefined) out.settings.data[field] = value
    }
  }
  return out
}

function mergedMediaIndex(indexLists) {
  const byHash = new Map()
  for (const list of indexLists) for (const row of list || [])
    if (row?.hash && !byHash.has(row.hash)) byHash.set(row.hash, row)
  return [...byHash.values()].sort((a,b) => a.hash.localeCompare(b.hash))
}

// 若干分类 payload → 一份整体 payload（整行恢复）。同键后者覆盖，
// 正常束内四类键互不重叠。
export function mergeCategoryPayloads(payloads) {
  const list = (payloads || []).filter(Boolean)
  if (!list.length) throw new Error('没有可恢复的分类')
  const merged = emptyCategoryPayload(list[0])
  for (const payload of list) {
    const data = payload.data || {}
    for (const [key, value] of Object.entries(data.local || {})) {
      if (isCorruptBackupKey(key)) continue // 旧束里的保留原文不恢复覆盖本机
      if (key === SNAPSHOT_KEY) {
        const incoming = parseSnapshotValue(value)
        const existing = parseSnapshotValue(merged.data.local[key])
        if (incoming && existing) { merged.data.local[key] = JSON.stringify({ ...existing, ...incoming }); continue }
        if (incoming && merged.data.local[key] !== undefined && !existing) continue // 已有不可解析原文不被部分快照盖掉
      }
      merged.data.local[key] = key === RELAY_LEDGER_KEY ? sanitizeRelayLedgerBackupValue(value) : value
    }
    Object.assign(merged.data.server, data.server || {})
    if (data.indexed) Object.assign((merged.data.indexed ||= {}), data.indexed)
    for (const [field, value] of Object.entries(data)) {
      if (field === 'mediaIndex' && data.slim === 1 && Array.isArray(value)) {
        merged.data.mediaIndex = mergedMediaIndex([merged.data.mediaIndex || [], value])
      } else if (!['local', 'server', 'indexed'].includes(field) && value !== undefined) merged.data[field] = value
    }
    if (payload.exportedAt) merged.exportedAt = payload.exportedAt
  }
  return merged
}

// 分类内容哈希：只算 data（不含 exportedAt/manifest），键序无关。
export async function categoryHash(categoryPayload) {
  return hashText(canonicalJson(categoryPayload?.data ?? null))
}

export async function gzipText(text) {
  if (typeof CompressionStream === 'undefined') throw new Error('当前环境不支持 gzip 压缩')
  const stream = new Blob([text]).stream().pipeThrough(new CompressionStream('gzip'))
  return new Uint8Array(await new Response(stream).arrayBuffer())
}
export async function gunzipText(bytes) {
  if (typeof DecompressionStream === 'undefined') throw new Error('当前环境不支持 gzip 解压')
  const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'))
  return await new Response(stream).text()
}
export function bytesToBase64(bytes) {
  // 分段 btoa（段长取 3 的倍数，段界不产生填充）：旧实现先拼整份
  // 二进制串再 btoa，大附件分类时多一份整类拷贝。
  const parts = []
  const STEP = 32766
  for (let i = 0; i < bytes.length; i += STEP) {
    const slice = bytes.subarray(i, Math.min(i + STEP, bytes.length))
    let s = ''
    for (let j = 0; j < slice.length; j += 8192) s += String.fromCharCode(...slice.subarray(j, j + 8192))
    parts.push(btoa(s))
  }
  return parts.join('')
}
export function base64ToBytes(b64) { const s = atob(b64); const out = new Uint8Array(s.length); for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i); return out }
export async function hashText(text) {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))
  return [...new Uint8Array(buf)].map(x => x.toString(16).padStart(2, '0')).join('')
}

// 每日增量计划：与上次哈希相同的分类跳过。
export function dailyIncrementPlan(categoryHashes, lastHashes = {}) {
  return BACKUP_CATEGORIES.map(c => ({ id: c.id, label: c.label, changed: categoryHashes[c.id] !== lastHashes[c.id] }))
}

const pad = n => String(n).padStart(2, '0')
export function backupDateKey(date = new Date()) {
  return date.getFullYear() + '-' + pad(date.getMonth() + 1) + '-' + pad(date.getDate())
}
// 束文件名：栖间-自动备份-每日/每周-日期-时分秒.json；手动同理。
export function bundleFileName(mode, date = new Date()) {
  const label = mode === 'weekly' ? '每周' : mode === 'manual' ? '手动' : '每日'
  const stamp = backupDateKey(date) + '-' + pad(date.getHours()) + pad(date.getMinutes()) + pad(date.getSeconds())
  return '栖间-' + (mode === 'manual' ? '手动备份' : '自动备份') + '-' + label + '-' + stamp + '.json'
}
export function bundleModeFromName(name) {
  const match = /^栖间-(?:自动备份|手动备份)-(每日|每周|手动)-/.exec(String(name || ''))
  return match ? (match[1] === '每周' ? 'weekly' : match[1] === '手动' ? 'manual' : 'daily') : ''
}
export function isAutoBackupName(name) {
  const text = String(name || '')
  return /^栖间-自动备份-(每日|每周)-/.test(text) || /^栖间-自动快照-(recent|weekly|monthly)-/.test(text)
}

// 把选中的分类 payload 打成束文件文本（每类 gzip+base64，带哈希与大小）。
export async function buildBundle({ mode, date = new Date(), categories, onProgress, slim = false }) {
  const packedParts = []
  for (const category of LEGACY_BACKUP_CATEGORIES) {
    const payload = categories?.[category.id]
    if (!payload) continue
    await yieldToMain()
    await attachBackupManifest(payload)
    const hash = await categoryHash(payload)
    let text = JSON.stringify(payload)
    const rawBytes = new TextEncoder().encode(text).length
    let gz = await gzipText(text)
    text = null // 原文串用完即放，峰值只留压缩后形态
    onProgress?.({ stage: 'pack', category: category.id, label: '正在压缩「' + category.label + '」' })
    const gzBytes = gz.length
    const data = bytesToBase64(gz)
    gz = null
    // 手工拼束 JSON：JSON.stringify(整束) 会把每类 base64 再整份复制
    // 一遍。类 id 固定、hash 为 hex、base64 字母表安全，拼出的文本
    // 与旧格式逐字段同构，parseBundle/旧恢复路径照常。
    packedParts.push(JSON.stringify(category.id) + ':{"hash":' + JSON.stringify(hash)
      + ',"rawBytes":' + rawBytes + ',"gzBytes":' + gzBytes + ',"data":"' + data + '"}')
  }
  if (!packedParts.length) throw new Error('没有可备份的分类')
  const mediaIndex = slim ? mergedMediaIndex(Object.values(categories || {}).map(c => c?.data?.mediaIndex)) : []
  const mediaBytes = mediaIndex.reduce((sum, row) => sum + (Number(row?.size) || 0), 0)
  return '{"app":"qijian","format":' + JSON.stringify(BACKUP_BUNDLE_FORMAT) + ',"version":' + BACKUP_BUNDLE_VERSION
    + (slim ? ',"slim":1,"mediaCount":' + mediaIndex.length + ',"mediaBytes":' + mediaBytes : '')
    + ',"mode":' + JSON.stringify(mode) + ',"date":' + JSON.stringify(backupDateKey(date))
    + ',"createdAt":' + JSON.stringify(date.toISOString())
    + ',"categories":{' + packedParts.join(',') + '}}'
}

export const BACKUP_BUNDLE_VERSION = BACKUP_EXPORT_CONTRACT.bundleWriteVersion
// 束版本迁移（阶段0）：无 version/0 归一为 1；未来版本返回 null，
// 调用方按不可恢复处理，绝不误解新格式。束内分类 payload 另走
// parseBackup 的迁移链。
export function migrateBundleVersion(bundle) {
  if (!bundle || typeof bundle !== 'object') return null
  const version = bundle.version === undefined || bundle.version === null ? 0 : bundle.version
  if (!Number.isInteger(version) || version < 0 || version > BACKUP_BUNDLE_VERSION) return null
  return version === BACKUP_BUNDLE_VERSION ? bundle : { ...bundle, version: BACKUP_BUNDLE_VERSION, migratedFromVersion: version }
}
export function parseBundle(text) {
  let bundle
  try { bundle = JSON.parse(String(text || '')) } catch { return null }
  if (!bundle || bundle.app !== 'qijian' || bundle.format !== BACKUP_BUNDLE_FORMAT
    || !bundle.categories || typeof bundle.categories !== 'object') return null
  return migrateBundleVersion(bundle)
}
export function isBundleText(text) { return parseBundle(text) !== null }

// 解束内一类 → 分类 payload，并核哈希（坏文件在恢复确认前就拒绝）。
export async function decodeBundleCategory(bundle, categoryId) {
  const entry = bundle?.categories?.[categoryId]
  if (!entry?.data) throw new Error('这份备份里没有「' + categoryLabel(categoryId) + '」')
  const payload = parseBackup(await gunzipText(base64ToBytes(entry.data)))
  if (payload.kind !== 'full' || Object.hasOwn(payload, 'assistant')) throw new Error('备份分类类型无效，未恢复')
  if (entry.hash && await categoryHash(payload) !== entry.hash) throw new Error('备份分类校验失败，文件可能已损坏，未恢复')
  await verifyBackupManifest(payload)
  // 核心键形状与恢复同口径（scan77 P1-4）：束内游戏/聊天等核心键
  // 损坏时恢复整份被拒，解束阶段就明示，不等恢复确认后才发现。
  validateRestoreCoreKeys(payload.data?.local && typeof payload.data.local === 'object' ? payload.data.local : {})
  return payload
}
export async function decodeBundle(bundle, categoryIds) {
  const ids = categoryIds || LEGACY_BACKUP_CATEGORIES.map(c => c.id).filter(id => bundle?.categories?.[id])
  const payloads = []
  for (const id of ids) payloads.push(await decodeBundleCategory(bundle, id))
  return payloads
}

// 束是否完整：四类都在才是整份状态；每日增量通常只有变化的分类，
// 点它只能恢复本次变化、其余分类保持现状，不能冒充完整恢复。
export function isCompleteBundleCategories(categories, slim = false) {
  const required = slim ? BACKUP_CATEGORIES : LEGACY_BACKUP_CATEGORIES
  return required.every(c => categories && Object.hasOwn(categories, c.id) && categories[c.id] != null && categories[c.id] !== 0)
}
export function bundleRestoreLabel(categories, slim = false) {
  return isCompleteBundleCategories(categories, slim) ? '全部' : '恢复本次变化'
}
// 自动备份里的完整恢复点：每周束与旧三档快照（整份 payload）。
// 每日增量不是完整恢复点，轮换时不能把最后一份完整点删掉。
export function isCompleteAutoBackupName(name) {
  const text = String(name || '')
  return /^栖间-自动备份-每周-/.test(text) || /^栖间-自动快照-(recent|weekly|monthly)-/.test(text)
}


// 保留清理：每日留 7 天、每周留 4 周、旧 monthly 快照留 31 天；
// 手动/恢复前保险永不自动删；总大小超上限从最旧自动备份删起。
// protect 里的文件（刚校验通过的新份、最后一份完整恢复点）永不进清理名单，
// 哪怕超龄或总量超上限——宁可暂时超上限，也不能删到一份可恢复的都不剩。
export function retentionPrunePlan(files, { now = Date.now(), protect = [] } = {}) {
  // 只按天数/周数清自动备份（每日7天、每周4周、旧monthly31天）；
  // 手动/保险/图片池永不自动删，也不挤压自动保留（修10）。
  // protect 里的文件（刚校验通过的新份、最后一份完整恢复点）永不删。
  const protectedNames = new Set(protect || [])
  const prune = []
  for (const f of files || []) {
    if (!isAutoBackupName(f.name) || protectedNames.has(f.name)) continue
    const age = now - (Number(f.modifiedAt) || 0)
    const weekly = /每周|-weekly-/.test(f.name)
    const monthly = /-monthly-/.test(f.name)
    const keepMs = monthly ? 31 * 864e5 : weekly ? RETENTION.weeklyKeepWeeks * 7 * 864e5 : RETENTION.dailyKeepDays * 864e5
    if (age > keepMs) prune.push(f.name)
  }
  return prune
}
export function formatBytes(n) { if (!n) return '—'; if (n < 1024) return n + 'B'; if (n < 1048576) return (n / 1024).toFixed(1) + 'KB'; return (n / 1048576).toFixed(1) + 'MB' }

// 束文件索引（表格不用每次读大文件）：[{name,date,mode,createdAt,categories:{id:gzBytes}}]
export function bundleIndexEntry(name, bundle) {
  return {
    name, date: bundle.date || '', mode: bundle.mode || bundleModeFromName(name),
    createdAt: bundle.createdAt || '',
    categories: Object.fromEntries(Object.entries(bundle.categories || {}).map(([id, entry]) => [id, Number(entry?.gzBytes) || 0])),
    slim: bundle.slim === 1,
    mediaCount: Number(bundle.mediaCount) || 0,
    mediaBytes: Number(bundle.mediaBytes) || 0,
  }
}
const validBundleIndex = value => Array.isArray(value)
  && value.every(entry => entry && typeof entry === 'object' && typeof entry.name === 'string' && entry.name)
export function readBundleIndex(storage) {
  // 索引损坏不当空：原文保留到 .corrupt-backup，返回空表供按文件重建，
  // 重建写回前 writeBundleIndex 还会再确认保留，损坏原文不被静默抹掉。
  const rawText = (() => { try { return storage?.getItem(BACKUP_PLAN_INDEX_KEY) ?? null } catch { return null } })()
  const parsed = parseStoredJson(rawText, validBundleIndex)
  if (parsed.status === 'corrupt') { preserveCorruptRaw(storage, BACKUP_PLAN_INDEX_KEY, rawText); return [] }
  return parsed.status === 'ok' ? parsed.value : []
}
export function writeBundleIndex(storage, entries) {
  // journal 禁写 + 守卫（rescan P1-4/3）：返回是否落盘，不假成功。
  const next = entries || []
  try { centralSet(storage,BACKUP_PLAN_INDEX_KEY, JSON.stringify(next),{validate:validBundleIndex}); return true }
  catch { return false /* 索引丢了可由文件重建 */ }
}

export function readBackupPlanState(storage) {
  // state 损坏 fail-closed：绝不默认 enabled:true 擅自启用自动备份；
  // 原文保留备份键，lastError 明示，等用户在备份中心重新开关。
  const rawText = (() => { try { return storage?.getItem(BACKUP_PLAN_STATE_KEY) ?? null } catch { return null } })()
  const parsed = parseStoredJson(rawText, v => !!v && typeof v === 'object' && !Array.isArray(v))
  if (parsed.status === 'corrupt') {
    preserveCorruptRaw(storage, BACKUP_PLAN_STATE_KEY, rawText)
    return { enabled: false, corrupt: true, lastDailyDate: '', lastWeeklyAt: 0, hashes: {},
      lastError: { at: 0, mode: '', message: '自动备份状态数据损坏，已暂停自动备份（原文已保留），请在备份中心确认后重新开启' },
      failureNotifiedDate: '', fingerprint: '', lastVerifiedAt: 0, lastVerifiedName: '' }
  }
  try {
    const raw = parsed.status === 'ok' ? parsed.value : {}
    // 旧自动快照开关关着的人，升级后自动备份也保持关，不擅自打开；
    // 旧开关数据损坏同样 fail-closed，不擅自打开。
    let legacyEnabled = true
    const legacyRaw = (() => { try { return storage?.getItem('qijian.autoSnapshot.v1') ?? null } catch { return null } })()
    const legacyParsed = parseStoredJson(legacyRaw, v => !!v && typeof v === 'object' && !Array.isArray(v))
    if (legacyParsed.status === 'corrupt') legacyEnabled = false
    else if (legacyParsed.status === 'ok') legacyEnabled = legacyParsed.value.enabled !== false
    return {
      enabled: raw.enabled !== undefined ? raw.enabled !== false : legacyEnabled,
      lastDailyDate: String(raw.lastDailyDate || ''),
      lastWeeklyAt: Number(raw.lastWeeklyAt) || 0,
      hashes: raw.hashes && typeof raw.hashes === 'object' ? raw.hashes : {},
      // 最近一次自动备份失败原因（备份中心明示，成功后清除）；自动失败
      // 不能只进日志装没事。
      lastError: raw.lastError && typeof raw.lastError === 'object' && raw.lastError.message
        ? { at: Number(raw.lastError.at) || 0, mode: String(raw.lastError.mode || ''), message: String(raw.lastError.message) }
        : null,
      // 自动备份失败聊天提醒的去重日：同一天只提醒一次，跨天自然重置。
      failureNotifiedDate: String(raw.failureNotifiedDate || ''),
      fingerprint: String(raw.fingerprint || ''),
      // 状态说真话（补8）：只认回读验证过的完整备份+池对账。
      lastVerifiedAt: Number(raw.lastVerifiedAt) || 0,
      lastVerifiedName: String(raw.lastVerifiedName || ''),
    }
  } catch { return { enabled: false, corrupt: true, lastDailyDate: '', lastWeeklyAt: 0, hashes: {}, lastError: null, failureNotifiedDate: '', fingerprint: '', lastVerifiedAt: 0, lastVerifiedName: '' } }
}
export function writeBackupPlanState(storage, state) {
  const { corrupt, ...rest } = state || {}
  const validState = v => !!v && typeof v === 'object' && !Array.isArray(v)
  try { centralSet(storage,BACKUP_PLAN_STATE_KEY, JSON.stringify(rest),{validate:validState}); return true }
  catch { return false /* 配额满时下次重试，返回值明示 */ }
}

// 到期判断：每周全量优先（距上次 ≥7 天或从未存过且已有每日记录/文件），
// 否则每日增量（每个自然日一次）。首次启用先存每周全量打底。
export function dueBackupMode(state, now = Date.now(), files = []) {
  if (!state?.enabled) return ''
  const weeklyFiles = (files || []).filter(f => bundleModeFromName(f.name) === 'weekly')
  const lastWeekly = Math.max(state.lastWeeklyAt || 0, ...weeklyFiles.map(f => Number(f.modifiedAt) || 0), 0)
  if (!weeklyFiles.length || !lastWeekly || now - lastWeekly >= 7 * 864e5) return 'weekly'
  if (state.lastDailyDate !== backupDateKey(new Date(now))) return 'daily'
  return ''
}

// 同名文件原生桥会先删旧再写（SystemBridge.saveBackup），新份必须避开
// 已有文件名，绝不覆盖上一份已验证恢复点；重名时加 -2/-3 后缀，
// 束模式/档位都按文件名前缀识别，不受影响。
export function uniqueBackupName(name, existingNames) {
  const taken = new Set(existingNames || [])
  if (!taken.has(name)) return name
  const stem = name.replace(/\.json$/, '')
  for (let n = 2; ; n++) {
    const candidate = stem + '-' + n + '.json'
    if (!taken.has(candidate)) return candidate
  }
}

// 列目录的严格契约：list 必须返回数组；抛错、返回 {ok:false}、null
// 都算目录状态不明。此时避重名失效，而原生同名写先删后写，照写会
// 覆盖旧恢复点——所以中止写入并报明，绝不把读失败当空目录。
export function requireBackupList(list) {
  let result
  try { result = list() } catch (error) {
    const detail = error instanceof Error ? error.message : String(error)
    throw new Error('无法确认备份目录现有文件，已中止写入，未覆盖任何旧备份' + (detail ? '（' + detail + '）' : ''), { cause: error })
  }
  if (!Array.isArray(result)) {
    const detail = result?.error ? String(result.error) : '列目录失败'
    throw new Error('无法确认备份目录现有文件，已中止写入，未覆盖任何旧备份（' + detail + '）')
  }
  return result
}

// 完整备份文件名（每周束/手动束/旧快照/整体分项）；每日增量不是。
// 注意：文件名对上只说明「有个文件」，不证明能恢复——轮换与失败
// 提醒只认下面回读验证过的。
export function isCompleteBackupName(name) {
  const text = String(name || '')
  if (text.includes('-恢复未完成保险-')) return false
  return isCompleteAutoBackupName(text) || /^栖间-手动备份-手动-/.test(text) || /^栖间-整体-/.test(text)
}

export function backupOccupancy(files, poolFiles = []) {
  // 一本账（并6）：自动/手动/保险/图片池分开报，手动与保险永不
  // 自动删、也不挤自动保留；清理只按天数/周数。
  const occupancy = { totalBytes: 0, autoBytes: 0, manualBytes: 0, insuranceBytes: 0, otherBytes: 0, poolBytes: 0, poolFiles: 0 }
  for (const file of files || []) {
    const size = Number(file?.size) || 0
    const name = String(file?.name || '')
    occupancy.totalBytes += size
    if (name.includes('恢复前保险') || name.includes('恢复未完成保险')) occupancy.insuranceBytes += size
    else if (isAutoBackupName(name)) occupancy.autoBytes += size
    else if (/^栖间-(手动备份|整体|聊天|记忆|模型|世界书|MCP)-/.test(name)) occupancy.manualBytes += size
    else occupancy.otherBytes += size
  }
  for (const file of poolFiles || []) {
    if (file?.name === '.nomedia') continue
    occupancy.poolBytes += Number(file?.size) || 0
    occupancy.poolFiles++
  }
  occupancy.totalBytes += occupancy.poolBytes
  occupancy.targetBytes = 0
  return occupancy
}

// 容量失败分类：认结构化 errorCode（桥 OOM/IO 不再误触发或漏触发
// 腾挪），文案正则仅作旧桥无 errorCode 时的兜底。
export function isCapacityFailure(result) {
  const code = String(result?.errorCode || '').toLowerCase()
  if (code) return code === 'capacity' || code === 'enospc' || code === 'no_space'
  return /空间不足|配额|quota|ENOSPC|no space|容量|超过.*上限/i.test(String(result?.error || ''))
}

// 回读验证一份完整备份：束要四类齐全且逐类解压+哈希通过，整体
// payload 要可解析、kind 为 full、完整性清单通过。
// 返回 verified / unconfirmed（无完整性清单的旧备份：能手动恢复，
// 但没校验过，不算确认能恢复）/ corrupt（读到了但坏）/ unknown
// （读不到，无法确认）。
export async function verifyCompleteBackupFile(name, read, pool) {
  if (String(name || '').includes('-恢复未完成保险-')) return 'unconfirmed'
  let back
  try { back = read(name) } catch { return 'unknown' }
  if (!back?.ok || typeof back.content !== 'string') return 'unknown'
  // 未来版本不是损坏：标 unknown 受轮换保护，降级旧版不删新版备份。
  if (backupFutureVersion(back.content)) return 'unknown'
  try {
    const bundle = parseBundle(back.content)
    if (bundle) {
      if (!isCompleteBundleCategories(bundle.categories, bundle.slim === 1)) return 'corrupt'
      const payloads = []
      for (const id of Object.keys(bundle.categories)) payloads.push(await decodeBundleCategory(bundle, id))
      // 「已验证完整恢复点」必须真能恢复（scan77 P1-4）：四类拼回
      // 后按恢复同口径验核心键，游戏存档/聊天形状损坏的束不再
      // verified，轮换不能据此删更旧的好份。
      const merged = mergeCategoryPayloads(payloads)
      validateCompleteRecoveryPayload(merged)
      if ((bundle.slim === 1 || merged.data.slim === 1) && !await verifyPoolReferences(merged.data, pool)) return 'unconfirmed'
      const required = bundle.slim === 1 ? BACKUP_CATEGORIES : LEGACY_BACKUP_CATEGORIES
      if(required.some(c=>typeof bundle.categories[c.id]?.hash!=='string'||!bundle.categories[c.id].hash.trim()))return 'unconfirmed'
      return 'verified'
    }
    const payload = parseBackup(back.content)
    if (payload.kind !== 'full' || Object.hasOwn(payload,'assistant')) return 'corrupt'
    validateCompleteRecoveryPayload(payload)
    const integrity = await verifyBackupManifest(payload)
    if (payload.data?.slim === 1 && !await verifyPoolReferences(payload.data, pool)) return 'unconfirmed'
    return integrity.verified ? 'verified' : 'unconfirmed'
  } catch { return 'corrupt' }
}

// 这份备份文本是不是无完整性清单的旧备份（列表标「未确认」用）：
// 束文件逐类哈希、带清单的 payload 都不算；解析不了的不标，恢复时
// 本就会被拒绝。
export function backupTextUnconfirmed(text) {
  const bundle=parseBundle(text)
  if(bundle)return Object.values(bundle.categories).some(entry=>typeof entry?.hash!=='string'||!entry.hash.trim())
  try { return !parseBackup(text)?.manifest } catch { return false }
}

// 目录里回读验证过的完整备份 + 无法确认/未确认/损坏的名单。按新到
// 旧逐份验，验到第一份验证过的就停（它就是要保护的恢复点，更旧
// 的可以轮换），不必每次把所有大文件读一遍。无清单旧份不算验证
// 过，不能挡住更旧的已验证份被认出来。
// 限份数/限总量：失败收尾等场景不连读全部大候选（212MB 一份连读
// 几份就是二次 OOM/长卡）；第一份永远验，超限停下并 exhausted=false
// 明示未验完，调用方按「没确认到」保守处理（不删、文案明说）。
export const VERIFY_SCAN_LIMITS = { maxCandidates: 3, maxTotalBytes: 768 * 1024 * 1024 }
export async function verifiedCompleteBackups(files, read, { maxCandidates = Infinity, maxTotalBytes = Infinity, pool } = {}) {
  const verified = [], unknown = [], unconfirmed = [], corrupt = []
  const candidates = (files || []).filter(file => isCompleteBackupName(file?.name))
    .sort((a, b) => (Number(b.modifiedAt) || 0) - (Number(a.modifiedAt) || 0) || String(b.name).localeCompare(String(a.name)))
  let checked = 0, checkedBytes = 0, exhausted = true
  for (const file of candidates) {
    const size = Number(file.size) || 0
    if (checked > 0 && (checked >= maxCandidates || checkedBytes + size > maxTotalBytes)) {
      exhausted = false
      break
    }
    checked++
    checkedBytes += size
    const status = await verifyCompleteBackupFile(file.name, read, pool)
    if (status === 'verified') { verified.push(file.name); break }
    if (status === 'unknown') unknown.push(file.name)
    if (status === 'unconfirmed') unconfirmed.push(file.name)
    if (status === 'corrupt') corrupt.push(file.name)
  }
  return { verified, unknown, unconfirmed, corrupt, checked, exhausted }
}

export function insuranceFiles(files) {
  return (files || []).filter(file => /恢复前保险|恢复未完成保险/.test(file.name))
    .sort((a,b) => (Number(b.modifiedAt)||0)-(Number(a.modifiedAt)||0) || String(b.name).localeCompare(String(a.name)))
}
export async function verifiedInsurancePrune(files, read, pool, keep = 3) {
  const insurance = insuranceFiles(files)
  const protectedScopes = new Set()
  const prune = []
  for (const [i, file] of insurance.entries()) {
    let back
    try { back = read(file.name) } catch { continue }
    if (!back?.ok || typeof back.content !== 'string' || await verifyCompleteBackupFile(file.name, () => back, pool) !== 'verified') continue
    const scope = (parseBundle(back.content)?.slim === 1 || (() => {
      try { return parseBackup(back.content).data?.slim === 1 } catch { return false }
    })()) ? 'slim' : 'legacy'
    if (i >= keep && protectedScopes.has(scope)) prune.push(file.name)
    else protectedScopes.add(scope)
  }
  return prune
}

// 轮换/腾挪候选保护：未来版本备份降级旧版绝不删（读不懂不等于
// 没用，升级回去还要靠它）；读不了的候选同样不删——确认不了
// 它是什么就不动它，宁可暂时多留一份。
export function pruneCandidateProtected(name, read, {preserveLegacy=false}={}) {
  let back
  try { back = read(name) } catch { return true }
  if (!back?.ok || typeof back.content !== 'string') return true
  if(backupFutureVersion(back.content)>0)return true
  if(preserveLegacy){
    const bundle=parseBundle(back.content)
    if(bundle)return bundle.slim!==1
    try{return parseBackup(back.content).data?.slim!==1}catch{return true}
  }
  return false
}

// 手动分项/整体备份落盘：先异名写入（避开已有文件，绝不同名覆盖旧份），
// 再读回校验内容一致且可解析；失败清本次残文件、旧份一份不动、报明原因。
// 只回读不够：同名覆盖后再发现坏了，旧份已经没了，所以异名在先。
export async function saveVerifiedBackupFile({ name, content, list, save, read, remove, validate }) { // content 可为瘦束或分项 payload
  const existingNames = new Set(requireBackupList(list).map(file => file.name))
  const target = uniqueBackupName(name, existingNames)
  let attempted = target
  try {
    const result = save(target, content)
    if (!result?.ok) {
      if (result?.collision || result?.errorCode === 'collision' || result?.cleanupHandled) attempted = ''
      const failure = new Error(result?.error || '备份写入失败')
      if (result?.errorCode) failure.errorCode = result.errorCode
      throw failure
    }
    attempted = result.name || target
    const back = read(attempted)
    if (!back?.ok || back.content !== content) {
      const failure = new Error('备份读回校验失败' + (back?.error ? '：' + back.error : ''))
      if (back?.errorCode) failure.errorCode = back.errorCode
      throw failure
    }
    // 读回一致不等于能恢复：核心键形状按恢复口径验（scan77 P1-4），
    // 坏核心键的新份清掉、不冒充恢复点，旧份不动。
    const bundleBack = parseBundle(back.content)
    if (bundleBack) {
      for (const id of Object.keys(bundleBack.categories)) await decodeBundleCategory(bundleBack, id)
    } else {
      const parsedBack = parseBackup(back.content)
      validateRestoreCoreKeys(parsedBack.data?.local && typeof parsedBack.data.local === 'object' ? parsedBack.data.local : {})
    }
    if (validate) await validate(back.content)
    return attempted
  } catch (error) {
    if (attempted&&!existingNames.has(attempted)) { try { remove(attempted) } catch { /* 残文件清理失败不掩盖原错误 */ } }
    const reason = error instanceof Error ? error.message : String(error)
    const failure = new Error(reason + '；旧备份未动', { cause: error })
    if (error?.errorCode) failure.errorCode = error.errorCode
    throw failure
  }
}

// 自动备份失败提醒文案（顾惟 2026-12-19 定，咪咪复核后收紧）：当天
// 最终没成功才提醒一次，重试不逐次报。只有回读验证过能恢复的旧份
// 才说「还在」，不把「有文件」说成「能恢复」。三态分开说，不压成
// 一句：unknown=文件还在但这次没读回验成；unconfirmed=无清单未确认
// （可手动试恢复）；corrupt=读到了但确坏/截断。detail 来自
// verifiedCompleteBackups 的限额扫描，未验完明示。
export function backupFailureNotice(files, verifiedNames, detail = {}) {
  const verified = new Set(verifiedNames || [])
  const hasVerified = (files || []).some(file => verified.has(file?.name) && isCompleteBackupName(file?.name))
  if (hasVerified) return '今天没备份成功，上一份有效备份还在。'
  const clauses = []
  if (detail.unknown?.length)
    clauses.push('旧备份文件还在，但这次没能读回验成，不能确认它能恢复')
  if (detail.unconfirmed?.length)
    clauses.push('旧备份没有完整性清单、未确认能恢复（可以手动试恢复）')
  if (detail.corrupt?.length)
    clauses.push('旧完整备份读到了但已损坏或截断、校验不过')
  if (!clauses.length)
    return '今天没备份成功，而且现在没有一份确认能恢复的旧备份。'
  let notice = '今天没备份成功。' + clauses.join('；') + '，现在没有一份确认能恢复的旧备份，旧文件未清理。'
  if (detail.exhausted === false) notice += '还有更旧的备份这次没验完。'
  return notice
}

// 跑一次自动备份：生成 → 写入新文件 → 回读校验（内容一致+束可解析+
// 分类哈希）→ 校验通过才记状态并轮换清理旧份。顺序铁律：新份校验
// 通过前不删任何旧备份（旧实现先按保留规则清理，全部超龄时会在新份
// 写失败前把恢复点删光）。写入/回读/空间失败：清掉本次残文件、旧恢复
// 点原样保留、原因记进状态供备份中心明示并向上抛。deps 与
// autoSnapshot 同形状。
// Automatic and manual bundle runs share one in-process lock.
export async function runBackupPlan(options) {
  const storage = options.storage
  const release = beginBackupOperation(storage)
  if (!release) return { skipped: 'busy', saved: [], pruned: [] }
  try { return await runBackupPlanOnce(options) }
  finally { release() }
}
// 状态落盘失败的会话内备忘（scan77 P2）：配额满时 lastDailyDate/
// hashes/fingerprint 写不进，旧实现每次检查都重跑全量收集+哈希、
// 失败提醒也重复发。备忘只在本进程内叠加到期判断（enabled 仍认
// 落盘值，用户关开关立即生效），落盘成功即清；重启后靠周全量
// 文件时间兜底到期，不重复跑周全量。
const pendingRunStates = new WeakMap()
async function runBackupPlanOnce({ people, storage, now = Date.now(), available, list, save, read, remove, build, forceMode = '', onProgress, validate, fingerprint, pool }) {
  const persistedState = readBackupPlanState(storage)
  const pendingState = storage && typeof storage === 'object' ? pendingRunStates.get(storage) : null
  const state = pendingState && !persistedState.corrupt
    ? { ...persistedState, lastDailyDate: pendingState.lastDailyDate, lastWeeklyAt: pendingState.lastWeeklyAt,
        hashes: pendingState.hashes, fingerprint: pendingState.fingerprint,
        lastError: pendingState.lastError, failureNotifiedDate: pendingState.failureNotifiedDate }
    : persistedState
  const saveRunState = () => {
    const latest = readBackupPlanState(storage)
    if (latest.corrupt) return false
    const saved = writeBackupPlanState(storage, { ...state, enabled: latest.enabled })
    if (storage && typeof storage === 'object') {
      if (saved) pendingRunStates.delete(storage)
      else pendingRunStates.set(storage, { ...state })
    }
    return saved
  }
  if (!state.enabled && !forceMode) return { skipped: 'disabled', saved: [], pruned: [] }
  if (!available()) return { skipped: 'unavailable', saved: [], pruned: [] }
  const date = new Date(now)
  let existing
  try {
    existing = requireBackupList(list)
  } catch (error) {
    // 目录状态不明就不覆盖：不写、不删。按状态判断本来到期才记失败
    // 并提醒（文案不声称旧份能恢复——目录都读不到，无从确认）。
    const dueMode = forceMode || dueBackupMode(state, now, [])
    if (dueMode === 'daily' || dueMode === 'weekly') {
      state.lastError = { at: now, mode: dueMode, message: error.message }
      let notice = ''
      const today = backupDateKey(date)
      if (state.failureNotifiedDate !== today) {
        state.failureNotifiedDate = today
        notice = backupFailureNotice([], [])
      }
      saveRunState()
      if (notice) error.notice = notice
    }
    throw error
  }
  let mode = forceMode || dueBackupMode(state, now, existing)
  if (!mode) return { skipped: 'not-due', saved: [], pruned: [] }
  const existingNames = new Set(existing.map(file => file.name))
  let attemptedName = '', verifiedNew = null, freedBeforeVerification=0
  try {
    // Incremental backup must have a real, verified complete recovery point.
    // File names/timestamps and old state alone do not establish recoverability.
    if(mode==='daily'){
      const base=await verifiedCompleteBackups(existing,read,{...VERIFY_SCAN_LIMITS,pool})
      if(!base.verified.length)mode='weekly'
    }
    // 无图片池的旧备份可用指纹提前跳过。瘦包必须先核验并补齐图片池；
    // 文字指纹不证明外部池文件仍在。先取指纹，覆盖收集期间的变化。
    let currentFingerprint = ''
    if ((mode === 'daily' || mode === 'weekly') && typeof fingerprint === 'function') {
      // 周全量也收集前取指纹：备份期间的变化不进指纹，次日不会误跳过。
      try { currentFingerprint = String(await fingerprint() || '') } catch { currentFingerprint = '' }
      if (mode === 'daily' && !pool && currentFingerprint && state.fingerprint && currentFingerprint === state.fingerprint
        && Object.keys(state.hashes || {}).length) {
        state.lastDailyDate = backupDateKey(date)
        state.lastError=null
        const stateSaved = saveRunState()
        return { skipped: 'unchanged-fingerprint', mode, saved: [], pruned: [],
          ...(stateSaved ? {} : { warning: '数据无变化，但备份状态未能保存（本会话内已备忘，不会重复全量检查）' }) }
      }
    }
    onProgress?.({ stage: 'collect', percent: 10, label: '正在整理数据…' })
    let full = await build('full', people)
    if (validate) validate(full)
    // 当前数据核心键已损坏时新备份恢复必被拒（scan77 P1-4）：写
    // 文件前就明示失败，旧恢复点一份不动，不产出假 verified 新份
    // 再靠轮换删旧份。
    validateCompleteRecoveryPayload(full)
    // 图片池增量同步在写束之前：池写失败整轮中止、旧备份不动，
    // 已写入的池文件下次续跑跳过。mediaIndex 随包走供恢复对账。
    let poolResult = null
    if (full?.data?.slim === 1) {
      poolResult = await syncSlimPayloadMedia(full, pool, {
        storage, attachManifest: false,
        onProgress: info => onProgress?.({ ...info, percent: 15 }),
      })
    }
    let split = splitFullPayload(full)
    full = null // 切分后整份 payload 引用放掉，打包峰值不叠两份
    const hashes = {}
    for (const [i, c] of BACKUP_CATEGORIES.entries()) {
      onProgress?.({ stage: 'hash', percent: 20 + i * 5, label: '正在核对「' + c.label + '」有没有变化…' })
      await yieldToMain()
      hashes[c.id] = await categoryHash(split[c.id])
    }
    let selected = split
    if (mode === 'daily') {
      const changed = dailyIncrementPlan(hashes, state.hashes).filter(item => item.changed).map(item => item.id)
      if (!changed.length) {
        // 无变化不存新份，也不动旧份清理：现有恢复点仍代表当前数据。
        state.lastDailyDate = backupDateKey(date)
        state.lastError=null
        state.fingerprint = currentFingerprint
        const stateSaved = saveRunState()
        return { skipped: 'unchanged', mode, saved: [], pruned: [],
          ...(stateSaved ? {} : { warning: '数据无变化，但备份状态未能保存（本会话内已备忘，不会重复全量检查）' }) }
      }
      selected = Object.fromEntries(changed.map(id => [id, split[id]]))
    }
    const packIds = Object.keys(selected)
    let content = await buildBundle({ mode, date, categories: selected, slim: !!poolResult, onProgress: info => onProgress?.({ ...info, percent: 45 + Math.round(30 * (packIds.indexOf(info.category) + 1) / Math.max(1, packIds.length)) }) })
    selected = null; split = null // 束文本已成，分类 payload 引用放掉再过桥
    const name = uniqueBackupName(bundleFileName(mode, date), existingNames)
    attemptedName = name
    onProgress?.({ stage: 'save', percent: 85, label: '正在写入备份文件…' })
    let result = save(name, content)
    if (!result?.ok) {
      if(result?.cleanupHandled)attemptedName=''
      if(result?.collision||result?.errorCode==='collision'){attemptedName='';const e=new Error(result.error||'备份文件同名冲突，未覆盖旧文件');e.errorCode='collision';throw e}
      // 34：总量贴近 500MB 上限时轮换原本只在写成功后跑，写不进去就
      // 永远轮换不了。失败后只腾已超 7 天保留期的每日增量（不是完整
      // 恢复点，完整/手动/保险一份不动）再重试一次；仍失败把新份大小、
      // 现有总量与原生原因一并报明，不再只剩一句「写入失败」。
      const capacityFailure=isCapacityFailure(result)
      // 验证前腾挪收窄（scan77 P2）：只删已被更新的已验证完整恢复
      // 点取代的过期增量——完整点之后的变化不在被删增量里，删了
      // 不丢恢复能力。没有已验证完整点、或增量比完整点新，一律
      // 不删，宁可本次备份失败明示，也不拿未验证的新份换旧数据。
      let verifiedCompleteAt = 0
      if (capacityFailure) {
        try {
          const base = await verifiedCompleteBackups(existing, read, {...VERIFY_SCAN_LIMITS,pool})
          if (base.verified.length)
            verifiedCompleteAt = Number(existing.find(file => file.name === base.verified[0])?.modifiedAt) || 0
        } catch { verifiedCompleteAt = 0 }
      }
      const expiredDaily = existing.filter(file => capacityFailure&&verifiedCompleteAt>0
        &&/^栖间-自动备份-每日-/.test(file.name)
        && now - (Number(file.modifiedAt) || 0) > RETENTION.dailyKeepDays * 864e5
        && (Number(file.modifiedAt) || 0) < verifiedCompleteAt)
      let freed = 0
      for (const file of expiredDaily) {
        if (pruneCandidateProtected(file.name, read, {preserveLegacy:!!poolResult})) continue
        if (remove(file.name)) {freed += Number(file.size) || 0;freedBeforeVerification++}
      }
      if (freed > 0) { attemptedName=name; result = save(name, content) }
      if (!result?.ok) {
        if(result?.collision||result?.errorCode==='collision'||result?.cleanupHandled)attemptedName=''
        const total = existing.reduce((s, f) => s + (Number(f.size) || 0), 0)
        const failure = new Error('备份写入失败（新份约 ' + formatBytes(content.length)
          + '，本机备份共 ' + formatBytes(total)
          + (freed ? '，已腾过期增量 ' + formatBytes(freed) + ' 后重试仍失败' : '')
          + '）：' + (result?.error || '原生层未给出原因'))
        if (result?.errorCode) failure.errorCode = result.errorCode
        throw failure
      }
    }
    const actualName = result.name || name
    attemptedName = actualName
    const back = read(actualName)
    if (!back?.ok || back.content !== content) {
      const failure = new Error('备份读回校验失败' + (back?.error ? '：' + back.error : ''))
      if (back?.errorCode) failure.errorCode = back.errorCode
      throw failure
    }
    content = null // 读回一致后原串放掉，校验/轮换只留读回那份
    let bundle = parseBundle(back.content)
    if (!bundle) throw new Error('备份读回校验失败')
    onProgress?.({ stage: 'verify', percent: 95, label: '正在校验备份…' })
    for (const id of Object.keys(bundle.categories)) { await yieldToMain(); await decodeBundleCategory(bundle, id) }
    const bundleCategoryIds = Object.keys(bundle.categories)
    const bundleComplete = isCompleteBundleCategories(bundle.categories, bundle.slim === 1)
    const newIndexEntry = bundleIndexEntry(actualName, bundle)
    bundle = null; back.content = '' // 校验完放掉束与读回串，轮换扫描旧份时不叠峰值
    verifiedNew={mode,saved:[actualName],pruned:[],categories:bundleCategoryIds,
      ...(poolResult ? { pool: { added: poolResult.added, skipped: poolResult.skipped, totalFiles: poolResult.totalFiles, totalBytes: poolResult.totalBytes } } : {})}
    if (bundleComplete) {
      state.lastVerifiedAt = now
      state.lastVerifiedName = actualName
    }
    // —— 到这里新份已验证可恢复，才允许记状态与轮换旧份 ——
    // 手动备份不更新增量基线/到期记录：手动文件被删后每日增量不能缺底。
    if (mode === 'weekly') state.lastWeeklyAt = now
    if (mode === 'daily' || mode === 'weekly') {
      state.lastDailyDate = backupDateKey(date)
      state.hashes = hashes
      state.lastError = null
      // Never substitute a post-collection fingerprint for the actual collected data.
      state.fingerprint = currentFingerprint
      if(!saveRunState())return {...verifiedNew,warning:"新备份已校验，备份状态未能保存，本次不轮换旧份"}
    } else {
      // 手动完整备份更新「已验证」状态，但不更新增量基线/到期记录。
      state.lastError = null
      if(!saveRunState())return {...verifiedNew,warning:"新备份已校验，备份状态未能保存，本次不轮换旧份"}
    }
    let index = readBundleIndex(storage).filter(entry => entry.name !== actualName)
    index.push(newIndexEntry)
    if(!writeBundleIndex(storage,index))return {...verifiedNew,warning:"新备份已校验，索引未能保存，本次不轮换旧份"}
    const pruned = verifiedNew.pruned
    // 轮换只认回读验证过的完整恢复点：保护刚验证的新份；新份不是
    // 完整恢复点（每日增量）时，保护最新一份验证过的旧全量，无法
    // 确认（读不到）的全量也不删；一份验证过的都没有时所有全量都
    // 不删——坏的更新文件不能按时间把旧的好份挤掉。目录读不到则
    // 整轮不清理，新份已验证照常算成功。
    let after = null
    try { after = requireBackupList(list) } catch { after = null }
    if (after) {
      const actualComplete = bundleComplete
      const protect = [actualName]
      let verifiedNames = actualComplete ? [actualName] : []
      if (!actualComplete) {
        const { verified, unknown, unconfirmed } = await verifiedCompleteBackups(after.filter(file => file.name !== actualName), read, {...VERIFY_SCAN_LIMITS,pool})
        verifiedNames = verified
        // 无清单旧份保留手动恢复入口、不被轮换删，但不拿它当删其他
        // 全量的依据：已验证份照样保护，提醒也只认已验证份。
        protect.push(...unknown, ...unconfirmed)
        if (verified.length) protect.push(verified[0])
        else protect.push(...after.filter(file => isCompleteAutoBackupName(file.name)).map(file => file.name))
      }
      for (const pruneName of retentionPrunePlan(after, { now, protect, verifiedNames })) {
        if (pruneCandidateProtected(pruneName, read, {preserveLegacy:!!poolResult})) continue
        if (remove(pruneName)) pruned.push(pruneName)
      }
    }
    if (pruned.length) index = index.filter(entry => !pruned.includes(entry.name))
    if(!writeBundleIndex(storage,index))return {...verifiedNew,warning:'备份已校验，索引更新未成功，可从文件重新索引'}
    onProgress?.({ stage: 'done', percent: 100, label: '备份完成' })
    return { ...verifiedNew, pruned }
  } catch (error) {
    // Once fully verified, housekeeping must never delete the new recovery point.
    if(verifiedNew)return {...verifiedNew,warning:'备份已写入并校验，后续索引或轮换未完整结束：'+String(error?.message||error)}
    // 失败收尾：本次残文件清掉（不能冒充恢复点、也不能让到期判断
    // 误以为已存），旧备份一份不动，原因明示。
    let cleanupNote = ''
    if (attemptedName && !existingNames.has(attemptedName)) {
      try { if (!remove(attemptedName) && requireBackupList(list).some(file => file.name === attemptedName)) cleanupNote = '；本次未校验通过的文件未能删除：' + attemptedName }
      catch { cleanupNote = '；本次未校验通过的文件未能删除：' + attemptedName }
    }
    const reason = error instanceof Error ? error.message : String(error)
    const message = reason + (freedBeforeVerification?'；旧完整备份未清理，但已腾出 '+freedBeforeVerification+' 份已被完整恢复点取代的过期每日增量':'；旧备份文件已保留，未清理任何旧备份') + cleanupNote
    let notice = ''
    if (mode === 'daily' || mode === 'weekly') {
      state.lastError = { at: now, mode, message }
      // 聊天提醒同一天只发一次：重试失败不刷屏，跨天可再提醒。
      const today = backupDateKey(date)
      if (state.failureNotifiedDate !== today) {
        state.failureNotifiedDate = today
        // 提醒只认回读验证过的旧份；目录读不到/只有坏文件都如实说。
        try {
          const files = requireBackupList(list)
          // 失败收尾限份数/限总量：不连读全部大候选，未验完明示。
          const scan = await verifiedCompleteBackups(files, read, {...VERIFY_SCAN_LIMITS,pool})
          notice = backupFailureNotice(files, scan.verified, scan)
        } catch { notice = backupFailureNotice([], []) }
      }
      saveRunState()
    }
    const failure = new Error(message, { cause: error })
    if (error?.errorCode) failure.errorCode = error.errorCode
    if (notice) failure.notice = notice
    throw failure
  }
}
