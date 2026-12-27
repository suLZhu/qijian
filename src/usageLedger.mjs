import { recordTokenLedgerUsage } from './tokenLedger.mjs'
import { parseStoredJson, preserveCorruptRaw } from './corruptBackup.mjs'
import { normalizeRelayRecord } from './relayMonitor.mjs'
import { recordError } from './safeMode.mjs'
import {centralSet,centralWriteError} from './centralWriteGate.mjs'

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
const unknown = '未记录来源'

// 用量对象的稳定基 id（Token 累计账与中转账本三源去重共用）：
// agent 运行以 ledgerRunId 为准（中断快照与落盘副本共用同一 id，
// 修44）；只有 ledgerId 时用它（msg: 前缀是重新生成挪走的原消息键）。
export function usageBaseId(usage, fallback) {
  if (text(usage?.ledgerRunId)) return 'run:' + text(usage.ledgerRunId)
  if (text(usage?.ledgerId)) return text(usage.ledgerId).startsWith('msg:') ? text(usage.ledgerId) : 'u:' + text(usage.ledgerId)
  return fallback
}
// 旧 agent 终局用量同时带随机 ledgerId 与 ledgerRunId，旧账 seen 里
// 存的是 ledgerId 那份；入账/去重时把另一份 id 也认作同一条，
// 升级后重扫不双加。
export function usageAltIds(usage) {
  const ids = []
  if (text(usage?.ledgerRunId) && text(usage?.ledgerId))
    ids.push(text(usage.ledgerId).startsWith('msg:') ? text(usage.ledgerId) : 'u:' + text(usage.ledgerId))
  return ids
}

export const USAGE_KIND_LABEL = {
  chat: '聊天', image: '生图', voice: '语音', hearing: '听觉', dream: '夜梦',
  organize: '整理', auxiliary: '后台', vector: '向量', agent: 'Agent',
  workflow: '工作流', trial: '试测',
}

