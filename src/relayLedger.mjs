// 中转站账本（纯逻辑层）：按站点 origin 归组供应商与本地调用记录、
// 站点级账本配置（Key 查 / 面板令牌查 / 手动记录）、New API 面板账户与
// 个人日志查询、多 Key 余额合并、按币种分开的费用汇总与记录筛选分页。
//
// 安全边界：
// - groupLedgerSites 的展示结构里 Key 只给掩码尾号；明文只放在单独的
//   keyForQuery 字段供当场查询，界面不渲染、不落盘（与 activeBalanceTargets
//   的 key 约定一致）。
// - 面板令牌只存在账本本地配置里，永不进查询结果、日志、导出与任何
//   备份（全量/增量/恢复都走 sanitizeRelayLedgerBackupValue 抹掉）。
// - 查询永不抛错、永不把令牌或上游原文带进结果；查不到就如实报 reason，
//   不编数字。unlimited-token 只说明令牌不限额，不等于账户有钱。

import { normalizeRelayRecord, vendorBalanceConfig } from './relayMonitor.mjs'
import { parseStoredJson, preserveCorruptRaw } from './corruptBackup.mjs'
import {centralSet,centralWriteError} from './centralWriteGate.mjs'
import { lookupLedgerPrice, priceCost } from './ledgerPricing.mjs'

const str = (v) => String(v ?? '').trim()
const finiteOrNull = (v) => {
  if (v === null || v === undefined || v === '') return null
  const n = Number(v)
  return Number.isFinite(n) ? n : null
}

export const RELAY_LEDGER_KEY = 'ai-home.relayLedger.v1'
export const LEDGER_METHODS = ['key', 'panel', 'manual']

// 密钥掩码：只露尾 4 位；太短的整体遮住，不把短密钥原样展示。
export function maskSecret(value) {
  const s = str(value)
  if (!s) return ''
  if (s.length <= 4) return '••••'
  return '••••' + s.slice(-4)
}

const secretTail = (value) => {
  const s = str(value)
  return s.length > 4 ? s.slice(-4) : ''
}

// 站点 origin（协议+主机+端口）。地址不合法或带内嵌凭证时返回 ''，
// 不猜、不把凭证带进展示结构。
export function ledgerSiteOrigin(endpoint) {
  try {
    const url = new URL(str(endpoint))
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) return ''
    return url.origin
  } catch { return '' }
}

const hostOf = (endpoint) => {
  try { return new URL(str(endpoint)).host } catch { return '' }
}

const isSubscriptionVendor = (vendor) =>
  !!(vendor?.subscription || vendor?.subscriptionChannel || vendor?.subscriptionAccountId)

const nullableNum = (v) => {
  if (v === null || v === undefined || v === '') return null
  const n = Number(v)
  return Number.isFinite(n) ? n : null
}

// 本地调用行归一：usageLedger 真实字段行（入/出/缓存、ok 可为 null）与
// 旧 relayMonitor 记录都收。旧 costSource:'balance' 已在 relayMonitor
// 归一为 balanceChange，费用不冒充账单结算。
export function normalizeLedgerCallRow(raw) {
  if (!raw || typeof raw !== 'object') return null
  const at = str(raw.at)
  if (!at || Number.isNaN(Date.parse(at))) return null
  const legacy = normalizeRelayRecord(raw)
  const cost = nullableNum(raw.cost)
  const failed = raw.failed === true
  return {
    id: str(raw.id) || (str(raw.vendorId) + '-' + at),
    at,
    kind: str(raw.kind) || 'chat',
    trigger: str(raw.trigger),
    trial: raw.trial === true,
    failed,
    source: str(raw.source),
    sourceType: str(raw.sourceType),
    estimatedTokens: nullableNum(raw.estimatedTokens),
    assistantId: str(raw.assistantId || raw.assistant_id),
    vendorId: str(raw.vendorId),
    vendorName: str(raw.vendorName || raw.vendor) || str(raw.vendorId)
      || (!str(raw.site) ? '未记录来源' : ''),
    site: str(raw.site),
    model: str(raw.model),
    responseModel: str(raw.responseModel) || null,
    promptTokens: nullableNum(raw.promptTokens),
    completionTokens: nullableNum(raw.completionTokens),
    cacheTokens: nullableNum(raw.cacheTokens ?? raw.cachedTokens ?? raw.cacheReadTokens),
    subscription: raw.subscription === true,
    ok: failed ? false : typeof raw.ok === 'boolean' ? raw.ok : null,
    status: nullableNum(raw.status),
    latencyMs: nullableNum(raw.latencyMs),
    cost: raw.costSource === 'estimate' && cost !== null ? Math.max(0, cost) : null,
    costSource: raw.costSource === 'estimate' && cost !== null ? 'estimate' : 'unknown',
    currency: str(raw.currency).slice(0, 4),
    balanceAfter: legacy?.balanceAfter ?? nullableNum(raw.balanceAfter),
    balanceChange: legacy?.balanceChange ?? nullableNum(raw.balanceChange),
  }
}

