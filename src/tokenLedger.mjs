// Token 累计账（226）：按 助手 + 渠道 + 模型 只增累计。
// 每条用量记录带稳定 id 入账，seen 集合幂等：重试、重新生成把原用量
// 挪进 mediaUsage、备份恢复重扫存量，都不会双加。账本存本机
// ai-home.tokenLedger.v1，随整体备份走（ai-home.* 白名单），恢复后
// seen 与消息同源，不重复折算；新机无账本时存量一次性折算补齐历史。
import { usageSite } from './usageLedger.mjs'
import { parseStoredJson, preserveCorruptRaw } from './corruptBackup.mjs'
import { isRestoreCommittedAwaitingReload, isRestoreWriteGateActive, leftoverRestoreJournal, restoreCommittedError } from './restoreWriteGate.mjs'
import { recordError } from './safeMode.mjs'
import {centralSet,centralAssertNoLeftover} from './centralWriteGate.mjs'

export const TOKEN_LEDGER_KEY = 'ai-home.tokenLedger.v1'
export const TOKEN_LEDGER_CHANGED = 'qijian:token-ledger'

const text = v => typeof v === 'string' ? v.trim() : ''
const count = v => Number.isFinite(Number(v)) && Number(v) > 0 ? Number(v) : 0
const unknownChannel = '未记录来源'

// 记录 id 只存哈希：大库几万条 seen 也不至于撑爆 localStorage。
// cyrb53（53 位）足够：3 万条 seen 约 0.4MB，碰撞概率可忽略；
// 碰撞后果仅一条用量漏计。
export function ledgerRecordHash(id) {
  const str = String(id)
  const cyrb = seed => {
    let h1 = 0xdeadbeef ^ seed, h2 = 0x41c6ce57 ^ seed
    for (let i = 0; i < str.length; i++) {
      const ch = str.charCodeAt(i)
      h1 = Math.imul(h1 ^ ch, 2654435761)
      h2 = Math.imul(h2 ^ ch, 1597334677)
    }
    h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909)
    h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909)
    return (h2 >>> 0).toString(36) + (h1 >>> 0).toString(36)
  }
  return cyrb(0)
}

// 一条 usage（可含 rounds）拆成逐轮入账条目。渠道口径与 usageRows 一致：
// vendor 名优先，其次站点 host，订阅单独标记，都没有记「未记录来源」。
export function ledgerEntriesFromUsage(assistantId, usage, baseId, vendors = []) {
  if (!usage || typeof usage !== 'object') return []
  const vendorNames = vendors instanceof Map ? vendors : new Map((vendors || []).map(v => [v.id, v.name]))
  const rounds = Array.isArray(usage.rounds) && usage.rounds.length ? usage.rounds : [usage]
  const entries = []
  rounds.forEach((round, index) => {
    if (!round || typeof round !== 'object') return
    const model = text(round.model) || text(usage.model) || '未标记模型'
    const vendorId = text(round.vendorId)
    const site = usageSite(round.site ? 'https://' + round.site : round.endpoint)
    const vendor = (text(round.vendor) !== unknownChannel ? text(round.vendor) : '') || vendorNames.get(vendorId) || site
    const subscription = round.subscription === true
    const identified = !!(vendorId || vendor || site)
    const channelKey = identified ? (vendorId || JSON.stringify([vendor, site])) : ''
    const promptTokens = count(round.promptTokens)
    const completionTokens = count(round.completionTokens)
    entries.push({
      id: baseId + '#' + index,
      assistantId,
      channelKey,
      channel: vendor || unknownChannel,
      site: subscription ? '' : site,
      subscription,
      identified,
      model,
      promptTokens,
      completionTokens,
      cachedTokens: Math.min(promptTokens, Math.max(count(round.cachedTokens), count(round.cacheReadTokens))),
      reasoningTokens: count(round.reasoningTokens),
      at: text(round.at || usage.at),
    })
  })
  return entries
}

// 用量对象的稳定基 id：新记录生成时就带 ledgerId；agent 记录两处副本
// （聊天消息 + 运行记录）靠 ledgerRunId 对齐；存量消息退回消息键。
export function usageBaseId(usage, fallback) {
  // 重新生成挪走的存量原用量，ledgerId 直接写原消息键，与折算口径对齐。
  if (text(usage?.ledgerId)) return text(usage.ledgerId).startsWith('msg:') ? text(usage.ledgerId) : 'u:' + text(usage.ledgerId)
  if (text(usage?.ledgerRunId)) return 'run:' + text(usage.ledgerRunId)
  return fallback
}

