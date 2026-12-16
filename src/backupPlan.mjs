// 备份新机制（181）：每周全量压缩 + 每日分类增量 + 保留上限 + 表格。
// 分类：聊天 / 记忆 / 设置主题 / 世界书工具。没变化的分类不存（哈希比对）。
//
// 数据不另起炉灶：一份现有 buildBackupPayload('full') 整体 payload 按键
// 切成四类，每类仍是 kind:'full' 的子集 payload，走原 applyRestore 路径
// （只写提供的键；indexed/server 段按类裁剪）。四类拼回 = 原整体 payload，
// 往返无损（tests/backup-plan.test.mjs 验证）。
// 落盘仍是下载/栖间/ 下的 .json（原生桥只认 .json 文本）：束文件
// {format:'qijian-backup-bundle', categories:{chat:{hash,rawBytes,gzBytes,
// data:base64(gzip(JSON))}}}。旧三档快照 .json 不动，照常兼容恢复。
import { BACKUP_KINDS } from './backups.mjs'
import { attachBackupManifest, canonicalJson } from './backupManifest.mjs'

export const BACKUP_CATEGORIES = [
  { id: 'chat', label: '聊天', kinds: ['chat'] },
  { id: 'memory', label: '记忆', kinds: ['memory'] },
  { id: 'settings', label: '设置主题', kinds: ['models'] },
  { id: 'world', label: '世界书工具', kinds: ['world', 'mcp'] },
]
export const BACKUP_BUNDLE_FORMAT = 'qijian-backup-bundle'
export const BACKUP_PLAN_STATE_KEY = 'qijian.backupPlan.v1'
export const BACKUP_PLAN_INDEX_KEY = 'qijian.backupPlan.index.v1'
// 保留：每日 7 天、每周 4 周（最多一个月）；文件夹总上限 500MB，
// 超限只从最旧的自动备份删起，手动/恢复前保险永不自动删。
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
export function categoryOfLocalKey(key) {
  const text = String(key || '')
  if (inKind(text, CHAT) || text.startsWith('ai-home.companionCircle.') || text === 'ai-home.chatNotebook.v1'
    || text === 'ai-home.drawer.conversationPins' || text === 'ai-home.chatDrafts') return 'chat'
  if (inKind(text, MEMORY) || text.startsWith('ai-home.memory')
    || text.startsWith('ai-home.fixedMemory')) return 'memory'
  if (inKind(text, WORLD) || inKind(text, MCP) || text.startsWith('ai-home.skills.')
    || text.startsWith('ai-home.toolPolicies.') || text.startsWith('ai-home.toolMount.')
    || text === 'ai-home.chatPool' || text === 'ai-home.toolCalls.v1') return 'world'
  return 'settings'
}
const SERVER_CATEGORY = { attachments: 'chat', memory: 'memory', keys: 'settings', records: 'settings', mcp: 'world' }
const INDEXED_CATEGORY = { attachments: 'chat', customAssets: 'settings' }
const EXTRA_CATEGORY = { dreaming: 'memory', memoryTombstones: 'memory', emotionStates: 'memory' }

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
  const out = Object.fromEntries(BACKUP_CATEGORIES.map(c => [c.id, emptyCategoryPayload(payload)]))
  const data = payload.data
  if (data.storageMode !== undefined) for (const c of BACKUP_CATEGORIES) out[c.id].data.storageMode = data.storageMode
  const local = data.local && typeof data.local === 'object' ? data.local : {}
  for (const key of Object.keys(local).sort()) out[categoryOfLocalKey(key)].data.local[key] = local[key]
  const server = data.server && typeof data.server === 'object' ? data.server : {}
  for (const [field, value] of Object.entries(server)) {
    out[SERVER_CATEGORY[field] || 'settings'].data.server[field] = value
  }
  const indexed = data.indexed && typeof data.indexed === 'object' ? data.indexed : null
  if (indexed) {
    for (const [field, value] of Object.entries(indexed)) {
      const target = out[INDEXED_CATEGORY[field] || 'settings']
      ;(target.data.indexed ||= {})[field] = value
    }
  }
  for (const [field, category] of Object.entries(EXTRA_CATEGORY)) {
    if (data[field] !== undefined) out[category].data[field] = data[field]
  }
  // 未知 data 段不丢：归设置主题，拼回时原样带回。
  const known = new Set(['local', 'server', 'indexed', 'storageMode', ...Object.keys(EXTRA_CATEGORY)])
  for (const [field, value] of Object.entries(data)) {
    if (!known.has(field) && value !== undefined) out.settings.data[field] = value
  }
  return out
}