// 中转账本本地记录三源合并（并17）：聊天消息 usage（正常私聊成功
// 在这里）+ mediaUsage（群聊/后台/媒体/失败）+ agent 运行记录，
// 按稳定 id 去重，只读展示不另记一本；旧 relayMonitor 记录并入
// （删7补读旧键，账户变化照旧标注）。逐轮展开，保留入/出/缓存
// Token「未提供」(null) 与真实 0 的区别，failed/trial/trigger/
// kind 透传标注（补30、并18），不编费用（估算在 relayLedger 层
// 按唯一价格源/供应商估算单价算）。
export function ledgerCallRows({ conversationsByAssistant = {}, mediaByAssistant = {}, agentByAssistant = {}, legacyRecords = [], vendors = [] } = {}) {
  const vendorNames = new Map((vendors || []).map(v => [v.id, v.name]))
  const nullableCount = v => v === null || v === undefined || v === '' || !Number.isFinite(Number(v)) ? null : Math.max(0, Number(v))
  const rows = [], seen = new Set()
  const pushUsage = (assistantId, usage, fallbackId, source, entryAt = '') => {
    if (!usage || typeof usage !== 'object') return
    const baseId = usageBaseId(usage, fallbackId)
    const altIds = usageAltIds(usage)
    if (seen.has(baseId) || altIds.some(id => seen.has(id))) return
    seen.add(baseId)
    for (const id of altIds) seen.add(id)
    const rounds = Array.isArray(usage.rounds) && usage.rounds.length ? usage.rounds : [usage]
    rounds.forEach((round, index) => {
      if (!round || typeof round !== 'object') return
      const vendorId = text(round.vendorId)
      const site = usageSite(round.site ? 'https://' + round.site : round.endpoint)
      const vendorName = (text(round.vendor) !== unknown ? text(round.vendor) : '') || vendorNames.get(vendorId) || site
      const promptTokens = nullableCount(round.promptTokens)
      const cacheRaw = nullableCount(round.cachedTokens) ?? nullableCount(round.cacheReadTokens)
      const failed = round.failed === true || usage.failed === true
      rows.push({
        id: baseId + '#' + index,
        at: text(round.at || usage.at || entryAt),
        kind: text(round.kind || usage.kind) || (source === 'agent' ? 'agent' : 'chat'),
        trigger: text(round.trigger || usage.trigger),
        trial: round.trial === true || usage.trial === true,
        failed,
        source,
        assistantId,
        vendorId,
        vendorName,
        site: round.subscription === true ? '' : site,
        model: text(round.model) || text(usage.model),
        responseModel: text(round.responseModel || round.upstreamModel) || null,
        promptTokens,
        completionTokens: nullableCount(round.completionTokens),
        cacheTokens: cacheRaw === null ? null : (promptTokens === null ? cacheRaw : Math.min(promptTokens, cacheRaw)),
        estimatedTokens: nullableCount(round.estimatedTokens ?? usage.estimatedTokens),
        subscription: round.subscription === true || usage.subscription === true,
        sourceType: text(round.sourceType || usage.sourceType),
        ok: failed ? false
          : typeof round.ok === 'boolean' ? round.ok
          : typeof usage.ok === 'boolean' ? usage.ok : null,
        status: nullableCount(round.status ?? usage.status),
        latencyMs: nullableCount(round.latencyMs ?? usage.elapsedMs),
        cost: null, costSource: 'unknown', currency: '', balanceAfter: null, balanceChange: null,
      })
    })
  }
  // 1) 聊天消息（含分支各版真生成；编辑继承的裸用量按内容+版本
  // 时间判重，与 Token 累计账同口径）。
  for (const [assistantId, conversations] of Object.entries(conversationsByAssistant || {})) {
    for (const conversation of conversations || []) {
      ;(conversation?.messages || []).forEach((message, messageIndex) => {
        if (message?.role !== 'assistant') return
        const fallback = 'msg:' + assistantId + ':' + (conversation.id || '') + ':' + (message.id || messageIndex)
        const versions = Array.isArray(message.versions) && message.versions.length ? message.versions : [message]
        const seenBare = new Set()
        versions.forEach((version, versionIndex) => {
          if (!version?.usage) return
          if (!text(version.usage.ledgerId) && !text(version.usage.ledgerRunId)) {
            const key = JSON.stringify(version.usage) + '|' + text(version.at)
            if (seenBare.has(key)) return
            seenBare.add(key)
          }
          pushUsage(assistantId, version.usage,
            versionIndex ? fallback + ':v' + versionIndex : fallback, 'chat', text(version.at || message.at))
        })
      })
    }
  }
  // 2) mediaUsage（群聊/后台/媒体/失败/试测）。
  for (const [assistantId, list] of Object.entries(mediaByAssistant || {})) {
    ;(Array.isArray(list) ? list : []).forEach((entry, entryIndex) => {
      const usage = entry?.usage && typeof entry.usage === 'object' ? entry.usage : entry
      pushUsage(assistantId, usage, 'media:' + assistantId + ':' + entryIndex, 'media', text(entry?.at))
    })
  }
  // 3) agent 运行记录（工作流/自主回合的运行副本）。
  for (const [assistantId, list] of Object.entries(agentByAssistant || {})) {
    for (const message of list || []) {
      if (!message?.usage) continue
      pushUsage(assistantId, message.usage, 'run:' + (message.runId || 'unknown'), 'agent')
    }
  }
  // 4) 旧 relayMonitor 记录：账户变化/旧估算照旧口径，不冒充扣费。
  for (const raw of legacyRecords || []) {
    const legacy = normalizeRelayRecord(raw)
    if (!legacy) continue
    const baseId = 'legacy:' + legacy.id
    if (seen.has(baseId)) continue
    seen.add(baseId)
    rows.push({
      id: baseId, at: legacy.at, kind: legacy.kind, trigger: '', trial: false,
      failed: legacy.ok !== true && (legacy.status > 0), source: 'legacy',
      assistantId: legacy.assistantId, vendorId: legacy.vendorId,
      vendorName: legacy.vendorName, site: legacy.site, model: legacy.model,
      responseModel: null, promptTokens: null, completionTokens: null,
      cacheTokens: null, estimatedTokens: null, subscription: false, sourceType: '',
      ok: legacy.ok, status: legacy.status || null, latencyMs: legacy.latencyMs || null,
      cost: legacy.costSource === 'estimate' ? legacy.cost : null,
      costSource: legacy.costSource === 'estimate' && legacy.cost !== null ? 'estimate' : 'unknown',
      currency: legacy.currency, balanceAfter: legacy.balanceAfter,
      balanceChange: legacy.balanceChange,
    })
  }
  return rows.filter(row => row.at && !Number.isNaN(Date.parse(row.at)))
    .sort((a, b) => b.at.localeCompare(a.at))
}

// 旧入口保留：只喂 media 的调用方与既有测试走三源合并的 media 路。
export function usageCallRows(mediaByAssistant, vendors = []) {
  return ledgerCallRows({ mediaByAssistant, vendors })
}

