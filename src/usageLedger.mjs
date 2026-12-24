import { recordTokenLedgerUsage } from './tokenLedger.mjs'
import { parseStoredJson, preserveCorruptRaw } from './corruptBackup.mjs'
import { ordinaryRestoreWriteError } from './restoreWriteGate.mjs'

// Keep only a site name, never the URL path, query, auth info or keys.
export function usageSite(endpoint) {
  try {
    const url = new URL(endpoint)
    return /^https?:$/.test(url.protocol) ? url.host : ''
  } catch { return '' }
}

// A routed response is authoritative only when it identifies a submitted node.
// Never attribute a missing route header to the chat's default model or group.
export function requestUsageSource(headers, { routed, routes = [], direct, vendors = [] }) {
  if (!routed) return { model: direct.model, vendorId: direct.vendorId || '', vendor: direct.vendor || '',
    site: direct.subscription ? '' : usageSite(direct.endpoint), subscription: !!direct.subscription }
  const used = headers.get('X-Route-Used')
  const route = used && routes.find(r => r.routeId === used)
  if (!route) return { model: '', vendorId: '', vendor: '', site: '', subscription: false }
  const subscription = route.source === 'subscription'
  return {
    model: route.model,
    vendorId: route.vendorId || 'route:' + route.routeId,
    vendor: vendors.find(v => v.id === route.vendorId)?.name || route.label,
    site: subscription ? '' : usageSite(route.chatUrl) || usageSite(route.endpoint),
    subscription,
  }
}

const text = v => typeof v === 'string' ? v.trim() : ''
const count = v => Number.isFinite(Number(v)) ? Math.max(0, Number(v)) : 0
const unknown = '未记录来源'

export function usageRows(conversations, vendors = []) {
  const rows = new Map(), seenRuns = new Set()
  const vendorNames = new Map(vendors.map(v => [v.id, v.name]))
  for (const conversation of conversations || []) {
    for (const message of conversation.messages || []) {
      if (message.role !== 'assistant' || !message.usage) continue
      const usage = message.usage
      if (usage.ledgerRunId) {
        if (seenRuns.has(usage.ledgerRunId)) continue
        seenRuns.add(usage.ledgerRunId)
      }
      const rounds = Array.isArray(usage.rounds) && usage.rounds.length ? usage.rounds : [usage]
      for (const round of rounds) {
        if (!round || typeof round !== 'object') continue
        const model = text(round.model) || '未标记模型'
        const vendorId = text(round.vendorId)
        const site = usageSite(round.site ? 'https://' + round.site : round.endpoint)
        const vendor = (text(round.vendor) !== unknown ? text(round.vendor) : '') || vendorNames.get(vendorId) || site
        const subscription = round.subscription === true
        const identified = !!(vendorId || vendor || site)
        const source = !identified ? '' : vendorId || JSON.stringify([vendor, site])
        // Keep the existing pricing key for records that already had a vendor ID.
        const key = source ? JSON.stringify([source, model, subscription]) : JSON.stringify(['', model, subscription])
        const at = text(round.at || usage.at || message.at)
        let row = rows.get(key)
        if (!row) {
          row = { key, source, model, vendor: vendor || unknown, subscription, identified, sites: new Set(), calls: 0,
            tokens: 0, promptTokens: 0, completionTokens: 0, cachedTokens: 0, lastAt: '' }
          rows.set(key, row)
        }
        if (site && !subscription) row.sites.add(site)
        if (vendor && (at >= row.lastAt || row.vendor === unknown)) row.vendor = vendor
        row.calls++
        const input = count(round.promptTokens), output = count(round.completionTokens)
        const cache = Math.min(input, Math.max(count(round.cachedTokens), count(round.cacheReadTokens)))
        row.tokens += input + output
        row.promptTokens += input
        row.completionTokens += output
        row.cachedTokens += cache
        if (at > row.lastAt) row.lastAt = at
      }
    }
  }
  return [...rows.values()].sort((a, b) => b.lastAt.localeCompare(a.lastAt)).map(row=>({...row,sites:[...row.sites]}))
}

export function groupUsageRows(rows) {
  const groups = new Map()
  for (const row of rows) {
    const key = JSON.stringify([row.source, row.subscription])
    let group = groups.get(key)
    if (!group) {
      group = { key, vendor: row.vendor, subscription: row.subscription, identified: row.identified, rows: [] }
      groups.set(key, group)
    }
    group.rows.push(row)
  }
  return [...groups.values()].sort((a,b)=>Number(b.identified)-Number(a.identified))
}