// 按站点 origin 分组：同站多供应商、多 Key 归一站；订阅类不并入中转站，
// 单独成项标 kind:'subscription'；没有供应商但有本地记录的站也列
// （recordOnly:true，origin 未知时只给 host，不编协议）。
// records 是 relayMonitor 的本地调用记录（site 只有 host），按 vendorId
// 优先、host 其次关联到站。展示结构不含 Key 明文（keyForQuery 除外，
// 只供当场查询，禁止渲染与落盘），也不嵌入原始 vendor 对象。
export function groupLedgerSites(vendors, records) {
  const sites = []
  const byId = new Map()
  const siteByVendorId = new Map()
  const siteByHost = new Map()
  const ensure = (id, init) => {
    let site = byId.get(id)
    if (!site) {
      site = {
        id, origin: '', host: '', name: '', kind: 'relay', recordOnly: false,
        vendorIds: [], vendors: [], keys: [], recordCount: 0, lastRecordAt: '', recordIds: [],
        currencies: [], order: sites.length, ...init,
      }
      byId.set(id, site)
      sites.push(site)
      if (site.host && site.kind === 'relay' && !siteByHost.has(site.host)) siteByHost.set(site.host, site)
    }
    return site
  }
  for (const vendor of Array.isArray(vendors) ? vendors : []) {
    if (!vendor || !str(vendor.id)) continue
    const vendorId = str(vendor.id)
    const origin = ledgerSiteOrigin(vendor.endpoint)
    const host = hostOf(vendor.endpoint)
    const subscription = isSubscriptionVendor(vendor)
    // 订阅单独成项；地址不合法的供应商也不丢，按供应商单独成站。
    const id = subscription ? 'subscription:' + vendorId : (origin || 'vendor:' + vendorId)
    const site = ensure(id, {
      origin: subscription ? origin : origin,
      host,
      name: str(vendor.name) || host || vendorId,
      kind: subscription ? 'subscription' : 'relay',
    })
    const config = vendorBalanceConfig(vendor)
    const keys = (Array.isArray(vendor.keys) ? vendor.keys : [])
      .filter(k => k && str(k.value))
      .map(k => ({
        keyId: str(k.id), vendorId, label: str(k.label), role: k.role === 'backup' ? 'backup' : 'primary',
        maskedKey: maskSecret(k.value), tail: secretTail(k.value),
        // 只供当场查询用：不渲染、不落盘、不进日志。
        keyForQuery: str(k.value),
      }))
    site.vendors.push({
      vendorId, vendorName: str(vendor.name) || vendorId,
      endpoint: origin, host, builtin: vendor.builtin === true,
      currency: config.currency, divisor: config.divisor, preset: config.preset,
      balanceEnabled: config.enabled, keys,
    })
    if (!site.vendorIds.includes(vendorId)) site.vendorIds.push(vendorId)
    site.keys.push(...keys)
    if (config.currency && !site.currencies.includes(config.currency)) site.currencies.push(config.currency)
    if (!siteByVendorId.has(vendorId)) siteByVendorId.set(vendorId, site)
  }
  for (const raw of Array.isArray(records) ? records : []) {
    const record = normalizeLedgerCallRow(raw)
    if (!record) continue
    // 无供应商无站点的失败行（网络断/线路未知）此前整行跳过、
    // 中转账本看不见（账侧复扫近 P1）：归「未记录来源」站点行，
    // 记录照常可见，不编供应商不编站点。
    let site = record.vendorId ? siteByVendorId.get(record.vendorId) : undefined
    if (!site && record.site) site = siteByHost.get(record.site)
    if (!site) {
      const unknownSource = !record.vendorId && !record.site
      const id = unknownSource ? 'record:unknown-source'
        : record.site ? 'record:' + record.site : 'record:' + record.vendorId
      site = ensure(id, {
        host: record.site,
        name: unknownSource ? '未记录来源' : record.vendorName || record.site || record.vendorId,
        kind: 'relay', recordOnly: true,
      })
    }
    site.recordCount++
    // 归属只算一次（并19）：统计与列表共用这份 recordIds，
    // 同 host 两站不再各算一次。
    site.recordIds.push(record.id)
    if (record.at > site.lastRecordAt) site.lastRecordAt = record.at
    if (record.currency && !site.currencies.includes(record.currency)) site.currencies.push(record.currency)
    if (record.vendorId && !site.vendorIds.includes(record.vendorId)) site.vendorIds.push(record.vendorId)
  }
  return sites
    .sort((a, b) =>
      (a.kind === 'subscription' ? 1 : 0) - (b.kind === 'subscription' ? 1 : 0)
      || b.lastRecordAt.localeCompare(a.lastRecordAt)
      || a.order - b.order)
    .map(({ order, ...site }) => site)
}

