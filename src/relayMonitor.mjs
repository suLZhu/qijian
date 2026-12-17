// 中转站监控：余额查询（可配置路径 + 字段映射）+ 每次调用的真实扣费记录。
//
// 背景：酒栈 / 萨摩耶耶这类中转站多为 New API 类面板，动态计费时按标价估算不准。
// 做法：调用前、调用后各查一次余额接口，差额记为真实扣费；查不到（无接口 /
// 失败 / 异步结算未落账）就按用户填的估算单价记，并标注来源，绝不阻塞主调用。
//
// 安全边界：记录里只有供应商名 / 域名 / 模型 / 金额 / 耗时，永不写 Key、
// 完整 URL 或查询参数；余额配置本身不含凭证（复用供应商已有的 Key）。
// 并发调用时差额会串账（两笔同时扣），这是余额差额法的固有限制，记录里
// 用 costSource 标注来源，界面上如实说明。

const str = (v) => String(v ?? '').trim()
const num = (v, fallback = 0) => {
  const n = Number(v)
  return Number.isFinite(n) ? n : fallback
}

export const RELAY_MONITOR_KEY = 'ai-home.relayMonitor.v1'
export const RELAY_MONITOR_CHANGED = 'qijian:relay-monitor'
export const MAX_RELAY_RECORDS = 2000

// 余额接口预设。New API 的 token 用量接口用 sk- Key 即可查，返回 quota 单位
// （默认 500000 quota = 1 美元，各站可改除数）；/api/user/self 需要面板登录态
// 或系统访问令牌，sk- Key 多半查不了，列出来供能用的站选；OpenAI 兼容
// billing 只给额度上限字段时，剩余会偏高，界面注明。查不到的站改「自定义」
// 填自己面板的路径与字段，栖间不编造接口。
export const BALANCE_PRESETS = [
  { id: 'newapi-token', label: 'New API · Token 用量（sk- Key）', path: '/api/usage/token/', field: 'data.total_available', usedField: '', divisor: 500000, currency: '$' },
  { id: 'newapi-self', label: 'New API · 用户余额（需面板令牌）', path: '/api/user/self', field: 'data.quota', usedField: '', divisor: 500000, currency: '$' },
  { id: 'openai-billing', label: 'OpenAI 兼容 · billing 额度', path: '/v1/dashboard/billing/subscription', field: 'hard_limit_usd', usedField: '', divisor: 1, currency: '$' },
  { id: 'custom', label: '自定义路径与字段', path: '', field: '', usedField: '', divisor: 1, currency: '¥' },
]

export function balancePreset(id) {
  return BALANCE_PRESETS.find(p => p.id === id) || BALANCE_PRESETS[0]
}

// 供应商上的余额监控配置。旧数据没有 balance 字段：自定义供应商（中转站）
// 默认开、预置官方供应商与订阅默认关，用户在供应商设置里可改，改过就按保存值。
export function normalizeBalanceConfig(raw, defaultEnabled = false) {
  const preset = balancePreset(str(raw?.preset) || 'newapi-token')
  const has = raw && typeof raw === 'object'
  return {
    enabled: has ? raw.enabled === true : !!defaultEnabled,
    preset: preset.id,
    path: str(raw?.path) || preset.path,
    field: str(raw?.field) || preset.field,
    usedField: str(raw?.usedField),
    divisor: Math.max(0.000001, num(raw?.divisor, preset.divisor) || preset.divisor),
    currency: str(raw?.currency).slice(0, 4) || preset.currency,
    estimatePerCall: Math.max(0, num(raw?.estimatePerCall)),
  }
}

// 本机接口（Ollama / 本地联调 mock）不是中转站，默认不查余额；
// 用户显式打开开关时仍按保存值查。
export function isLoopbackEndpoint(endpoint) {
  try {
    const host = new URL(str(endpoint)).hostname.toLowerCase()
    return host === 'localhost' || host.endsWith('.localhost') || host === '127.0.0.1' || host === '::1' || host === '[::1]'
  } catch { return false }
}

export function vendorBalanceConfig(vendor) {
  if (!vendor || vendor.subscription || vendor.subscriptionChannel || vendor.subscriptionAccountId) {
    return normalizeBalanceConfig(vendor?.balance, false)
  }
  return normalizeBalanceConfig(vendor.balance, !vendor.builtin && !isLoopbackEndpoint(vendor.endpoint))
}