// 分支各版用量：编辑开新版会继承同一份 usage（没真生成），
// 无 ledgerId 的存量用量靠内容判重，编辑不虚增一笔；真重生成
// 的新用量内容不同（或带新 ledgerId）照常逐版入账。
function versionUsages(message) {
  const versions = Array.isArray(message.versions) && message.versions.length
    ? message.versions : [message]
  const seenBare = new Set()
  const out = []
  versions.forEach((version, versionIndex) => {
    if (!version?.usage) return
    if (!text(version.usage.ledgerId) && !text(version.usage.ledgerRunId)) {
      const key = JSON.stringify(version.usage)
      if (seenBare.has(key)) return
      seenBare.add(key)
    }
    out.push({ usage: version.usage, versionIndex })
  })
  return out
}

export function ledgerEntriesFromConversations(assistantId, conversations, vendors = []) {
  const vendorNames = vendors instanceof Map ? vendors : new Map((vendors || []).map(v => [v.id, v.name]))
  const entries = []
  for (const conversation of conversations || []) {
    const messages = conversation?.messages || []
    messages.forEach((message, index) => {
      if (message?.role !== 'assistant') return
      const fallback = 'msg:' + assistantId + ':' + (conversation.id || '') + ':' + (message.id || index)
      // 分支版本：每版生成都真实花了钱，逐版入账对账；顶层是当前版
      // 镜像不重复计。无 ledgerId 的存量第 1 版沿用旧 fallback 防双计。
      for (const { usage, versionIndex } of versionUsages(message))
        entries.push(...ledgerEntriesFromUsage(assistantId, usage,
          usageBaseId(usage, versionIndex ? fallback + ':v' + versionIndex : fallback), vendorNames))
    })
  }
  return entries
}

// mediaUsage 是追加型列表：存量无 id 时用下标作 id（只追加不重排，稳定）；
// 新记录在 recordMediaUsage 时就写入 ledgerId。
export function ledgerEntriesFromMedia(assistantId, rows, vendors = []) {
  const vendorNames = vendors instanceof Map ? vendors : new Map((vendors || []).map(v => [v.id, v.name]))
  const entries = []
  ;(rows || []).forEach((row, index) => {
    const usage = row?.usage
    if (!usage) return
    entries.push(...ledgerEntriesFromUsage(assistantId, usage,
      usageBaseId(usage, 'media:' + assistantId + ':' + index), vendorNames))
  })
  return entries
}

export function emptyTokenLedger() {
  return { version: 1, migratedAt: '', rows: {}, seen: [], seenCutoffDay: 0 }
}
// seen 有界（P2）：条目编码 hash@epochDay，超上限淘汰最旧日期
// 的一批并记 seenCutoffDay；折算重扫时 cutoff 日及更早的条目
// 视为已入账跳过，不因淘汰重扫双加。无日期条目不淘汰（无法
// 证明已过 cutoff）。代价：cutoff 后才出现的更早日期新记录
// （如恢复旧备份但账本没跟来）会漏计，整包备份账本同源不受影响。
export const TOKEN_LEDGER_SEEN_MAX = 30000
const seenHashOf = entry => String(entry).split('@')[0]
const seenDayOf = entry => { const d = Number(String(entry).split('@')[1]); return Number.isFinite(d) && d > 0 ? d : 0 }
const entryDayOf = entry => { const t = Date.parse(entry?.at || ''); return Number.isFinite(t) ? Math.floor(t / 86400000) : 0 }
export function pruneTokenLedgerSeen(ledger, max = TOKEN_LEDGER_SEEN_MAX) {
  if (!ledger || !Array.isArray(ledger.seen) || ledger.seen.length <= max) return 0
  const dated = ledger.seen.filter(e => seenDayOf(e) > 0)
    .sort((a, b) => seenDayOf(a) - seenDayOf(b))
  const dropCount = Math.min(dated.length, ledger.seen.length - Math.floor(max * 0.8))
  if (dropCount <= 0) return 0
  const drop = new Set(dated.slice(0, dropCount))
  ledger.seenCutoffDay = Math.max(ledger.seenCutoffDay || 0, seenDayOf(dated[dropCount - 1]))
  ledger.seen = ledger.seen.filter(e => !drop.has(e))
  return dropCount
}
const seenMapOf = ledger => new Map((ledger.seen || []).map(e => [seenHashOf(e), e]))

// 31 卡顿修复：账本内存缓存 + 写合并。旧实现每条用量都全量
// JSON.parse + stringify + localStorage 同步写盘（大库账本数百 KB），
// agent/辅助请求连发时反复占主线程。现入账只改内存，1.2s 内合并
// 一次写盘；切后台/关页面立即 flush。万一被杀进程丢了这 1.2s，
// 用量本体还在聊天/media/agent 记录里，存量折算会补回来，不丢账。
const ledgerCache = new WeakMap()
let flushHooked = false