// ---- 账本本地配置 -------------------------------------------------------

const BALANCE_SOURCES = ['account', 'token', 'billing', 'manual']

function normalizeLastSuccess(raw) {
  if (!raw || typeof raw !== 'object') return null
  const remaining = finiteOrNull(raw.remaining)
  const at = str(raw.at)
  if (remaining === null || !at || Number.isNaN(Date.parse(at))) return null
  return {
    remaining,
    currency: str(raw.currency).slice(0, 4) || '¥',
    source: BALANCE_SOURCES.includes(raw.source) ? raw.source : 'account',
    at,
  }
}

function normalizeLastError(raw) {
  if (!raw || typeof raw !== 'object' || !str(raw.reason)) return null
  const at = str(raw.at)
  const status = finiteOrNull(raw.status)
  return {
    reason: str(raw.reason).slice(0, 40),
    status: status === null ? null : Math.max(0, Math.floor(status)),
    at: at && !Number.isNaN(Date.parse(at)) ? at : '',
  }
}

// 单站账本配置。旧数据/无配置一律给默认值，不猜金额：
// manualBalance / lowThreshold 没填就是 null（不是 0）。
export function normalizeLedgerSiteConfig(raw) {
  const src = raw && typeof raw === 'object' ? raw : {}
  const low = finiteOrNull(src.lowThreshold)
  return {
    method: LEDGER_METHODS.includes(src.method) ? src.method : 'key',
    panelToken: str(src.panelToken),
    panelUserId: str(src.panelUserId),
    manualBalance: finiteOrNull(src.manualBalance),
    manualCurrency: str(src.manualCurrency).slice(0, 4) || '¥',
    lowThreshold: low === null || low < 0 ? null : low,
    mergeConfirmed: src.mergeConfirmed === true,
    lastSuccess: normalizeLastSuccess(src.lastSuccess),
    lastError: normalizeLastError(src.lastError),
  }
}

// 整体配置 {version:1, sites:{[siteId]: 配置}}。兼容直接传 sites 映射。
export function normalizeRelayLedger(raw) {
  const src = raw && typeof raw === 'object' ? raw : {}
  const map = src.sites && typeof src.sites === 'object' ? src.sites : src
  const sites = {}
  for (const [siteId, config] of Object.entries(map)) {
    if (!str(siteId) || !config || typeof config !== 'object') continue
    sites[siteId] = normalizeLedgerSiteConfig(config)
  }
  return { version: 1, sites }
}

export function ledgerSiteConfig(ledger, siteId) {
  return normalizeLedgerSiteConfig(ledger?.sites?.[siteId])
}

// 纯函数更新单站配置，返回新账本，不改原对象。
export function withLedgerSiteConfig(ledger, siteId, patch) {
  const base = normalizeRelayLedger(ledger)
  return {
    version: 1,
    sites: {
      ...base.sites,
      [siteId]: normalizeLedgerSiteConfig({ ...ledgerSiteConfig(base, siteId), ...(patch || {}) }),
    },
  }
}

// 读账本配置。损坏时原文抄到 corrupt-backup 键、返回空账本并标 corrupt，
// 绝不当空数据自动写回覆盖原文。
export function readRelayLedger(storage) {
  let raw = null
  try { raw = storage?.getItem(RELAY_LEDGER_KEY) } catch { raw = null }
  const parsed = parseStoredJson(raw, v => !!v && typeof v === 'object' && !Array.isArray(v))
  if (parsed.status === 'corrupt') {
    return { version: 1, sites: {}, corrupt: true, backupKey: preserveCorruptRaw(storage, RELAY_LEDGER_KEY, raw) }
  }
  return { ...normalizeRelayLedger(parsed.value), corrupt: false }
}

// 写账本配置。现存原文已损坏时默认拒绝写回（先保留原文），
// 只有调用方明确 force（用户确认重建）才覆盖，原文仍在 backup 键里。
export function writeRelayLedger(storage, ledger, { force = false } = {}) {
  if (!storage) return false
  // 残留 journal 期间账本配置（含面板令牌）不落盘拼代，返回 false
  // 由界面明示未保存；force 只绕损坏守卫，不绕 journal。
  if (centralWriteError(storage)) return false
  try {
    const raw = storage.getItem(RELAY_LEDGER_KEY)
    const parsed = parseStoredJson(raw, v => !!v && typeof v === 'object' && !Array.isArray(v))
    if (parsed.status === 'corrupt') {
      preserveCorruptRaw(storage, RELAY_LEDGER_KEY, raw)
      if (!force) return false
    }
    centralSet(storage,RELAY_LEDGER_KEY, JSON.stringify(normalizeRelayLedger(ledger)))
    return true
  } catch { return false }
}