// 余额接口地址：路径以 / 开头时拼到站点根（New API 接口都在根下，不在 /v1 下）；
// 相对路径拼到 Base URL 去掉 /v1 后面。只允许同源 http/https，不带查询串里的凭证。
export function balanceRequestUrl(vendor, config = vendorBalanceConfig(vendor)) {
  const path = str(config?.path)
  if (!path || /[\s\\]/.test(path)) return ''
  let base
  try { base = new URL(str(vendor?.endpoint)) } catch { return '' }
  if (!['http:', 'https:'].includes(base.protocol) || base.username || base.password) return ''
  try {
    const url = path.startsWith('/')
      ? new URL(path, base.origin)
      : new URL(path, base.origin + base.pathname.replace(/\/v\d+(?:[.-]\w+)?\/?$/i, '/').replace(/\/?$/, '/'))
    if (url.origin !== base.origin || url.username || url.password) return ''
    return url.href
  } catch { return '' }
}

function fieldValue(json, field) {
  let cur = json
  for (const part of str(field).split('.').filter(Boolean)) {
    if (!cur || typeof cur !== 'object') return null
    cur = cur[part]
  }
  const n = Number(cur)
  return Number.isFinite(n) ? n : null
}

// 剩余余额 = (field - usedField) / divisor。字段缺失返回 null，不猜。
export function parseBalanceValue(json, config) {
  const total = fieldValue(json, config?.field)
  if (total === null) return null
  const used = config?.usedField ? fieldValue(json, config.usedField) : 0
  if (used === null) return null
  const divisor = Math.max(0.000001, num(config?.divisor, 1) || 1)
  return (total - used) / divisor
}

// 查一次余额。永不抛错、永不把 Key 或上游原文带进结果；超时/失败返回 ok:false，
// 调用方据此走估算，不阻塞主调用。
export async function fetchVendorBalance({ vendor, key, fetchImpl, timeoutMs = 2500 } = {}) {
  const config = vendorBalanceConfig(vendor)
  const url = balanceRequestUrl(vendor, config)
  if (!config.enabled || !url || !str(key) || typeof fetchImpl !== 'function') {
    return { ok: false, remaining: null, currency: config.currency }
  }
  const controller = typeof AbortController !== 'undefined' ? new AbortController() : null
  const timer = controller ? setTimeout(() => controller.abort(), Math.max(300, Math.min(10000, timeoutMs))) : null
  try {
    const response = await fetchImpl(url, {
      method: 'GET',
      headers: { Authorization: 'Bearer ' + str(key), Accept: 'application/json' },
      credentials: 'omit',
      redirect: 'error',
      timeoutMs: Math.max(300, Math.min(10000, timeoutMs)),
      ...(controller ? { signal: controller.signal } : {}),
    })
    if (!response?.ok) return { ok: false, remaining: null, currency: config.currency, status: Number(response?.status) || 0 }
    const json = await response.json().catch(() => null)
    const remaining = parseBalanceValue(json, config)
    if (remaining === null) return { ok: false, remaining: null, currency: config.currency, status: response.status }
    return { ok: true, remaining, currency: config.currency, status: response.status }
  } catch {
    return { ok: false, remaining: null, currency: config.currency }
  } finally {
    if (timer) clearTimeout(timer)
  }
}

// 调用前快照：计划里每家（去重、只查开了余额监控的）并行查一次。
// entries: [{vendor, key}]。返回 Map vendorId -> {ok, remaining, currency}。
export async function snapshotBalances(entries, fetchImpl, timeoutMs = 2500) {
  const byVendor = new Map()
  for (const entry of Array.isArray(entries) ? entries : []) {
    const vendor = entry?.vendor
    if (!vendor?.id || byVendor.has(vendor.id)) continue
    if (!vendorBalanceConfig(vendor).enabled) continue
    byVendor.set(vendor.id, entry)
  }
  const out = new Map()
  await Promise.all([...byVendor.values()].map(async (entry) => {
    out.set(entry.vendor.id, await fetchVendorBalance({ vendor: entry.vendor, key: entry.key, fetchImpl, timeoutMs }))
  }))
  return out
}