function cacheFor(storage) {
  if (!storage || (typeof storage !== 'object' && typeof storage !== 'function')) return null
  let cache = ledgerCache.get(storage)
  if (!cache) {
    cache = { raw: undefined, ledger: null, dirty: false, timer: null }
    ledgerCache.set(storage, cache)
  }
  return cache
}

function hookFlushOnHide() {
  if (flushHooked || typeof window === 'undefined') return
  flushHooked = true
  const flushAll = () => { try { flushTokenLedger(globalThis.localStorage) } catch { /* ignore */ } }
  window.addEventListener('pagehide', flushAll)
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') flushAll() })
}

const validLedgerShape = raw => !!raw && typeof raw === 'object' && !Array.isArray(raw) &&
  raw.version === 1 && raw.rows && typeof raw.rows === 'object' && !Array.isArray(raw.rows) &&
  Array.isArray(raw.seen)

export function loadTokenLedger(storage) {
  const cache = cacheFor(storage)
  const rawText = (() => { try { return storage?.getItem(TOKEN_LEDGER_KEY) ?? null } catch { return null } })()
  if (cache?.ledger && (cache.dirty || cache.raw === rawText)) return cache.ledger
  const parsed = parseStoredJson(rawText, validLedgerShape)
  let ledger
  if (parsed.status === 'corrupt') {
    // 账本损坏绝不当空账覆盖：保留原文备份键，标记 corrupt 禁止写回，
    // 页面明示。用量本体还在聊天/media 里，人工处理后可重新折算。
    const backupKey = preserveCorruptRaw(storage, TOKEN_LEDGER_KEY, rawText)
    ledger = { ...emptyTokenLedger(), corrupt: true, corruptBackupKey: backupKey }
  } else if (parsed.status === 'empty') {
    ledger = emptyTokenLedger()
  } else {
    const raw = parsed.value
    ledger = {
      version: 1,
      migratedAt: text(raw.migratedAt),
      rows: raw.rows,
      seen: raw.seen.filter(s => typeof s === 'string'),
      seenCutoffDay: Number.isFinite(raw.seenCutoffDay) ? raw.seenCutoffDay : 0,
    }
  }
  if (cache) { cache.raw = rawText; cache.ledger = ledger; cache.dirty = false }
  return ledger
}

export function saveTokenLedger(storage, ledger) {
  // 恢复已提交等刷新窗口：本页账本是恢复前状态，直写会拼代，拒绝明示。
  if (isRestoreCommittedAwaitingReload()) throw restoreCommittedError('Token 账本写入')
  // 残留 journal 期间账本不落盘拼代（凭证/账本类同口径）。
  centralAssertNoLeftover(storage, 'Token 账本写入')
  // 损坏状态禁止写回：账本本身标 corrupt，或盘上原文已损坏，都不许
  // 用空账/新账覆盖原文（原文已另存备份键）。
  if (ledger?.corrupt) throw Error('Token 账本数据损坏，已保留原文并暂停写入')
  let current = null
  try { current = storage?.getItem(TOKEN_LEDGER_KEY) ?? null } catch { /* 读不到不拦正常写 */ }
  if (current && parseStoredJson(current, validLedgerShape).status === 'corrupt') {
    preserveCorruptRaw(storage, TOKEN_LEDGER_KEY, current)
    throw Error('Token 账本数据损坏，已保留原文并暂停写入')
  }
  pruneTokenLedgerSeen(ledger)
  const rawText = JSON.stringify(ledger)
  centralSet(storage,TOKEN_LEDGER_KEY, rawText)
  const cache = cacheFor(storage)
  if (cache) {
    cache.raw = rawText; cache.ledger = ledger; cache.dirty = false
    if (cache.timer) { clearTimeout(cache.timer); cache.timer = null }
  }
}