// 导出/日志用结构：面板令牌抹掉，只留「有没有填」。
export function redactRelayLedgerForExport(ledger) {
  const base = normalizeRelayLedger(ledger)
  const sites = {}
  for (const [siteId, config] of Object.entries(base.sites)) {
    const { panelToken, ...rest } = config
    sites[siteId] = { ...rest, hasPanelToken: !!panelToken }
  }
  return { version: 1, sites }
}

// 备份/恢复用：账本键的原始字符串进任何备份前先抹面板令牌（全量、
// 每日增量、手动导出同一口径）；恢复时同样抹，防手改备份把假令牌带回。
// 解析不了的原文不原样进备份（可能含令牌），只留空账本结构。
export function sanitizeRelayLedgerBackupValue(raw) {
  if (typeof raw !== 'string') return raw
  try {
    const parsed = JSON.parse(raw)
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return JSON.stringify({ version: 1, sites: {} })
    return JSON.stringify(redactRelayLedgerForExport(parsed))
  } catch { return JSON.stringify({ version: 1, sites: {} }) }
}

// 一次查询结果落到单站配置（纯函数）：成功更新 lastSuccess 并清 lastError；
// 失败保留上次成功值，只记 lastError，界面据此明示「上次查到的是旧值」。
export function applyQueryResult(siteConfig, result, at = new Date()) {
  const config = normalizeLedgerSiteConfig(siteConfig)
  const atIso = at instanceof Date ? at.toISOString() : (str(at) || new Date().toISOString())
  if (result?.ok && finiteOrNull(result.remaining) !== null) {
    return {
      ...config,
      lastSuccess: {
        remaining: Number(result.remaining),
        currency: str(result.currency).slice(0, 4) || config.manualCurrency,
        source: BALANCE_SOURCES.includes(result.source) ? result.source : 'account',
        at: atIso,
      },
      lastError: null,
    }
  }
  return {
    ...config,
    lastError: {
      reason: str(result?.reason) || 'network',
      status: finiteOrNull(result?.status) === null ? null : Math.max(0, Math.floor(Number(result.status))),
      at: atIso,
    },
  }
}

// 手动记录的余额结果（method:'manual' 时用）。没填金额返回 null，不编 0。
export function manualBalanceResult(siteConfig, at = new Date()) {
  const config = normalizeLedgerSiteConfig(siteConfig)
  if (config.manualBalance === null) return null
  return {
    ok: true, remaining: config.manualBalance, currency: config.manualCurrency,
    source: 'manual', at: at instanceof Date ? at.toISOString() : str(at),
  }
}

// 低余额判断：阈值没设或余额未知（包括 unlimited-token）都不报低，
// 只有真实余额数字 ≤ 阈值才报。
export function isLowBalance(remainingOrResult, lowThreshold) {
  const threshold = finiteOrNull(lowThreshold)
  if (threshold === null) return false
  const remaining = finiteOrNull(
    remainingOrResult && typeof remainingOrResult === 'object' ? remainingOrResult.remaining : remainingOrResult,
  )
  return remaining !== null && remaining <= threshold
}

export function relayLedgerFailureText(result) {
  switch (result?.reason) {
    case 'no-panel': return '没填面板系统访问令牌或用户 ID，查不了账户余额和站点日志（sk- Key 查不了这两个接口）。'
    case 'http':
      return '接口返回 HTTP ' + (Number(result.status) || '?')
        + (result.status === 401 || result.status === 403
          ? '（面板令牌或用户 ID 不被认，去站点个人设置里重新生成系统访问令牌再填）' : '')
        + '，这次没查到。'
    case 'parse': return '接口有响应，但没返回预期字段（可能不是 New API 类面板），这次没查到。'
    case 'network': return '没连上站点接口（网络或站点拦截），这次没查到。'
    case 'unlimited-token': return '这把 Key 不限额，但账户余额查不到，别把令牌不限额当成账户有钱。'
    default: return '这次没查到。'
  }
}

// ---- New API 面板查询 ---------------------------------------------------

const boundedTimeout = (timeoutMs) => Math.max(300, Math.min(15000, finiteOrNull(timeoutMs) ?? 5000))