// 从聚合/线路计划里挑出要查余额的供应商（订阅线路不查，Key 用计划里那把）。
export function relayBalanceEntries(routes, vendors) {
  const byId = new Map((Array.isArray(vendors) ? vendors : []).map(v => [v.id, v]))
  const entries = []
  for (const route of Array.isArray(routes) ? routes : []) {
    if (!route || route.source === 'subscription') continue
    const vendor = byId.get(route.vendorId)
    const key = Array.isArray(route.apiKeys) ? route.apiKeys[0] : ''
    if (vendor && key) entries.push({ vendor, key })
  }
  return entries
}

function siteOf(endpoint) {
  try {
    const url = new URL(str(endpoint))
    return /^https?:$/.test(url.protocol) ? url.host : ''
  } catch { return '' }
}

// 把一次调用的各节点尝试整理成监控记录（纯函数，可测）。
// attempts: [{vendorId, vendorName, endpoint, model, ok, status, latencyMs}]
// before/after: snapshotBalances 的 Map。成功节点：差额 > 0 记真实扣费；
// 差额为 0（异步结算未落账 / 并发串账）或查不到，按估算单价记并标注；
// 没填估算单价就记未知，不编数字。失败节点不记费用。
export function buildRelayRecords({ attempts = [], before = new Map(), after = new Map(), vendors = [], kind = 'chat', at = new Date().toISOString() } = {}) {
  const byId = new Map((Array.isArray(vendors) ? vendors : []).map(v => [v.id, v]))
  return (Array.isArray(attempts) ? attempts : []).filter(a => a && a.vendorId).map((a) => {
    const vendor = byId.get(a.vendorId)
    const config = vendorBalanceConfig(vendor || {})
    const b = before.get(a.vendorId)
    const af = after.get(a.vendorId)
    let cost = null
    let costSource = 'unknown'
    if (a.ok) {
      const delta = b?.ok && af?.ok ? b.remaining - af.remaining : null
      if (delta !== null && delta > 0) {
        cost = delta
        costSource = 'balance'
      } else if (config.estimatePerCall > 0) {
        cost = config.estimatePerCall
        costSource = 'estimate'
      }
    }
    return {
      id: 'relay-' + Math.random().toString(36).slice(2, 10) + '-' + Date.parse(at || '') ,
      at: str(at) || new Date().toISOString(),
      kind: kind === 'image' ? 'image' : 'chat',
      vendorId: str(a.vendorId).slice(0, 80),
      vendorName: str(a.vendorName || vendor?.name || a.vendorId).slice(0, 60),
      site: siteOf(a.endpoint || vendor?.endpoint),
      model: str(a.model).slice(0, 160),
      ok: a.ok === true,
      status: Math.max(0, Math.floor(num(a.status))),
      latencyMs: Math.max(0, Math.round(num(a.latencyMs))),
      cost,
      costSource,
      currency: config.currency,
      balanceAfter: af?.ok ? af.remaining : null,
    }
  })
}

export function normalizeRelayRecord(raw) {
  if (!raw || typeof raw !== 'object') return null
  const vendorId = str(raw.vendorId).slice(0, 80)
  const at = str(raw.at)
  if (!vendorId || !at || Number.isNaN(Date.parse(at))) return null
  const cost = raw.cost === null || raw.cost === undefined ? null : num(raw.cost, NaN)
  return {
    id: str(raw.id).slice(0, 80) || vendorId + '-' + at,
    at,
    kind: raw.kind === 'image' ? 'image' : 'chat',
    vendorId,
    vendorName: str(raw.vendorName).slice(0, 60) || vendorId,
    site: str(raw.site).slice(0, 120),
    model: str(raw.model).slice(0, 160),
    ok: raw.ok === true,
    status: Math.max(0, Math.floor(num(raw.status))),
    latencyMs: Math.max(0, Math.round(num(raw.latencyMs))),
    cost: Number.isFinite(cost) ? Math.max(0, cost) : null,
    costSource: ['balance', 'estimate'].includes(raw.costSource) ? raw.costSource : 'unknown',
    currency: str(raw.currency).slice(0, 4) || '¥',
    balanceAfter: raw.balanceAfter === null || raw.balanceAfter === undefined || !Number.isFinite(Number(raw.balanceAfter))
      ? null : Number(raw.balanceAfter),
  }
}