export const LEGACY_RELAY_MONITOR_KEY = 'ai-home.relayMonitor.v1'
// 旧中转记录读侧（删7）：损坏保留原文并标 corrupt，不当空表。
export function readLegacyRelayRecords(storage) {
  let raw = null
  try { raw = storage?.getItem(LEGACY_RELAY_MONITOR_KEY) ?? null } catch { raw = null }
  const parsed = parseStoredJson(raw, v => Array.isArray(v) || (!!v && typeof v === 'object' && Array.isArray(v.records)))
  if (parsed.status === 'corrupt')
    return { rows: [], corrupt: true, corruptBackupKey: preserveCorruptRaw(storage, LEGACY_RELAY_MONITOR_KEY, raw) }
  if (parsed.status !== 'ok') return { rows: [], corrupt: false }
  return { rows: Array.isArray(parsed.value) ? parsed.value : parsed.value.records, corrupt: false }
}

export const MEDIA_USAGE_CHANGED = 'qijian:media-usage'
export const mediaUsageKey=person=>'ai-home.mediaUsage.'+person
// media 表保留上限（修42）：累计账已实时入账，旧行裁掉不丢累计；
// 中转账本看近月记录，3000 条足够。裁剪前存量无 id 行先盖稳定 id，
// 不靠下标对齐（修44）。
export const MEDIA_USAGE_MAX = 3000
const mediaCache = new WeakMap()
function mediaCacheFor(storage, person) {
  if (!storage || (typeof storage !== 'object' && typeof storage !== 'function')) return null
  let byPerson = mediaCache.get(storage)
  if (!byPerson) { byPerson = new Map(); mediaCache.set(storage, byPerson) }
  let cache = byPerson.get(person)
  if (!cache) { cache = { raw: undefined, rows: null }; byPerson.set(person, cache) }
  return cache
}
// 损坏与无数据分开：读坏保留原文备份键并标 corrupt，禁止当空表覆盖。
export function readMediaUsageState(storage,person){
  const key=mediaUsageKey(person)
  let raw=null
  try{raw=storage?.getItem(key)??null}catch{raw=null}
  const cache = mediaCacheFor(storage, person)
  if (cache?.rows && cache.raw === raw) return { rows: cache.rows, corrupt: false }
  const parsed=parseStoredJson(raw,value=>Array.isArray(value))
  if(parsed.status==='corrupt')
    return {rows:[],corrupt:true,corruptBackupKey:preserveCorruptRaw(storage,key,raw)}
  const rows = parsed.status==='ok'?parsed.value:[]
  if (cache) { cache.raw = raw; cache.rows = rows }
  return {rows,corrupt:false}
}
export function readMediaUsage(storage,person){
  return readMediaUsageState(storage,person).rows
}
const fnv = str => {
  let h = 0x811c9dc5
  for (let i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 0x01000193) }
  return (h >>> 0).toString(36)
}
export function recordMediaUsage(storage,person,usage){
  // 残留 journal 期间用量表与 Token 账本都不落盘拼代（聊天本体
  // 同样被 safeLocalSet 拒绝，界面已有 journal 明示）。
  if(centralWriteError(storage))return false
  try{
    // 每条 media 用量落盘前先盖稳定 ledgerId 并实时入账；
    // 重新生成挪过来的原用量自带 id，seen 挡双加。
    const stamped=usage&&typeof usage==='object'&&!usage.ledgerId&&!usage.ledgerRunId
      ?{...usage,ledgerId:crypto.randomUUID()}:usage
    const state=readMediaUsageState(storage,person)
    if(!state.corrupt){
      const rows=state.rows
      // 存量无 id 行盖稳定键（内容+当时下标，只盖一次），之后裁剪/
      // 恢复都不靠下标，折算不漏不双（修44）。
      rows.forEach((row, index) => {
        const u = row?.usage && typeof row.usage === 'object' ? row.usage : row
        if (u && typeof u === 'object' && !u.ledgerId && !u.ledgerRunId)
          u.ledgerId = 'legacy-media:' + fnv(JSON.stringify(u) + '|' + index)
      })
      rows.push({role:'assistant',usage:stamped})
      const kept = rows.length > MEDIA_USAGE_MAX ? rows.slice(rows.length - MEDIA_USAGE_MAX) : rows
      const rawText = JSON.stringify(kept)
      centralSet(storage,mediaUsageKey(person),rawText)
      const cache = mediaCacheFor(storage, person)
      if (cache) { cache.raw = rawText; cache.rows = kept }
    }
    // mediaUsage 损坏时只跳过该表写回（原文保留），账本照常入账不丢数。
    recordTokenLedgerUsage(storage,person,stamped)
    if(typeof window!=='undefined')window.dispatchEvent(new CustomEvent(MEDIA_USAGE_CHANGED,{detail:person}))
    return true
  }catch(error){
    // 记账失败不静默（修43）：进诊断，账少了能查到原因。
    try { recordError(storage, error, { source: '用量记账' }) } catch { /* 诊断也写不进 */ }
    return false
  }
}
