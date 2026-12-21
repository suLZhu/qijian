import { recordTokenLedgerUsage } from './tokenLedger.mjs'
import { parseStoredJson, preserveCorruptRaw } from './corruptBackup.mjs'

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