export function readRelayCalls(storage) {
  try {
    const rows = JSON.parse(storage?.getItem(RELAY_MONITOR_KEY) || '[]')
    return (Array.isArray(rows) ? rows : []).map(normalizeRelayRecord).filter(Boolean).slice(-MAX_RELAY_RECORDS)
  } catch { return [] }
}

export function recordRelayCalls(storage, records) {
  const clean = (Array.isArray(records) ? records : []).map(normalizeRelayRecord).filter(Boolean)
  if (!clean.length || !storage) return []
  try {
    const next = [...readRelayCalls(storage), ...clean].slice(-MAX_RELAY_RECORDS)
    storage.setItem(RELAY_MONITOR_KEY, JSON.stringify(next))
    if (typeof window !== 'undefined') window.dispatchEvent(new CustomEvent(RELAY_MONITOR_CHANGED))
    return clean
  } catch { return [] }
}

const dayKey = (date) => date.getFullYear() + '-' + String(date.getMonth() + 1).padStart(2, '0') + '-' + String(date.getDate()).padStart(2, '0')

// 汇总：每家今日 / 本月花费、调用数、成功率、最近余额、平均耗时；
// 最近 14 天每日花费（柱状图数据）。花费只统计有金额的记录，
// 并分开标注真实扣费与估算的笔数，界面据此如实展示。
export function summarizeRelayCalls(records, now = new Date()) {
  const rows = (Array.isArray(records) ? records : []).map(normalizeRelayRecord).filter(Boolean)
    .sort((a, b) => a.at.localeCompare(b.at))
  const today = dayKey(now)
  const month = today.slice(0, 7)
  const byVendor = new Map()
  const days = []
  for (let i = 13; i >= 0; i--) {
    const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() - i)
    days.push({ date: dayKey(d), cost: 0, calls: 0 })
  }
  const dayMap = new Map(days.map(d => [d.date, d]))
  const blank = () => ({ cost: 0, calls: 0, ok: 0, balanceCalls: 0, estimateCalls: 0 })
  for (const row of rows) {
    let v = byVendor.get(row.vendorId)
    if (!v) {
      v = {
        vendorId: row.vendorId, vendorName: row.vendorName, site: row.site, currency: row.currency,
        today: blank(), month: blank(), total: blank(),
        lastBalance: null, lastBalanceAt: '', latencyTotal: 0, lastAt: '', lastModel: '',
      }
      byVendor.set(row.vendorId, v)
    }
    v.vendorName = row.vendorName || v.vendorName
    if (row.site) v.site = row.site
    v.currency = row.currency || v.currency
    v.lastAt = row.at
    v.lastModel = row.model || v.lastModel
    if (row.balanceAfter !== null) { v.lastBalance = row.balanceAfter; v.lastBalanceAt = row.at }
    if (row.latencyMs > 0) v.latencyTotal += row.latencyMs
    const date = dayKey(new Date(row.at))
    const buckets = [v.total]
    if (date === today) buckets.push(v.today)
    if (date.startsWith(month)) buckets.push(v.month)
    for (const bucket of buckets) {
      bucket.calls++
      if (row.ok) bucket.ok++
      if (row.cost !== null) {
        bucket.cost += row.cost
        if (row.costSource === 'balance') bucket.balanceCalls++
        else if (row.costSource === 'estimate') bucket.estimateCalls++
      }
    }
    const day = dayMap.get(date)
    if (day) {
      day.calls++
      if (row.cost !== null) day.cost += row.cost
    }
  }
  const vendors = [...byVendor.values()].map(v => ({
    ...v,
    avgLatencyMs: v.total.calls ? Math.round(v.latencyTotal / v.total.calls) : 0,
    successRate: v.total.calls ? v.total.ok / v.total.calls : null,
    todayRate: v.today.calls ? v.today.ok / v.today.calls : null,
    monthRate: v.month.calls ? v.month.ok / v.month.calls : null,
  })).sort((a, b) => b.lastAt.localeCompare(a.lastAt))
  return { vendors, days, recent: rows.slice(-30).reverse(), totalCalls: rows.length }
}
