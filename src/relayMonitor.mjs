// 中转站余额查询（可配置路径 + 字段映射）+ 账户变化记录。
//
// 背景：酒栈 / 萨摩耶耶这类中转站多为 New API 类面板，动态计费时按标价估算不准。
// 调用前、调用后余额差只说明这段时间账户变了多少：可能混入并发调用、
// 充值、退款与异步结算，绝不分摊到某次调用、绝不标真实扣费。真实扣费
// 只认站点账单结算（/api/log/self 消费行）；本地估算单价单独标注。
//
// 安全边界：记录里只有供应商名 / 域名 / 模型 / 金额 / 耗时，永不写 Key、
// 完整 URL 或查询参数；余额配置本身不含凭证（复用供应商已有的 Key）。
// 同一窗口多笔尝试只在第一条记录上记一次 balanceChange，不重复分摊。

import { ordinaryRestoreWriteError } from './restoreWriteGate.mjs'

const str = (v) => String(v ?? '').trim()
const num = (v, fallback = 0) => {
  const n = Number(v)
  return Number.isFinite(n) ? n : fallback
}

export const RELAY_MONITOR_KEY = 'ai-home.relayMonitor.v1'
export const RELAY_MONITOR_CHANGED = 'qijian:relay-monitor'
export const MAX_RELAY_RECORDS = 2000