// 若干分类 payload → 一份整体 payload（整行恢复）。同键后者覆盖，
// 正常束内四类键互不重叠。
export function mergeCategoryPayloads(payloads) {
  const list = (payloads || []).filter(Boolean)
  if (!list.length) throw new Error('没有可恢复的分类')
  const merged = emptyCategoryPayload(list[0])
  for (const payload of list) {
    const data = payload.data || {}
    Object.assign(merged.data.local, data.local || {})
    Object.assign(merged.data.server, data.server || {})
    if (data.indexed) Object.assign((merged.data.indexed ||= {}), data.indexed)
    for (const [field, value] of Object.entries(data)) {
      if (!['local', 'server', 'indexed'].includes(field) && value !== undefined) merged.data[field] = value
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
export function bytesToBase64(bytes) { let s = ''; for (let i = 0; i < bytes.length; i += 8192) s += String.fromCharCode(...bytes.subarray(i, i + 8192)); return btoa(s) }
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
export async function buildBundle({ mode, date = new Date(), categories, onProgress }) {
  const packed = {}
  for (const category of BACKUP_CATEGORIES) {
    const payload = categories?.[category.id]
    if (!payload) continue
    await attachBackupManifest(payload)
    const text = JSON.stringify(payload)
    const gz = await gzipText(text)
    onProgress?.({ stage: 'pack', category: category.id, label: '正在压缩「' + category.label + '」' })
    packed[category.id] = {
      hash: await categoryHash(payload),
      rawBytes: new TextEncoder().encode(text).length,
      gzBytes: gz.length,
      data: bytesToBase64(gz),
    }
  }
  if (!Object.keys(packed).length) throw new Error('没有可备份的分类')
  return JSON.stringify({
    app: 'qijian', format: BACKUP_BUNDLE_FORMAT, version: 1,
    mode, date: backupDateKey(date), createdAt: date.toISOString(), categories: packed,
  })
}

export function parseBundle(text) {
  let bundle
  try { bundle = JSON.parse(String(text || '')) } catch { return null }
  if (!bundle || bundle.app !== 'qijian' || bundle.format !== BACKUP_BUNDLE_FORMAT
    || !bundle.categories || typeof bundle.categories !== 'object') return null
  return bundle
}
export function isBundleText(text) { return parseBundle(text) !== null }

// 解束内一类 → 分类 payload，并核哈希（坏文件在恢复确认前就拒绝）。
export async function decodeBundleCategory(bundle, categoryId) {
  const entry = bundle?.categories?.[categoryId]
  if (!entry?.data) throw new Error('这份备份里没有「' + (BACKUP_CATEGORIES.find(c => c.id === categoryId)?.label || categoryId) + '」')
  const payload = JSON.parse(await gunzipText(base64ToBytes(entry.data)))
  if (entry.hash && await categoryHash(payload) !== entry.hash) throw new Error('备份分类校验失败，文件可能已损坏，未恢复')
  return payload
}
export async function decodeBundle(bundle, categoryIds) {
  const ids = categoryIds || BACKUP_CATEGORIES.map(c => c.id).filter(id => bundle?.categories?.[id])
  const payloads = []
  for (const id of ids) payloads.push(await decodeBundleCategory(bundle, id))
  return payloads
}

// 保留清理：每日留 7 天、每周留 4 周、旧 monthly 快照留 31 天；
// 手动/恢复前保险永不自动删；总大小超上限从最旧自动备份删起。
export function retentionPrunePlan(files, { now = Date.now(), maxTotalBytes = RETENTION.maxTotalBytes } = {}) {
  const auto = (files || []).filter(f => isAutoBackupName(f.name))
  const prune = new Set()
  for (const f of auto) {
    const age = now - (Number(f.modifiedAt) || 0)
    const weekly = /每周|-weekly-/.test(f.name)
    const monthly = /-monthly-/.test(f.name)
    const keepMs = monthly ? 31 * 864e5 : weekly ? RETENTION.weeklyKeepWeeks * 7 * 864e5 : RETENTION.dailyKeepDays * 864e5
    if (age > keepMs) prune.add(f.name)
  }
  let total = (files || []).reduce((s, f) => s + (Number(f.size) || 0), 0)
  for (const f of auto) if (prune.has(f.name)) total -= Number(f.size) || 0
  const oldest = [...auto].sort((a, b) => (a.modifiedAt || 0) - (b.modifiedAt || 0))
  for (const f of oldest) {
    if (total <= maxTotalBytes) break
    if (!prune.has(f.name)) { prune.add(f.name); total -= Number(f.size) || 0 }
  }
  return [...prune]
}
export function formatBytes(n) { if (!n) return '—'; if (n < 1024) return n + 'B'; if (n < 1048576) return (n / 1024).toFixed(1) + 'KB'; return (n / 1048576).toFixed(1) + 'MB' }

// 表格行：日期 × 分类大小。entries: [{date,category,size,...}]
export function backupTableRows(entries) {
  const byDate = new Map()
  for (const e of entries || []) { if (!byDate.has(e.date)) byDate.set(e.date, { date: e.date, cells: {}, total: 0 }); const r = byDate.get(e.date); r.cells[e.category] = (r.cells[e.category] || 0) + (e.size || 0); r.total += e.size || 0 }
  return [...byDate.values()].sort((a, b) => b.date.localeCompare(a.date))
}

// 束文件索引（表格不用每次读大文件）：[{name,date,mode,createdAt,categories:{id:gzBytes}}]
export function bundleIndexEntry(name, bundle) {
  return {
    name, date: bundle.date || '', mode: bundle.mode || bundleModeFromName(name),
    createdAt: bundle.createdAt || '',
    categories: Object.fromEntries(Object.entries(bundle.categories || {}).map(([id, entry]) => [id, Number(entry?.gzBytes) || 0])),
  }
}
export function readBundleIndex(storage) {
  try { const raw = JSON.parse(storage?.getItem(BACKUP_PLAN_INDEX_KEY) || '[]'); return Array.isArray(raw) ? raw : [] } catch { return [] }
}
export function writeBundleIndex(storage, entries) {
  try { storage?.setItem(BACKUP_PLAN_INDEX_KEY, JSON.stringify(entries || [])) } catch { /* 索引丢了可由文件重建 */ }
}

export function readBackupPlanState(storage) {
  try {
    const raw = JSON.parse(storage?.getItem(BACKUP_PLAN_STATE_KEY) || '{}')
    // 旧自动快照开关关着的人，升级后自动备份也保持关，不擅自打开。
    let legacyEnabled = true
    try { legacyEnabled = JSON.parse(storage?.getItem('qijian.autoSnapshot.v1') || '{}').enabled !== false } catch { /* 忽略 */ }
    return {
      enabled: raw.enabled !== undefined ? raw.enabled !== false : legacyEnabled,
      lastDailyDate: String(raw.lastDailyDate || ''),
      lastWeeklyAt: Number(raw.lastWeeklyAt) || 0,
      hashes: raw.hashes && typeof raw.hashes === 'object' ? raw.hashes : {},
    }
  } catch { return { enabled: true, lastDailyDate: '', lastWeeklyAt: 0, hashes: {} } }
}
export function writeBackupPlanState(storage, state) {
  try { storage?.setItem(BACKUP_PLAN_STATE_KEY, JSON.stringify(state)) } catch { /* 配额满时下次重试 */ }
}

// 到期判断：每周全量优先（距上次 ≥7 天或从未存过且已有每日记录/文件），
// 否则每日增量（每个自然日一次）。首次启用先存每周全量打底。
export function dueBackupMode(state, now = Date.now(), files = []) {
  if (!state?.enabled) return ''
  const weeklyFiles = (files || []).filter(f => bundleModeFromName(f.name) === 'weekly')
  const lastWeekly = Math.max(state.lastWeeklyAt || 0, ...weeklyFiles.map(f => Number(f.modifiedAt) || 0), 0)
  if (!lastWeekly || now - lastWeekly >= 7 * 864e5) return 'weekly'
  if (state.lastDailyDate !== backupDateKey(new Date(now))) return 'daily'
  return ''
}

// 跑一次自动备份：到期才存，逐份读回校验（束可解析+分类哈希），
// 成功才记状态；随后按保留规则清理。deps 与 autoSnapshot 同形状。
export async function runBackupPlan({ people, storage, now = Date.now(), available, list, save, read, remove, build, forceMode = '', onProgress, lightVerify = false, validate }) {
  const state = readBackupPlanState(storage)
  if (!state.enabled && !forceMode) return { skipped: 'disabled', saved: [], pruned: [] }
  if (!available()) return { skipped: 'unavailable', saved: [], pruned: [] }
  const existing = list()
  const pruned = []
  for (const name of retentionPrunePlan(existing, { now })) if (remove(name)) pruned.push(name)
  const mode = forceMode || dueBackupMode(state, now, existing)
  if (!mode) return { skipped: 'not-due', saved: [], pruned }
  const date = new Date(now)
  onProgress?.({ stage: 'collect', percent: 10, label: '正在整理数据…' })
  const full = await build('full', people)
  if (validate) validate(full)
  const split = splitFullPayload(full)
  const hashes = {}
  for (const [i, c] of BACKUP_CATEGORIES.entries()) {
    onProgress?.({ stage: 'hash', percent: 20 + i * 5, label: '正在核对「' + c.label + '」有没有变化…' })
    hashes[c.id] = await categoryHash(split[c.id])
  }
  let selected = split
  if (mode === 'daily') {
    const changed = dailyIncrementPlan(hashes, state.hashes).filter(item => item.changed).map(item => item.id)
    if (!changed.length) {
      state.lastDailyDate = backupDateKey(date)
      writeBackupPlanState(storage, state)
      return { skipped: 'unchanged', mode, saved: [], pruned }
    }
    selected = Object.fromEntries(changed.map(id => [id, split[id]]))
  }
  const packIds = Object.keys(selected)
  const content = await buildBundle({ mode, date, categories: selected, onProgress: info => onProgress?.({ ...info, percent: 45 + Math.round(30 * (packIds.indexOf(info.category) + 1) / Math.max(1, packIds.length)) }) })
  const name = bundleFileName(mode, date)
  onProgress?.({ stage: 'save', percent: 85, label: '正在写入备份文件…' })
  const result = save(name, content)
  if (!result?.ok) throw new Error(result?.error || '备份写入失败')
  const actualName = result.name || name
  const back = read(actualName)
  if (!back?.ok || back.content !== content) throw new Error('备份读回校验失败')
  const bundle = parseBundle(back.content)
  if (!bundle) throw new Error('备份读回校验失败')
  onProgress?.({ stage: 'verify', percent: 95, label: '正在校验备份…' })
  // 轻校验（更新前）：读回内容一致 + 每类带哈希即可，不逐类解压大库。
  if (lightVerify) {
    for (const entry of Object.values(bundle.categories)) if (!entry?.hash || !entry?.data) throw new Error('备份读回校验失败')
  } else {
    for (const id of Object.keys(bundle.categories)) await decodeBundleCategory(bundle, id)
  }
  // 手动备份不更新增量基线/到期记录：手动文件被删后每日增量不能缺底。
  if (mode === 'weekly') state.lastWeeklyAt = now
  if (mode === 'daily' || mode === 'weekly') {
    state.lastDailyDate = backupDateKey(date)
    state.hashes = hashes
    writeBackupPlanState(storage, state)
  }
  const index = readBundleIndex(storage).filter(entry => entry.name !== actualName)
  index.push(bundleIndexEntry(actualName, bundle))
  writeBundleIndex(storage, index)
  for (const pruneName of retentionPrunePlan(list(), { now })) if (remove(pruneName)) pruned.push(pruneName)
  onProgress?.({ stage: 'done', percent: 100, label: '备份完成' })
  return { mode, saved: [actualName], pruned, categories: Object.keys(bundle.categories) }
}