export function flushTokenLedger(storage) {
  const cache = cacheFor(storage)
  if (!cache?.dirty || !cache.ledger) return false
  // 恢复写闸：脏缓存是恢复前账本，闸内不落盘覆盖恢复结果；
  // 保留 dirty 排队重试，恢复失败回滚后照常落，恢复成功刷新后
  // 缓存随页面重建、账本以恢复值为准。
  if (isRestoreWriteGateActive()) { scheduleLedgerFlush(storage); return false }
  // 残留 journal：保留 dirty 不落盘、不起重试循环；journal 清除
  // （重做恢复/确认放弃）后下一次入账/flush 把累计账一并写下，
  // 只增账本不丢数也不拼代。
  if (leftoverRestoreJournal(storage)) return false
  // 闸释放到 reload 窗口（P1）：恢复已提交，排队 flush 落盘会把
  // 恢复前账本写回拼代。丢弃脏缓存并明示进诊断，不静默。
  if (isRestoreCommittedAwaitingReload()) {
    cache.dirty = false; cache.ledger = null; cache.raw = undefined
    try { recordError(storage, restoreCommittedError('Token 账本排队写入（已丢弃恢复前账本）'), { source: '存储落盘' }) } catch { /* 诊断写不进不掩盖 */ }
    return false
  }
  saveTokenLedger(storage, cache.ledger)
  return true
}

function scheduleLedgerFlush(storage) {
  const cache = cacheFor(storage)
  if (!cache) { return }
  cache.dirty = true
  hookFlushOnHide()
  if (cache.timer) return
  cache.timer = setTimeout(() => {
    cache.timer = null
    if (isRestoreWriteGateActive()) { scheduleLedgerFlush(storage); return }
    try { flushTokenLedger(storage) } catch { /* 写不下时折算可补 */ }
  }, 1200)
}

// 纯函数入账：只增不减，已见 id 跳过。返回实际新增条数。
export function ingestTokenEntries(ledger, entries, sharedSeen) {
  const seen = sharedSeen || seenMapOf(ledger)
  let added = 0
  for (const entry of entries || []) {
    if (!entry?.id || !entry.assistantId) continue
    const hash = ledgerRecordHash(entry.id)
    if (seen.has(hash)) continue
    const day = entryDayOf(entry)
    // 已淘汰区间：cutoff 日及更早视为此前已入账，不重扫双加。
    if (day && ledger.seenCutoffDay && day <= ledger.seenCutoffDay) continue
    seen.set(hash, day ? hash + '@' + day : hash)
    added++
    const key = JSON.stringify([entry.assistantId, entry.channelKey, entry.model, entry.subscription])
    let row = ledger.rows[key]
    if (!row) {
      row = ledger.rows[key] = {
        assistantId: entry.assistantId, channelKey: entry.channelKey, channel: entry.channel,
        model: entry.model, subscription: entry.subscription, identified: entry.identified,
        sites: [], calls: 0, promptTokens: 0, completionTokens: 0, cachedTokens: 0,
        reasoningTokens: 0, totalTokens: 0, lastAt: '',
      }
    }
    // 渠道显示名跟最新一条走（供应商改名后账面跟上），旧名不另开行。
    if (entry.at >= row.lastAt && entry.channel !== unknownChannel) row.channel = entry.channel
    if (entry.site && !row.sites.includes(entry.site)) row.sites.push(entry.site)
    row.calls++
    row.promptTokens += entry.promptTokens
    row.completionTokens += entry.completionTokens
    row.cachedTokens += entry.cachedTokens
    row.reasoningTokens += entry.reasoningTokens
    row.totalTokens += entry.promptTokens + entry.completionTokens
    if (entry.at > row.lastAt) row.lastAt = entry.at
  }
  if (added && !sharedSeen) { ledger.seen = [...seen.values()]; pruneTokenLedgerSeen(ledger) }
  return added
}

function dispatchLedgerChanged(assistantId) {
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent(TOKEN_LEDGER_CHANGED, { detail: assistantId }))
  }
}

// 用量出现即入账（聊天完成 / media / agent 收尾共用）。失败不抛：
// 账本写不下时存量折算还能从消息里补回来，不能拖垮回复本身。
export function recordTokenLedgerUsage(storage, assistantId, usage, fallbackId = '') {
  try {
    if (!storage || !assistantId || !usage) return 0
    const baseId = usageBaseId(usage, fallbackId || 'u:' + crypto.randomUUID())
    const entries = ledgerEntriesFromUsage(assistantId, usage, baseId)
    if (!entries.length) return 0
    const ledger = loadTokenLedger(storage)
    if (ledger.corrupt) return 0
    const added = ingestTokenEntries(ledger, entries)
    if (added) {
      scheduleLedgerFlush(storage)
      dispatchLedgerChanged(assistantId)
    }
    return added
  } catch { return 0 }
}

