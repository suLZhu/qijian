// Token 累计账（226）：按 助手 + 渠道 + 模型 只增累计。
// 每条用量记录带稳定 id 入账，seen 集合幂等：重试、重新生成把原用量
// 挪进 mediaUsage、备份恢复重扫存量，都不会双加。账本存本机
// ai-home.tokenLedger.v1，随整体备份走（ai-home.* 白名单），恢复后
// seen 与消息同源，不重复折算；新机无账本时存量一次性折算补齐历史。
import { usageSite } from './usageLedger.mjs'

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
  const vendorNames = new Map((vendors || []).map(v => [v.id, v.name]))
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

export function ledgerEntriesFromConversations(assistantId, conversations, vendors = []) {
  const entries = []
  for (const conversation of conversations || []) {
    const messages = conversation?.messages || []
    messages.forEach((message, index) => {
      if (message?.role !== 'assistant' || !message.usage) return
      const fallback = 'msg:' + assistantId + ':' + (conversation.id || '') + ':' + (message.id || index)
      entries.push(...ledgerEntriesFromUsage(assistantId, message.usage,
        usageBaseId(message.usage, fallback), vendors))
    })
  }
  return entries
}

// mediaUsage 是追加型列表：存量无 id 时用下标作 id（只追加不重排，稳定）；
// 新记录在 recordMediaUsage 时就写入 ledgerId。
export function ledgerEntriesFromMedia(assistantId, rows, vendors = []) {
  const entries = []
  ;(rows || []).forEach((row, index) => {
    const usage = row?.usage
    if (!usage) return
    entries.push(...ledgerEntriesFromUsage(assistantId, usage,
      usageBaseId(usage, 'media:' + assistantId + ':' + index), vendors))
  })
  return entries
}

export function emptyTokenLedger() {
  return { version: 1, migratedAt: '', rows: {}, seen: [] }
}

export function loadTokenLedger(storage) {
  try {
    const raw = JSON.parse(storage?.getItem(TOKEN_LEDGER_KEY) || 'null')
    if (!raw || typeof raw !== 'object' || raw.version !== 1) return emptyTokenLedger()
    return {
      version: 1,
      migratedAt: text(raw.migratedAt),
      rows: raw.rows && typeof raw.rows === 'object' ? raw.rows : {},
      seen: Array.isArray(raw.seen) ? raw.seen.filter(s => typeof s === 'string') : [],
    }
  } catch { return emptyTokenLedger() }
}

export function saveTokenLedger(storage, ledger) {
  storage?.setItem(TOKEN_LEDGER_KEY, JSON.stringify(ledger))
}

// 纯函数入账：只增不减，已见 id 跳过。返回实际新增条数。
export function ingestTokenEntries(ledger, entries) {
  const seen = new Set(ledger.seen)
  let added = 0
  for (const entry of entries || []) {
    if (!entry?.id || !entry.assistantId) continue
    const hash = ledgerRecordHash(entry.id)
    if (seen.has(hash)) continue
    seen.add(hash)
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
  if (added) ledger.seen = [...seen]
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
    const added = ingestTokenEntries(ledger, entries)
    if (added) {
      saveTokenLedger(storage, ledger)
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
  let added = 0
  const assistants = new Set([
    ...Object.keys(conversationsByAssistant),
    ...Object.keys(mediaByAssistant),
    ...Object.keys(agentMessagesByAssistant),
  ])
  for (const assistantId of assistants) {
    added += ingestTokenEntries(ledger,
      ledgerEntriesFromConversations(assistantId, conversationsByAssistant[assistantId], vendors))
    added += ingestTokenEntries(ledger,
      ledgerEntriesFromMedia(assistantId, mediaByAssistant[assistantId], vendors))
    for (const message of agentMessagesByAssistant[assistantId] || []) {
      if (!message?.usage) continue
      added += ingestTokenEntries(ledger, ledgerEntriesFromUsage(assistantId, message.usage,
        usageBaseId(message.usage, 'run:' + (message.runId || 'unknown')), vendors))
    }
  }
  if (!ledger.migratedAt) ledger.migratedAt = new Date().toISOString()
  saveTokenLedger(storage, ledger)
  if (added && notify) dispatchLedgerChanged('')
  return { ledger, added }
}

export function tokenLedgerRows(ledger, assistantId) {
  return Object.values(ledger?.rows || {})
    .filter(row => !assistantId || row.assistantId === assistantId)
    .sort((a, b) => b.totalTokens - a.totalTokens || b.calls - a.calls)
}