async function getPanelJson(fetchImpl, url, headers, timeoutMs) {
  const controller = typeof AbortController !== 'undefined' ? new AbortController() : null
  const timer = controller ? setTimeout(() => controller.abort(), timeoutMs) : null
  try {
    const response = await fetchImpl(url, {
      method: 'GET',
      headers: { ...headers, Accept: 'application/json' },
      credentials: 'omit',
      redirect: 'error',
      timeoutMs,
      ...(controller ? { signal: controller.signal } : {}),
    })
    const status = Number(response?.status) || 0
    if (!response?.ok) return { ok: false, status, json: null }
    return { ok: true, status, json: await response.json().catch(() => null) }
  } finally {
    if (timer) clearTimeout(timer)
  }
}

// quota 换算除数：优先 /api/status 的 quota_per_unit，读不到用供应商配置
// 的 divisor。status 查询失败不拖垮主查询。
async function resolveQuotaDivisor({ origin, vendor, fetchImpl, timeoutMs }) {
  const fallback = vendorBalanceConfig(vendor || {}).divisor
  try {
    const status = await getPanelJson(fetchImpl, origin + '/api/status', {}, timeoutMs)
    const perUnit = status.ok ? finiteOrNull(status.json?.data?.quota_per_unit) : null
    return perUnit !== null && perUnit > 0 ? perUnit : fallback
  } catch { return fallback }
}

const panelSetup = ({ vendor, panelToken, panelUserId, fetchImpl }) => {
  const origin = ledgerSiteOrigin(vendor?.endpoint || vendor?.origin || vendor?.siteOrigin)
  if (!origin || !str(panelToken) || !str(panelUserId)) return null
  if (typeof fetchImpl !== 'function') return null
  return {
    origin,
    headers: { Authorization: 'Bearer ' + str(panelToken), 'New-Api-User': str(panelUserId) },
  }
}

// 面板账户余额：GET /api/user/self（面板系统访问令牌 + New-Api-User 头）。
// 返回 {ok, remaining, currency, source:'account', accountId, username}
// 或 {ok:false, reason:'http'|'network'|'parse'|'no-panel', status?}。
// 永不带令牌原文、永不抛错。
export async function fetchPanelAccount({ vendor, panelToken, panelUserId, fetchImpl, timeoutMs = 5000 } = {}) {
  const setup = panelSetup({ vendor, panelToken, panelUserId, fetchImpl })
  if (!setup) {
    return typeof fetchImpl === 'function'
      ? { ok: false, reason: 'no-panel' }
      : { ok: false, reason: 'network' }
  }
  const ms = boundedTimeout(timeoutMs)
  const currency = vendorBalanceConfig(vendor || {}).currency
  try {
    const [self, divisor] = await Promise.all([
      getPanelJson(fetchImpl, setup.origin + '/api/user/self', setup.headers, ms),
      resolveQuotaDivisor({ origin: setup.origin, vendor, fetchImpl, timeoutMs: ms }),
    ])
    if (!self.ok) return { ok: false, reason: 'http', status: self.status }
    const data = self.json?.data
    const quota = data && typeof data === 'object' ? finiteOrNull(data.quota) : null
    if (self.json?.success === false || quota === null) {
      return { ok: false, reason: 'parse', status: self.status }
    }
    return {
      ok: true, remaining: quota / divisor, currency, source: 'account',
      accountId: data.id === null || data.id === undefined ? null : data.id,
      username: str(data.username) || null, status: self.status,
    }
  } catch { return { ok: false, reason: 'network' } }
}

const parseOther = (other) => {
  if (other && typeof other === 'object') return other
  if (typeof other === 'string' && other.trim()) {
    try { const parsed = JSON.parse(other); return parsed && typeof parsed === 'object' ? parsed : {} } catch { return {} }
  }
  return {}
}

const firstFinite = (...values) => {
  for (const v of values) {
    const n = finiteOrNull(v)
    if (n !== null) return n
  }
  return null
}

const isoOfEpoch = (value) => {
  const n = finiteOrNull(value)
  if (n === null || n <= 0) return null
  const ms = n > 4102444800 ? n : n * 1000 // 2100 年的秒数以上按毫秒读
  const date = new Date(ms)
  return Number.isNaN(date.getTime()) ? null : date.toISOString()
}