// 存量折算：扫全部助手会话 + media + agent 运行记录，幂等入账。
// 首次折算记 migratedAt；之后每次打开 Token 页仍重扫对账（seen 挡重复），
// 只恢复聊天分类、账本比消息旧这类错位也能补齐，不丢历史。
export function foldTokenLedgerStock(storage, { conversationsByAssistant = {}, mediaByAssistant = {}, agentMessagesByAssistant = {}, vendors = [], notify = true } = {}) {
  const ledger = loadTokenLedger(storage)
  if (ledger.corrupt) return { ledger, added: 0, corrupt: true }
  const seen = seenMapOf(ledger)
  let added = 0
  const assistants = new Set([
    ...Object.keys(conversationsByAssistant),
    ...Object.keys(mediaByAssistant),
    ...Object.keys(agentMessagesByAssistant),
  ])
  for (const assistantId of assistants) {
    added += ingestTokenEntries(ledger,
      ledgerEntriesFromConversations(assistantId, conversationsByAssistant[assistantId], vendors), seen)
    added += ingestTokenEntries(ledger,
      ledgerEntriesFromMedia(assistantId, mediaByAssistant[assistantId], vendors), seen)
    for (const message of agentMessagesByAssistant[assistantId] || []) {
      if (!message?.usage) continue
      added += ingestTokenEntries(ledger, ledgerEntriesFromUsage(assistantId, message.usage,
        usageBaseId(message.usage, 'run:' + (message.runId || 'unknown')), vendors), seen)
    }
  }
  if (added) ledger.seen = [...seen.values()]
  const pruned = pruneTokenLedgerSeen(ledger)
  const firstMigration = !ledger.migratedAt
  if (firstMigration) ledger.migratedAt = new Date().toISOString()
  // 31：无新增不写盘。旧实现每次打开 Token 页都全量 stringify +
  // 同步写数百 KB，哪怕一条没加。
  if (added || firstMigration || pruned) saveTokenLedger(storage, ledger)
  if (added && notify) dispatchLedgerChanged('')
  return { ledger, added }
}

// 分片异步折算（31）：页面先用缓存账本渲染，折算在后台每 2000 条
// 消息让一次主线程，点进 Token 页不再同步冻结数百毫秒。
export async function foldTokenLedgerStockAsync(storage, sources = {}, yieldFn) {
  const { conversationsByAssistant = {}, mediaByAssistant = {}, agentMessagesByAssistant = {}, vendors = [], notify = true } = sources
  const give = yieldFn || (() => new Promise(resolve => setTimeout(resolve, 0)))
  const ledger = loadTokenLedger(storage)
  if (ledger.corrupt) return { ledger, added: 0, corrupt: true }
  const seen = seenMapOf(ledger)
  const vendorNames = vendors instanceof Map ? vendors : new Map((vendors || []).map(v => [v.id, v.name]))
  let added = 0
  let scanned = 0
  const assistants = new Set([
    ...Object.keys(conversationsByAssistant),
    ...Object.keys(mediaByAssistant),
    ...Object.keys(agentMessagesByAssistant),
  ])
  for (const assistantId of assistants) {
    for (const conversation of conversationsByAssistant[assistantId] || []) {
      const messages = conversation?.messages || []
      for (let index = 0; index < messages.length; index++) {
        const message = messages[index]
        if (message?.role === 'assistant') {
          const fallback = 'msg:' + assistantId + ':' + (conversation.id || '') + ':' + (message.id || index)
          for (const { usage, versionIndex } of versionUsages(message))
            added += ingestTokenEntries(ledger, ledgerEntriesFromUsage(assistantId, usage,
              usageBaseId(usage, versionIndex ? fallback + ':v' + versionIndex : fallback), vendorNames), seen)
        }
        if (++scanned % 2000 === 0) await give()
      }
    }
    added += ingestTokenEntries(ledger,
      ledgerEntriesFromMedia(assistantId, mediaByAssistant[assistantId], vendorNames), seen)
    for (const message of agentMessagesByAssistant[assistantId] || []) {
      if (!message?.usage) continue
      added += ingestTokenEntries(ledger, ledgerEntriesFromUsage(assistantId, message.usage,
        usageBaseId(message.usage, 'run:' + (message.runId || 'unknown')), vendorNames), seen)
    }
    await give()
  }
  if (added) ledger.seen = [...seen.values()]
  const pruned = pruneTokenLedgerSeen(ledger)
  const firstMigration = !ledger.migratedAt
  if (firstMigration) ledger.migratedAt = new Date().toISOString()
  if (added || firstMigration || pruned) saveTokenLedger(storage, ledger)
  if (added && notify) dispatchLedgerChanged('')
  return { ledger, added }
}

export function tokenLedgerRows(ledger, assistantId) {
  return Object.values(ledger?.rows || {})
    .filter(row => !assistantId || row.assistantId === assistantId)
    .sort((a, b) => b.totalTokens - a.totalTokens || b.calls - a.calls)
}