// 栖间调用记录（中转账本本地标签）直接复用 usage 真实字段：逐轮展开
// mediaUsage，保留入/出/缓存 Token 的「未提供」（null）与真实 0 的区别，
// 不经余额监控、不编费用。同一 ledgerId/ledgerRunId 只算一次。
export function usageCallRows(mediaByAssistant, vendors = []) {
  const vendorNames = new Map((vendors || []).map(v => [v.id, v.name]))
  const nullableCount = v => v === null || v === undefined || v === '' || !Number.isFinite(Number(v)) ? null : Math.max(0, Number(v))
  const rows = [], seen = new Set()
  const entries = mediaByAssistant && typeof mediaByAssistant === 'object' && !Array.isArray(mediaByAssistant)
    ? Object.entries(mediaByAssistant) : []
  for (const [assistantId, list] of entries) {
    ;(Array.isArray(list) ? list : []).forEach((entry, entryIndex) => {
      const usage = entry?.usage && typeof entry.usage === 'object' ? entry.usage : entry
      if (!usage || typeof usage !== 'object') return
      const baseId = text(usage.ledgerId) ? 'u:' + text(usage.ledgerId)
        : text(usage.ledgerRunId) ? 'run:' + text(usage.ledgerRunId)
        : 'media:' + assistantId + ':' + entryIndex
      if (seen.has(baseId)) return
      seen.add(baseId)
      const rounds = Array.isArray(usage.rounds) && usage.rounds.length ? usage.rounds : [usage]
      rounds.forEach((round, index) => {
        if (!round || typeof round !== 'object') return
        const vendorId = text(round.vendorId)
        const site = usageSite(round.site ? 'https://' + round.site : round.endpoint)
        const vendorName = (text(round.vendor) !== unknown ? text(round.vendor) : '') || vendorNames.get(vendorId) || site
        const promptTokens = nullableCount(round.promptTokens)
        const cacheRaw = nullableCount(round.cachedTokens) ?? nullableCount(round.cacheReadTokens)
        rows.push({
          id: baseId + '#' + index,
          at: text(round.at || usage.at || entry?.at),
          kind: text(round.kind || usage.kind) || 'chat',
          assistantId,
          vendorId,
          vendorName,
          site: round.subscription === true ? '' : site,
          model: text(round.model) || text(usage.model),
          responseModel: text(round.responseModel || round.upstreamModel) || null,
          promptTokens,
          completionTokens: nullableCount(round.completionTokens),
          cacheTokens: cacheRaw === null ? null : (promptTokens === null ? cacheRaw : Math.min(promptTokens, cacheRaw)),
          subscription: round.subscription === true,
          ok: typeof round.ok === 'boolean' ? round.ok : (typeof usage.ok === 'boolean' ? usage.ok : null),
          status: nullableCount(round.status ?? usage.status),
          latencyMs: nullableCount(round.latencyMs ?? usage.elapsedMs),
          cost: null, costSource: 'unknown', currency: '', balanceAfter: null, balanceChange: null,
        })
      })
    })
  }
  return rows.filter(row => row.at && !Number.isNaN(Date.parse(row.at)))
    .sort((a, b) => b.at.localeCompare(a.at))
}

export const MEDIA_USAGE_CHANGED = 'qijian:media-usage'
export const mediaUsageKey=person=>'ai-home.mediaUsage.'+person
// 损坏与无数据分开：读坏保留原文备份键并标 corrupt，禁止当空表覆盖。
export function readMediaUsageState(storage,person){
  const key=mediaUsageKey(person)
  let raw=null
  try{raw=storage?.getItem(key)??null}catch{raw=null}
  const parsed=parseStoredJson(raw,value=>Array.isArray(value))
  if(parsed.status==='corrupt')
    return {rows:[],corrupt:true,corruptBackupKey:preserveCorruptRaw(storage,key,raw)}
  return {rows:parsed.status==='ok'?parsed.value:[],corrupt:false}
}
export function readMediaUsage(storage,person){
  return readMediaUsageState(storage,person).rows
}
export function recordMediaUsage(storage,person,usage){
  // 残留 journal 期间用量表与 Token 账本都不落盘拼代（聊天本体
  // 同样被 safeLocalSet 拒绝，界面已有 journal 明示）。
  if(ordinaryRestoreWriteError(storage))return
  try{
    // 226 累计账：每条 media 用量落盘前先盖稳定 ledgerId 并实时入账；
    // 重新生成挪过来的原用量自带 id（或调用方按原消息键补），seen 挡双加。
    const stamped=usage&&typeof usage==='object'&&!usage.ledgerId&&!usage.ledgerRunId
      ?{...usage,ledgerId:crypto.randomUUID()}:usage
    const state=readMediaUsageState(storage,person)
    if(!state.corrupt){
      const rows=state.rows
      rows.push({role:'assistant',usage:stamped})
      storage.setItem(mediaUsageKey(person),JSON.stringify(rows))
    }
    // mediaUsage 损坏时只跳过该表写回（原文保留），账本照常入账不丢数。
    recordTokenLedgerUsage(storage,person,stamped)
    if(typeof window!=='undefined')window.dispatchEvent(new CustomEvent(MEDIA_USAGE_CHANGED,{detail:person}))
  }catch{/* storage unavailable */}
}