// 余额接口预设（2026-12-19 网上核对 New API 类面板与小米官方文档）：
// - New API token 用量：GET /api/usage/token/（末尾斜杠别丢），sk- Key 即可查，
//   data.total_available 是这把令牌的剩余额度（quota 单位，默认 500000 = 1 单位
//   货币，各站可改，主动查询时读 /api/status 的 quota_per_unit）；部分站点还会
//   返回 data.user_quota（账户余额）；unlimited_quota=true 只说明令牌不限额，
//   不等于账户有钱，此时如实报查不到，不拿令牌额度冒充账户余额。
// - New API 用户余额：GET /api/user/self 读 data.quota，但要用面板系统访问
//   令牌（PAT）+ New-Api-User 头，sk- Key 查不了（401 是站点设计），列出来
//   供把面板令牌填进 Key 栏的站选。
// - 小米 MiMo 官方：GET /v1/platform/balance，sk- Key 即可查，
//   balance_infos[0].total_available 是总可用余额（元，字符串）。小米不是
//   New API 面板，旧默认预设对它永远查不到——官方域名自动切这个预设。
// - OpenAI 兼容 billing：subscription 的 hard_limit_usd 是额度上限不是余额，
//   主动查询回退时要减 usage 的 total_usage/100 才算剩余。
// 查不到的站改「自定义」填自己面板的路径与字段，栖间不编造接口。
export const BALANCE_PRESETS = [
  { id: 'newapi-token', label: 'New API · Token 用量（sk- Key）', path: '/api/usage/token/', field: 'data.total_available', usedField: '', divisor: 500000, currency: '$' },
  { id: 'newapi-self', label: 'New API · 用户余额（需面板令牌）', path: '/api/user/self', field: 'data.quota', usedField: '', divisor: 500000, currency: '$' },
  { id: 'mimo-balance', label: '小米 MiMo · 官方余额（sk- Key）', path: '/v1/platform/balance', field: 'balance_infos.0.total_available', usedField: '', divisor: 1, currency: '¥' },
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

// 小米 MiMo 官方域名：余额走官方接口。只认官方 api 域名，中转站域名
// （哪怕名字叫小米）不误判；Token Plan 的 token-plan-*.xiaomimimo.com 是
// 积分制、字段未核实，不在这里猜。
export function isMimoBalanceEndpoint(endpoint) {
  try { return new URL(str(endpoint)).hostname.toLowerCase() === 'api.xiaomimimo.com' } catch { return false }
}

export function vendorBalanceConfig(vendor) {
  const config = (!vendor || vendor.subscription || vendor.subscriptionChannel || vendor.subscriptionAccountId)
    ? normalizeBalanceConfig(vendor?.balance, false)
    : normalizeBalanceConfig(vendor.balance, !vendor.builtin && !isLoopbackEndpoint(vendor.endpoint))
  // 旧数据给小米存的是默认 New API 预设，永远查不到：官方域名 + 默认预设时
  // 自动切小米官方预设（开关与估算单价保留，用户显式选的其它预设不覆盖）。
  if (config.preset === 'newapi-token' && isMimoBalanceEndpoint(vendor?.endpoint)) {
    const preset = balancePreset('mimo-balance')
    return {
      ...config, preset: preset.id, path: preset.path, field: preset.field,
      usedField: '', divisor: preset.divisor,
      currency: config.currency === '$' ? preset.currency : config.currency,
    }
  }
  return config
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

const CURRENCY_SYMBOLS = { CNY: '¥', RMB: '¥', USD: '$' }

// 解析一次余额响应，区分「账户余额 / 令牌额度 / 账单额度」，界面据此如实
// 标注，不把令牌额度说成钱包余额。字段缺失返回 remaining:null + reason，
// 不猜数字。divisorOverride 是主动查询时从 /api/status 读到的 quota_per_unit。
function parseBalanceResponse(json, config, divisorOverride) {
  const divisor = Math.max(0.000001, num(divisorOverride, 0) || num(config?.divisor, 1) || 1)
  if (config?.preset === 'newapi-token') {
    const data = json && typeof json === 'object' ? json.data : null
    if (data && typeof data === 'object') {
      const userQuota = fieldValue(data, 'user_quota')
      if (userQuota !== null) return { remaining: userQuota / divisor, source: 'account' }
      if (data.unlimited_quota === true) return { remaining: null, reason: 'unlimited-token' }
    }
    const total = fieldValue(json, config.field)
    const used = config.usedField ? fieldValue(json, config.usedField) : 0
    return total === null || used === null
      ? { remaining: null, reason: 'parse' }
      : { remaining: (total - used) / divisor, source: 'token' }
  }
  const total = fieldValue(json, config?.field)
  if (total === null) return { remaining: null, reason: 'parse' }
  const used = config?.usedField ? fieldValue(json, config.usedField) : 0
  if (used === null) return { remaining: null, reason: 'parse' }
  const out = {
    remaining: (total - used) / divisor,
    source: config?.preset === 'openai-billing' ? 'billing' : 'account',
  }
  if (config?.preset === 'mimo-balance') {
    const currency = str(json?.balance_infos?.[0]?.currency).toUpperCase()
    if (CURRENCY_SYMBOLS[currency]) out.currency = CURRENCY_SYMBOLS[currency]
  }
  return out
}

// 剩余余额 = (field - usedField) / divisor。字段缺失返回 null，不猜。
export function parseBalanceValue(json, config) {
  return parseBalanceResponse(json, config).remaining
}

// 查不到时给界面的一句实话（不编数字、不甩锅）。result 是 fetchVendorBalance
// 的返回值或 {reason,status}。
export function balanceFailureText(result) {
  switch (result?.reason) {
    case 'unlimited-token':
      return '这把 Key 不限额，但账户余额查不到（要面板系统访问令牌查 /api/user/self），别把令牌不限额当成账户有钱。'
    case 'no-key': return '没填 API Key，查不了余额。'
    case 'disabled': return '这家没开余额监控。'
    case 'bad-url': return '供应商地址或余额路径不对，拼不出查询地址。'
    case 'http':
      return '余额接口返回 HTTP ' + (Number(result.status) || '?')
        + (result.status === 401 || result.status === 403
          ? '（Key 不被这个接口认：/api/user/self 要面板令牌，sk- Key 查不了）' : '')
        + '，这次没查到。'
    case 'parse': return '接口有响应，但没返回余额字段（可能不是这类面板，去供应商页换预设或填自定义路径/字段）。'
    case 'network': return '没连上余额接口（网络或站点拦截），这次没查到。'
    default: return '这次没查到余额。'
  }
}

// 查一次余额。永不抛错、永不把 Key 或上游原文带进结果。
// - 默认（调用前后快照）：只查配置的那一个接口，快、省请求（New API 对
//   /api/usage/token/ 有关键限流，聊天前后各查一次已是上限，别再叠探活）。
// - probe=true（用户点开余额面板主动查）：New API 预设先并行读 /api/status
//   的 quota_per_unit 换算（用户改过除数则尊重用户值）；token 接口 404/405
//   （旧站没这个接口）或连不上（/api/* 被拦）时，回退 OpenAI 兼容 billing
//   双接口算剩余。401/402/429 不回退——那是 Key/余额/限流问题，换接口没用。
// - force=true：用户显式点开面板查，忽略「调用前后查余额」开关（开关管的
//   是自动快照，不是禁止用户手动查）。
// 返回 {ok, remaining, currency, status?, source?, reason?}，source 区分
// account（账户余额）/ token（令牌额度）/ billing（账单额度）。
export async function fetchVendorBalance({ vendor, key, fetchImpl, timeoutMs = 2500, probe = false, force = false } = {}) {
  const config = vendorBalanceConfig(vendor)
  const fail = (reason, status) => ({
    ok: false, remaining: null, currency: config.currency, reason,
    ...(status ? { status } : {}),
  })
  if (!force && !config.enabled) return fail('disabled')
  if (!str(key)) return fail('no-key')
  const url = balanceRequestUrl(vendor, config)
  if (!url) return fail('bad-url')
  if (typeof fetchImpl !== 'function') return fail('network')
  const boundedMs = Math.max(300, Math.min(10000, timeoutMs))
  const getJson = async (target, auth) => {
    const controller = typeof AbortController !== 'undefined' ? new AbortController() : null
    const timer = controller ? setTimeout(() => controller.abort(), boundedMs) : null
    try {
      const response = await fetchImpl(target, {
        method: 'GET',
        headers: { ...(auth ? { Authorization: 'Bearer ' + str(key) } : {}), Accept: 'application/json' },
        credentials: 'omit',
        redirect: 'error',
        timeoutMs: boundedMs,
        ...(controller ? { signal: controller.signal } : {}),
      })
      const status = Number(response?.status) || 0
      if (!response?.ok) return { ok: false, status, json: null }
      return { ok: true, status, json: await response.json().catch(() => null) }
    } finally {
      if (timer) clearTimeout(timer)
    }
  }
  // billing 回退：hard_limit_usd 是上限，必须减 total_usage/100；任一字段
  // 缺失就不报（只报上限会把余额说高）。
  const billingFallback = async () => {
    const subUrl = balanceRequestUrl(vendor, { ...config, path: '/v1/dashboard/billing/subscription' })
    const usageUrl = balanceRequestUrl(vendor, { ...config, path: '/v1/dashboard/billing/usage' })
    if (!subUrl || !usageUrl) return null
    try {
      const [sub, usage] = await Promise.all([getJson(subUrl, true), getJson(usageUrl, true)])
      if (!sub.ok || !usage.ok) return null
      const hard = fieldValue(sub.json, 'hard_limit_usd')
      const used = fieldValue(usage.json, 'total_usage')
      if (hard === null || used === null) return null
      return { ok: true, remaining: hard - used / 100, currency: '$', status: sub.status, source: 'billing' }
    } catch { return null }
  }
  const canFallback = probe && config.preset === 'newapi-token'
  try {
    let divisorOverride = 0
    const statusPromise = (probe && config.preset.startsWith('newapi-') && config.divisor === 500000)
      ? getJson(balanceRequestUrl(vendor, { ...config, path: '/api/status' }), false).catch(() => null)
      : null
    const primary = await getJson(url, true)
    if (!primary.ok) {
      if (canFallback && (primary.status === 404 || primary.status === 405)) {
        const fallback = await billingFallback()
        if (fallback) return fallback
      }
      return fail('http', primary.status)
    }
    if (statusPromise) {
      const status = await statusPromise
      const perUnit = status?.ok ? fieldValue(status.json, 'data.quota_per_unit') : null
      if (perUnit !== null && perUnit > 0) divisorOverride = perUnit
    }
    const parsed = parseBalanceResponse(primary.json, config, divisorOverride)
    if (parsed.remaining === null) return fail(parsed.reason || 'parse', primary.status)
    return {
      ok: true, remaining: parsed.remaining, source: parsed.source,
      currency: parsed.currency || config.currency, status: primary.status,
    }
  } catch {
    if (canFallback) {
      const fallback = await billingFallback()
      if (fallback) return fallback
    }
    return fail('network')
  }
}

// 余额面板要列的家：开了余额监控且填了 Key 的供应商，加上已有使用日志的
// 家（哪怕监控关了/供应商已删，日志还在就如实列，查不了就说原因）。
// summaryVendors 是 summarizeRelayCalls().vendors。返回项里的 key 只供当场
// 查询用，永不渲染、永不落盘。顺序：最近用过的在前，其余按供应商顺序。
export function activeBalanceTargets(vendors, summaryVendors = []) {
  const summaries = new Map((Array.isArray(summaryVendors) ? summaryVendors : []).map(v => [v.vendorId, v]))
  const keyOf = (vendor) => (Array.isArray(vendor?.keys) ? vendor.keys : [])
    .map((k, i) => ({ k, i }))
    .sort((a, b) => (a.k?.role === 'backup' ? 0 : 1) - (b.k?.role === 'backup' ? 0 : 1) || a.i - b.i)
    .map(x => str(x.k?.value)).find(Boolean) || ''
  const targets = []
  const seen = new Set()
  const push = (vendor, summary) => {
    const vendorId = str(vendor?.id || summary?.vendorId)
    if (!vendorId || seen.has(vendorId)) return
    seen.add(vendorId)
    const key = vendor ? keyOf(vendor) : ''
    targets.push({
      vendorId,
      vendorName: str(vendor?.name || summary?.vendorName) || vendorId,
      vendor: vendor || null,
      key,
      summary: summary || null,
      queryable: !!vendor && !!key,
      skipReason: !vendor ? '供应商已不在列表里，只剩使用日志，查不了余额。'
        : !key ? balanceFailureText({ reason: 'no-key' }) : '',
    })
  }
  const vendorById = new Map((Array.isArray(vendors) ? vendors : [])
    .filter(v => v && v.id && !v.subscription && !v.subscriptionChannel && !v.subscriptionAccountId)
    .map(v => [v.id, v]))
  for (const summary of summaries.values()) push(vendorById.get(summary.vendorId), summary)
  for (const vendor of vendorById.values()) {
    if (vendorBalanceConfig(vendor).enabled && keyOf(vendor)) push(vendor, summaries.get(vendor.id))
  }
  return targets
}

// 最近日志折叠：连续同模型/同成败/同状态码合并成一行计数（截图里 10 条
// 一模一样的 HTTP 402 只占一行），最多展示 limit 组，其余计数说明已折叠。
// rows 按时间倒序传入（最新在前）。
export function collapseRelayLogs(rows, limit = 5) {
  const list = (Array.isArray(rows) ? rows : []).filter(Boolean)
  const groups = []
  for (const row of list) {
    const last = groups[groups.length - 1]
    if (last && last.model === row.model && last.kind === row.kind
      && last.ok === row.ok && last.status === row.status) {
      last.count++
      last.firstAt = row.at
      if (row.cost !== null && row.cost !== undefined) {
        last.cost = (last.cost ?? 0) + row.cost
        if (row.costSource === 'estimate') last.costSource = 'estimate'
      }
    } else {
      groups.push({ ...row, count: 1, firstAt: row.at, lastAt: row.at })
    }
  }
  const shown = groups.slice(0, Math.max(1, limit))
  return {
    groups: shown,
    total: list.length,
    hidden: list.length - shown.reduce((sum, g) => sum + g.count, 0),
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

// 把一次调用的各节点尝试整理成记录（纯函数，可测）。before/after 差额
// 只记账户变化（同供应商窗口内一次），永不标真实扣费。
export function buildRelayRecords({ attempts = [], before = new Map(), after = new Map(), vendors = [], kind = 'chat', at = new Date().toISOString(), assistantId = '' } = {}) {
  const byId = new Map((Array.isArray(vendors) ? vendors : []).map(v => [v.id, v]))
  const changeRecorded = new Set()
  return (Array.isArray(attempts) ? attempts : []).filter(a => a && a.vendorId).map((a) => {
    const vendor = byId.get(a.vendorId)
    const config = vendorBalanceConfig(vendor || {})
    const b = before.get(a.vendorId)
    const af = after.get(a.vendorId)
    // 差额 = 窗口内账户变化（正数余额减少、负数余额增加），只记一次，
    // 不分摊、不当本次真实扣费；费用只有估算单价一种本地口径。
    let balanceChange = null
    if (!changeRecorded.has(a.vendorId) && b?.ok && af?.ok
      && Number.isFinite(b.remaining) && Number.isFinite(af.remaining)) {
      balanceChange = b.remaining - af.remaining
      changeRecorded.add(a.vendorId)
    }
    const estimated = a.ok === true && config.estimatePerCall > 0
    return {
      id: 'relay-' + Math.random().toString(36).slice(2, 10) + '-' + Date.parse(at || '') ,
      at: str(at) || new Date().toISOString(),
      kind: kind === 'image' ? 'image' : 'chat',
      assistantId: str(a.assistantId || assistantId).slice(0, 80),
      vendorId: str(a.vendorId).slice(0, 80),
      vendorName: str(a.vendorName || vendor?.name || a.vendorId).slice(0, 60),
      site: siteOf(a.endpoint || vendor?.endpoint),
      model: str(a.model).slice(0, 160),
      ok: a.ok === true,
      status: Math.max(0, Math.floor(num(a.status))),
      latencyMs: Math.max(0, Math.round(num(a.latencyMs))),
      cost: estimated ? config.estimatePerCall : null,
      costSource: estimated ? 'estimate' : 'unknown',
      currency: config.currency,
      balanceAfter: af?.ok ? af.remaining : null,
      balanceChange,
    }
  })
}

export function normalizeRelayRecord(raw) {
  if (!raw || typeof raw !== 'object') return null
  const vendorId = str(raw.vendorId).slice(0, 80)
  const at = str(raw.at)
  if (!vendorId || !at || Number.isNaN(Date.parse(at))) return null
  const rawCost = raw.cost === null || raw.cost === undefined ? null : num(raw.cost, NaN)
  // 旧版 costSource:'balance' 是余额差冒充真实扣费：归一为账户变化，
  // 费用清掉，汇总与界面都不再把它当结算扣费。
  const legacyBalance = raw.costSource === 'balance'
  const cost = legacyBalance ? null : rawCost
  const rawChange = raw.balanceChange === null || raw.balanceChange === undefined
    ? (legacyBalance ? rawCost : null) : num(raw.balanceChange, NaN)
  return {
    id: str(raw.id).slice(0, 80) || vendorId + '-' + at,
    at,
    kind: raw.kind === 'image' ? 'image' : 'chat',
    assistantId: str(raw.assistantId).slice(0, 80),
    vendorId,
    vendorName: str(raw.vendorName).slice(0, 60) || vendorId,
    site: str(raw.site).slice(0, 120),
    model: str(raw.model).slice(0, 160),
    ok: raw.ok === true,
    status: Math.max(0, Math.floor(num(raw.status))),
    latencyMs: Math.max(0, Math.round(num(raw.latencyMs))),
    cost: Number.isFinite(cost) ? Math.max(0, cost) : null,
    costSource: raw.costSource === 'estimate' ? 'estimate' : 'unknown',
    balanceChange: Number.isFinite(rawChange) ? rawChange : null,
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
  if (ordinaryRestoreWriteError(storage)) return [] // 残留 journal 期间调用记录不落盘拼代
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
// 费用只含估算；账户变化单独统计，真实扣费只认站点账单。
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
  const blank = () => ({ cost: 0, calls: 0, ok: 0, balanceCalls: 0, estimateCalls: 0, accountChange: 0, accountChangeCalls: 0 })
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
      if (row.cost !== null && row.costSource === 'estimate') {
        bucket.cost += row.cost
        bucket.estimateCalls++
      }
      if (row.balanceChange !== null) {
        bucket.accountChange += row.balanceChange
        bucket.accountChangeCalls++
        bucket.balanceCalls++
      }
    }
    const day = dayMap.get(date)
    if (day) {
      day.calls++
      if (row.cost !== null && row.costSource === 'estimate') day.cost += row.cost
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