// 站点日志行解析：缺失字段一律 null，不填假数（0 是真值，保留）。
export function parseSiteLogRows(json, { divisor = 500000, currency = '$' } = {}) {
  const data = json?.data
  const items = Array.isArray(data) ? data : (Array.isArray(data?.items) ? data.items : null)
  if (!items) return null
  const safeDivisor = Math.max(0.000001, finiteOrNull(divisor) || 500000)
  const rows = items.filter(item => item && typeof item === 'object').map((item) => {
    const other = parseOther(item.other)
    const type = firstFinite(item.type)
    const quota = firstFinite(item.quota)
    const kind = type === null ? null : Math.floor(type)
    // New API 日志类型：1 充值 / 2 消费 / 3 管理 / 4 系统 / 5 错误 /
    // 6 退款。真实扣费只认消费行；充值/退款是账户增减，错误无扣费，
    // 不能一律当成功消费把 quota 加进花费。
    const category = kind === 1 ? 'topup' : kind === 2 ? 'consume' : kind === 3 ? 'manage'
      : kind === 4 ? 'system' : kind === 5 ? 'error' : kind === 6 ? 'refund' : 'unknown'
    const amount = quota === null ? null : quota / safeDivisor
    return {
      id: item.id === null || item.id === undefined ? null : item.id,
      at: isoOfEpoch(item.created_at),
      model: str(item.model_name) || null,
      responseModel: str(other.upstream_model_name || other.response_model_name || other.response_model || other.upstream_model) || null,
      promptTokens: firstFinite(item.prompt_tokens),
      completionTokens: firstFinite(item.completion_tokens),
      cacheTokens: firstFinite(other.cache_tokens, other.cache_read_tokens, other.cached_tokens, item.cache_tokens),
      cost: category === 'consume' ? amount : null,
      amount,
      currency,
      ok: category === 'consume' ? true : category === 'error' ? false : null,
      kind,
      category,
    }
  })
  const total = firstFinite(data?.total)
  return { rows, total: total === null ? rows.length : Math.max(0, Math.floor(total)) }
}

// 站点个人日志：GET /api/log/self（需面板令牌，sk- Key 查不了）。
// startTs/endTs 为秒级时间戳。无面板令牌返回 {ok:false, reason:'no-panel'}。
export async function fetchSiteLogs({
  vendor, panelToken, panelUserId, fetchImpl, timeoutMs = 8000,
  page = 1, pageSize = 20, startTs, endTs, model,
} = {}) {
  const setup = panelSetup({ vendor, panelToken, panelUserId, fetchImpl })
  if (!setup) {
    return typeof fetchImpl === 'function'
      ? { ok: false, reason: 'no-panel' }
      : { ok: false, reason: 'network' }
  }
  const ms = boundedTimeout(timeoutMs)
  const safePage = Math.max(1, Math.floor(finiteOrNull(page) ?? 1))
  const safePageSize = Math.max(1, Math.min(100, Math.floor(finiteOrNull(pageSize) ?? 20)))
  const params = new URLSearchParams({
    p: String(safePage), page_size: String(safePageSize), type: '0',
  })
  const start = finiteOrNull(startTs)
  const end = finiteOrNull(endTs)
  if (start !== null && start > 0) params.set('start_timestamp', String(Math.floor(start)))
  if (end !== null && end > 0) params.set('end_timestamp', String(Math.floor(end)))
  if (str(model)) params.set('model_name', str(model))
  const currency = vendorBalanceConfig(vendor || {}).currency
  try {
    const [logs, divisor] = await Promise.all([
      getPanelJson(fetchImpl, setup.origin + '/api/log/self?' + params.toString(), setup.headers, ms),
      resolveQuotaDivisor({ origin: setup.origin, vendor, fetchImpl, timeoutMs: ms }),
    ])
    if (!logs.ok) return { ok: false, reason: 'http', status: logs.status }
    if (logs.json?.success === false) return { ok: false, reason: 'parse', status: logs.status }
    const parsed = parseSiteLogRows(logs.json, { divisor, currency })
    if (!parsed) return { ok: false, reason: 'parse', status: logs.status }
    return {
      ok: true, rows: parsed.rows, total: parsed.total,
      page: safePage, pageSize: safePageSize,
      pages: parsed.total ? Math.ceil(parsed.total / safePageSize) : 0,
      currency, status: logs.status,
    }
  } catch { return { ok: false, reason: 'network' } }
}

// ---- 多 Key 余额合并 ----------------------------------------------------

// 同站多份查询结果合并。账户级余额（account/billing/manual）同 accountId、
// 或用户已确认合并（mergeConfirmed）时只取一份，不重复加总；未确认且多份
// 身份不同/不明时返回 separate 列表、total:null，让用户确认是不是同一账户。
// token 额度单独列 tokenQuotas，永不当账户余额；unlimited-token 只记数，
// 不算无限余额。不同币种永不合并成一个 total。
export function mergeSiteBalances(results, mergeConfirmed = false) {
  const list = (Array.isArray(results) ? results : []).filter(r => r && typeof r === 'object')
  const failures = []
  const tokenQuotas = []
  const accountResults = []
  let unlimitedTokenCount = 0
  for (const result of list) {
    const tag = {
      ...(str(result.vendorId) ? { vendorId: str(result.vendorId) } : {}),
      ...(str(result.keyId) ? { keyId: str(result.keyId) } : {}),
    }
    if (!result.ok || finiteOrNull(result.remaining) === null) {
      if (result.reason === 'unlimited-token') unlimitedTokenCount++
      failures.push({
        ...tag, reason: str(result.reason) || 'network',
        status: finiteOrNull(result.status) === null ? null : Math.floor(Number(result.status)),
      })
      continue
    }
    const entry = {
      ...tag,
      remaining: Number(result.remaining),
      currency: str(result.currency).slice(0, 4) || '¥',
      source: BALANCE_SOURCES.includes(result.source) ? result.source : 'account',
      accountId: result.accountId === null || result.accountId === undefined ? null : result.accountId,
      ...(str(result.username) ? { username: str(result.username) } : {}),
      ...(str(result.at) ? { at: str(result.at) } : {}),
    }
    if (entry.source === 'token') tokenQuotas.push(entry)
    else accountResults.push(entry)
  }
  // 同一账户多份时取最新一份；时间相同/缺失取较小值（低余额提醒宁可早报）。
  const pickOne = (entries) => [...entries].sort((a, b) =>
    str(b.at).localeCompare(str(a.at)) || a.remaining - b.remaining)[0]
  const currencies = [...new Set(accountResults.map(e => e.currency))]
  let balances = []
  let merged = false
  if (accountResults.length === 1) {
    balances = accountResults
    merged = true
  } else if (accountResults.length > 1 && currencies.length === 1) {
    const ids = accountResults.map(e => e.accountId)
    const sameAccount = ids.every(id => id !== null && String(id) === String(ids[0]))
    const knownIds = new Set(ids.filter(id => id !== null).map(String))
    // 已知账户 ID 不同 = 不同账户，用户勾了合并也不合并、不取一份冒充。
    if (sameAccount || (mergeConfirmed === true && knownIds.size <= 1)) {
      balances = [pickOne(accountResults)]
      merged = true
    } else {
      balances = accountResults
    }
  } else if (accountResults.length > 1) {
    // 多币种：同币种同账户先去重，币种之间不合并。
    const groups = new Map()
    for (const entry of accountResults) {
      const key = entry.currency + '|' + (entry.accountId === null ? '?' + groups.size : String(entry.accountId))
      groups.set(key, [...(groups.get(key) || []), entry])
    }
    balances = [...groups.values()].map(pickOne)
    merged = false
  }
  const total = merged && balances.length === 1 ? balances[0].remaining : null
  return {
    merged,
    total,
    remaining: total,
    currency: total === null ? null : balances[0].currency,
    balances,
    separate: merged ? [] : balances,
    tokenQuotas,
    unlimitedTokenCount,
    failures,
  }
}

// ---- 费用汇总与记录筛选 -------------------------------------------------

const dayKey = (date) =>
  date.getFullYear() + '-' + String(date.getMonth() + 1).padStart(2, '0') + '-' + String(date.getDate()).padStart(2, '0')

const blankCostBucket = () => ({
  calls: 0, ok: 0, failed: 0,
  // balanceCost 旧名保留兼容，恒为 0：本地记录没有账单结算真实扣费。
  balanceCost: 0, settledCost: 0, estimateCost: 0,
  balanceCalls: 0, estimateCalls: 0, unknownCalls: 0, subscriptionCalls: 0,
  accountChange: 0, accountChangeCalls: 0,
})

// 按币种分别统计今日 / 近 7 天（含今天）/ 本月 / 全部。本地记录只有
// 估算费用与账户变化，真实扣费只认站点账单消费行，不在这里产生；
// 不同币种永不相加。无币种的 usage 行归 '' 组（只数调用，不编币种）。
export function summarizeLedgerCosts(records, now = new Date()) {
  const rows = (Array.isArray(records) ? records : []).map(normalizeLedgerCallRow).filter(Boolean)
  const today = dayKey(now)
  const month = today.slice(0, 7)
  const weekStart = dayKey(new Date(now.getFullYear(), now.getMonth(), now.getDate() - 6))
  const byCurrency = new Map()
  for (const row of rows) {
    let entry = byCurrency.get(row.currency)
    if (!entry) {
      entry = {
        currency: row.currency,
        today: blankCostBucket(), last7Days: blankCostBucket(),
        month: blankCostBucket(), total: blankCostBucket(),
      }
      byCurrency.set(row.currency, entry)
    }
    const date = dayKey(new Date(row.at))
    const buckets = [entry.total]
    if (date === today) buckets.push(entry.today)
    if (date >= weekStart && date <= today) buckets.push(entry.last7Days)
    if (date.startsWith(month)) buckets.push(entry.month)
    for (const bucket of buckets) {
      bucket.calls++
      if (row.ok === true) bucket.ok++
      else if (row.ok === false) bucket.failed++
      if (row.subscription) {
        // 订阅只计 Token/次数，不进估算也不算未知费用（修39/46）。
        bucket.subscriptionCalls++
      } else if (row.cost !== null && row.costSource === 'estimate') {
        bucket.estimateCost += row.cost
        bucket.estimateCalls++
      } else {
        bucket.unknownCalls++
      }
      if (row.balanceChange !== null) {
        bucket.accountChange += row.balanceChange
        bucket.accountChangeCalls++
        bucket.balanceCalls++
      }
    }
  }
  return {
    currencies: [...byCurrency.values()].sort((a, b) => a.currency.localeCompare(b.currency)),
    totalCalls: rows.length,
  }
}

const boundTime = (value, endOfDay) => {
  if (value === null || value === undefined || value === '') return null
  if (typeof value === 'number' && Number.isFinite(value)) return value
  const s = str(value)
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) {
    const t = Date.parse(s + (endOfDay ? 'T23:59:59.999' : 'T00:00:00'))
    return Number.isNaN(t) ? null : t
  }
  const t = Date.parse(s)
  return Number.isNaN(t) ? null : t
}

// 本地调用记录筛选 + 分页：供应商（可多选）/ 助手 / 模型（不分大小写
// 子串）/ 时间范围（含边界，日期型 to 按当天结束）。按时间倒序。
// 旧记录没有 assistantId 时该字段为空串，按助手筛自然不命中，不冒充。
export function filterLedgerCalls(records, { vendorIds, recordIds, assistantId, model, from, to, page = 1, pageSize = 20 } = {}) {
  const vendorSet = new Set(
    (Array.isArray(vendorIds) ? vendorIds : (vendorIds ? [vendorIds] : [])).map(str).filter(Boolean),
  )
  const recordSet = recordIds ? new Set((Array.isArray(recordIds) ? recordIds : [recordIds]).map(str)) : null
  const wantAssistant = str(assistantId)
  const wantModel = str(model).toLowerCase()
  const fromMs = boundTime(from, false)
  const toMs = boundTime(to, true)
  const rows = (Array.isArray(records) ? records : [])
    .map(normalizeLedgerCallRow)
    .filter(Boolean)
    .filter(row => recordSet ? recordSet.has(row.id) : (!vendorSet.size || vendorSet.has(row.vendorId)))
    .filter(row => !wantAssistant || row.assistantId === wantAssistant)
    .filter(row => !wantModel || row.model.toLowerCase().includes(wantModel))
    .filter(row => {
      const t = Date.parse(row.at)
      return (fromMs === null || t >= fromMs) && (toMs === null || t <= toMs)
    })
    .sort((a, b) => b.at.localeCompare(a.at))
  const safePageSize = Math.max(1, Math.min(200, Math.floor(finiteOrNull(pageSize) ?? 20)))
  const pages = rows.length ? Math.ceil(rows.length / safePageSize) : 0
  const safePage = Math.min(Math.max(1, Math.floor(finiteOrNull(page) ?? 1)), Math.max(1, pages))
  return {
    rows: rows.slice((safePage - 1) * safePageSize, safePage * safePageSize),
    total: rows.length, page: safePage, pages, pageSize: safePageSize,
  }
}

// 本地估算（删6接上 + 并16唯一价格源）：优先统一价格源
// （助手+渠道+模型），没有再用供应商「估算单价（元/次）」；
// 都没有就是未知费用，显示「未提供」，不冒充 0（修39）。
// 订阅/额度类不估算；旧记录自带 estimate 保留。真实扣费只认
// 站点账单，这里永远只标估算，币种随价格/供应商配置走不混加。
export function applyLedgerEstimates(records, { pricing = {}, vendors = [] } = {}) {
  const vendorById = new Map((vendors || []).map(v => [v.id, v]))
  return (Array.isArray(records) ? records : []).map(raw => {
    const row = normalizeLedgerCallRow(raw)
    if (!row) return raw
    if (row.subscription || row.sourceType === 'credits')
      return { ...row, cost: null, costSource: 'unknown', currency: '' }
    if (row.cost !== null && row.costSource === 'estimate') return row
    const price = lookupLedgerPrice(pricing, row.assistantId, row.vendorId, row.model, false)
    const priced = priceCost(price, {
      calls: 1, promptTokens: row.promptTokens,
      completionTokens: row.completionTokens, cachedTokens: row.cacheTokens,
    })
    if (priced && priced.kind === 'estimate')
      return { ...row, cost: priced.cost, costSource: 'estimate', currency: priced.currency }
    const vendor = vendorById.get(row.vendorId)
    if (vendor) {
      const config = vendorBalanceConfig(vendor)
      if (config.estimatePerCall > 0)
        return { ...row, cost: config.estimatePerCall, costSource: 'estimate', currency: config.currency }
    }
    return { ...row, cost: null, costSource: 'unknown', currency: '' }
  })
}
