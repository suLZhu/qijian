import test from 'node:test'
import assert from 'node:assert/strict'
import {
  normalizeBalanceConfig, vendorBalanceConfig, balanceRequestUrl, parseBalanceValue,
  fetchVendorBalance, snapshotBalances, relayBalanceEntries, buildRelayRecords,
  readRelayCalls, recordRelayCalls, summarizeRelayCalls, RELAY_MONITOR_KEY,
  isMimoBalanceEndpoint, balanceFailureText, activeBalanceTargets, collapseRelayLogs,
} from '../src/relayMonitor.mjs'
import { normalizeVendors } from '../src/vendors.mjs'
import { collectBackupLocal } from '../src/backups.mjs'
import { parseRouteTrace } from '../src/routeHealth.mjs'
import { routeTraceHeader } from '../src/routeFallback.mjs'
import { isOpenableWebUrl, openInAppBrowser } from '../src/openWebPage.mjs'

const relay = (patch = {}) => ({
  id: 'jiuzhan', name: '酒栈', endpoint: 'https://api.jiuzhan.top/v1', builtin: false,
  keys: [{ id: 'k1', label: '主号', value: 'sk-secret-1', role: 'primary' }], models: [], ...patch,
})

test('余额配置：自定义中转站默认开 New API 预设，预置/订阅默认关，保存值优先', () => {
  const [custom] = normalizeVendors([relay()])
  assert.equal(custom.balance.enabled, true)
  assert.equal(custom.balance.path, '/api/usage/token/')
  assert.equal(custom.balance.field, 'data.total_available')
  assert.equal(custom.balance.divisor, 500000)
  const [builtin] = normalizeVendors([{ id: 'deepseek', name: 'DeepSeek', endpoint: 'https://api.deepseek.com/v1', keys: [], models: [] }])
  assert.equal(builtin.balance.enabled, false)
  const [off] = normalizeVendors([relay({ balance: { enabled: false } })])
  assert.equal(off.balance.enabled, false)
  assert.equal(vendorBalanceConfig({ subscription: true, balance: { enabled: true } }).enabled, true)
  assert.equal(normalizeBalanceConfig({ preset: 'nope' }).preset, 'newapi-token')
  const [local] = normalizeVendors([{ id: 'smoke', name: '本地联调', endpoint: 'http://127.0.0.1:54321/v1', keys: [], models: [] }])
  assert.equal(local.balance.enabled, false)
  const [localOn] = normalizeVendors([{ id: 'smoke', name: '本地联调', endpoint: 'http://127.0.0.1:54321/v1', keys: [], models: [], balance: { enabled: true } }])
  assert.equal(localOn.balance.enabled, true)
})

test('余额地址拼到站点根，字段映射支持 usedField 与除数，坏数据不猜', () => {
  assert.equal(balanceRequestUrl(relay()), 'https://api.jiuzhan.top/api/usage/token/')
  const billing = normalizeBalanceConfig({ enabled: true, preset: 'openai-billing' })
  assert.equal(balanceRequestUrl(relay(), billing), 'https://api.jiuzhan.top/v1/dashboard/billing/subscription')
  assert.equal(balanceRequestUrl({ endpoint: 'https://user:pass@x.example/v1' }), '')
  assert.equal(parseBalanceValue({ data: { total_available: 2500000 } }, normalizeBalanceConfig({ enabled: true })), 5)
  assert.equal(parseBalanceValue({ hard_limit_usd: 100, total_usage: 25 },
    normalizeBalanceConfig({ enabled: true, field: 'hard_limit_usd', usedField: 'total_usage', divisor: 1 })), 75)
  assert.equal(parseBalanceValue({ data: {} }, normalizeBalanceConfig({ enabled: true })), null)
  assert.equal(parseBalanceValue(null, normalizeBalanceConfig({ enabled: true })), null)
})

test('查余额带 Bearer Key、失败不抛错且结果不含 Key', async () => {
  let seen
  const okFetch = async (url, options) => {
    seen = { url, auth: options.headers.Authorization }
    return { ok: true, status: 200, json: async () => ({ data: { total_available: 1000000 } }) }
  }
  const ok = await fetchVendorBalance({ vendor: relay(), key: 'sk-secret-1', fetchImpl: okFetch })
  assert.deepEqual([ok.ok, ok.remaining, seen.url, seen.auth],
    [true, 2, 'https://api.jiuzhan.top/api/usage/token/', 'Bearer sk-secret-1'])
  assert.equal(JSON.stringify(ok).includes('sk-secret'), false)
  const bad = await fetchVendorBalance({ vendor: relay(), key: 'sk-secret-1', fetchImpl: async () => { throw Error('down') } })
  assert.equal(bad.ok, false)
  const http404 = await fetchVendorBalance({ vendor: relay(), key: 'k', fetchImpl: async () => ({ ok: false, status: 404, json: async () => ({}) }) })
  assert.deepEqual([http404.ok, http404.status], [false, 404])
})

test('快照只查开了监控的家并去重，聚合计划挑供应商与 Key、跳过订阅', async () => {
  const vendors = [relay(), relay({ id: 'samoye', name: '萨摩耶耶', endpoint: 'https://samoyeye.com/v1' })]
  const entries = relayBalanceEntries([
    { vendorId: 'jiuzhan', apiKeys: ['sk-secret-1'], source: 'api' },
    { vendorId: 'samoye', apiKeys: ['sk-2'], source: 'api' },
    { vendorId: 'samoye', apiKeys: ['sk-2'], source: 'subscription' },
  ], vendors)
  assert.equal(entries.length, 2)
  let calls = 0
  const snap = await snapshotBalances([...entries, entries[0]], async () => {
    calls++
    return { ok: true, status: 200, json: async () => ({ data: { total_available: 500000 } }) }
  })
  assert.equal(calls, 2)
  assert.equal(snap.get('jiuzhan').remaining, 1)
})

test('余额差只记账户变化一次不分摊不标真实扣费，估算单独标，失败不记费', () => {
  const vendor = relay({ balance: { enabled: true, estimatePerCall: 0.5 } })
  const attempts = [
    { vendorId: 'jiuzhan', vendorName: '酒栈', endpoint: vendor.endpoint, model: 'gpt-x', ok: false, status: 429, latencyMs: 300 },
    { vendorId: 'jiuzhan', vendorName: '酒栈', endpoint: vendor.endpoint, model: 'gpt-x', ok: true, status: 200, latencyMs: 1200 },
  ]
  const before = new Map([['jiuzhan', { ok: true, remaining: 10 }]])
  const after = new Map([['jiuzhan', { ok: true, remaining: 9.75 }]])
  const [failed, ok] = buildRelayRecords({ attempts, before, after, vendors: [vendor], at: '2026-12-17T10:00:00.000Z' })
  assert.deepEqual([failed.cost, failed.costSource, failed.balanceChange], [null, 'unknown', 0.25])
  assert.deepEqual([ok.cost, ok.costSource, ok.balanceChange, ok.balanceAfter, ok.site, ok.latencyMs], [0.5, 'estimate', null, 9.75, 'api.jiuzhan.top', 1200])
  const [estimated] = buildRelayRecords({ attempts: [attempts[1]], before, after: new Map(), vendors: [vendor] })
  assert.deepEqual([estimated.cost, estimated.costSource], [0.5, 'estimate'])
  const [pending] = buildRelayRecords({ attempts: [attempts[1]], before, after: before, vendors: [vendor] })
  assert.deepEqual([pending.cost, pending.costSource], [0.5, 'estimate'])
  const [unknown] = buildRelayRecords({ attempts: [attempts[1]], vendors: [relay()] })
  assert.deepEqual([unknown.cost, unknown.costSource], [null, 'unknown'])
  assert.equal(JSON.stringify([failed, ok]).includes('sk-secret'), false)
})

test('汇总今日/本月花费、成功率、余额与 14 天柱状数据', () => {
  const now = new Date(2026, 11, 17, 12)
  const at = (day, hour = 10) => new Date(2026, 11, day, hour).toISOString()
  const rows = [
    { id: '1', at: at(17), kind: 'chat', vendorId: 'a', vendorName: '酒栈', site: 'api.jiuzhan.top', model: 'm', ok: true, status: 200, latencyMs: 1000, cost: 0.3, costSource: 'balance', currency: '$', balanceAfter: 9.7 },
    { id: '2', at: at(17, 11), kind: 'image', vendorId: 'a', vendorName: '酒栈', site: 'api.jiuzhan.top', model: 'img', ok: false, status: 500, latencyMs: 2000, cost: null, costSource: 'unknown', currency: '$', balanceAfter: null },
    { id: '3', at: at(2), kind: 'chat', vendorId: 'a', vendorName: '酒栈', site: 'api.jiuzhan.top', model: 'm', ok: true, status: 200, latencyMs: 3000, cost: 0.2, costSource: 'estimate', currency: '$', balanceAfter: 10 },
    { id: '4', at: new Date(2026, 10, 30).toISOString(), kind: 'chat', vendorId: 'a', vendorName: '酒栈', model: 'm', ok: true, status: 200, latencyMs: 1000, cost: 5, costSource: 'balance', currency: '$', balanceAfter: 15 },
  ]
  const summary = summarizeRelayCalls(rows, now)
  const [v] = summary.vendors
  assert.equal(v.today.calls, 2)
  assert.equal(v.today.cost, 0) // 旧 balance 差额不算花费
  assert.equal(Math.round(v.today.accountChange * 100), 30)
  assert.equal(v.todayRate, 0.5)
  assert.equal(v.month.calls, 3)
  assert.equal(Math.round(v.month.cost * 100), 20) // 只含估算
  assert.deepEqual([v.month.accountChangeCalls, v.month.estimateCalls], [1, 1])
  assert.equal(v.lastBalance, 9.7)
  assert.equal(summary.days.length, 14)
  assert.equal(summary.days.at(-1).calls, 2)
  assert.equal(summary.recent[0].id, '2')
})

test('监控记录落盘不含 Key；备份排除纯凭证键，监控数据本身无凭证可带', () => {
  const store = new Map()
  const storage = {
    getItem: k => store.get(k) ?? null,
    setItem: (k, v) => store.set(k, v),
    key: i => [...store.keys()][i] ?? null,
    get length() { return store.size },
  }
  recordRelayCalls(storage, buildRelayRecords({
    attempts: [{ vendorId: 'jiuzhan', vendorName: '酒栈', endpoint: 'https://api.jiuzhan.top/v1', model: 'm', ok: true, status: 200, latencyMs: 10 }],
    before: new Map([['jiuzhan', { ok: true, remaining: 2 }]]),
    after: new Map([['jiuzhan', { ok: true, remaining: 1.9 }]]),
    vendors: [relay()],
  }))
  assert.equal(readRelayCalls(storage).length, 1)
  assert.equal(store.get(RELAY_MONITOR_KEY).includes('sk-secret'), false)
  storage.setItem('ai-home.image.local-key', '{"value":"sk-image-secret"}')
  storage.setItem('ai-home.douyin.auth', '{"token":"secret"}')
  const full = collectBackupLocal(storage, 'full')
  assert.equal('ai-home.image.local-key' in full, false)
  assert.equal('ai-home.douyin.auth' in full, false)
  assert.equal(JSON.stringify(full[RELAY_MONITOR_KEY] || '').includes('sk-secret'), false)
})

test('trace 头带逐节点耗时，解析只认计划内节点', () => {
  const header = routeTraceHeader({ attempts: [
    { routeId: 'aggregate:g:1', status: 429, kind: 'rate-limit', retryable: true, ok: false, latencyMs: 321 },
    { routeId: 'aggregate:g:2', status: 200, kind: 'ok', retryable: false, ok: true, latencyMs: 1500 },
    { routeId: 'aggregate:g:evil', status: 200, kind: 'ok', retryable: false, ok: true, latencyMs: 1 },
  ] })
  const routes = [
    { routeId: 'aggregate:g:1', vendorId: 'a', label: '酒栈', endpoint: 'https://api.jiuzhan.top/v1', model: 'm1' },
    { routeId: 'aggregate:g:2', vendorId: 'b', label: '萨摩耶耶', endpoint: 'https://samoyeye.com/v1', model: 'm2' },
  ]
  const attempts = parseRouteTrace(header, routes)
  assert.deepEqual(attempts.map(a => [a.vendorId, a.ok, a.latencyMs]), [['a', false, 321], ['b', true, 1500]])
  assert.deepEqual(parseRouteTrace('garbage', routes), [])
})

test('内置浏览器入口只放行 http/https，非法链接不打开', () => {
  assert.equal(isOpenableWebUrl('https://forum.example/thread/1'), true)
  assert.equal(isOpenableWebUrl('javascript:alert(1)'), false)
  assert.equal(isOpenableWebUrl('file:///etc/passwd'), false)
  assert.equal(openInAppBrowser('javascript:alert(1)'), '')
  assert.equal(openInAppBrowser(''), '')
})

test('小米官方域名自动切官方余额预设，显式预设不覆盖，中转域名不误判', async () => {
  const mimo = { id: 'xiaomi', name: '小米', endpoint: 'https://api.xiaomimimo.com/v1', builtin: false, keys: [{ id: 'k', label: '主号', value: 'sk-mimo', role: 'primary' }], models: [] }
  const config = vendorBalanceConfig(mimo)
  assert.deepEqual([config.preset, config.path, config.currency, config.enabled],
    ['mimo-balance', '/v1/platform/balance', '¥', true])
  assert.equal(balanceRequestUrl(mimo), 'https://api.xiaomimimo.com/v1/platform/balance')
  assert.equal(isMimoBalanceEndpoint('https://token-plan-cn.xiaomimimo.com/v1'), false)
  assert.equal(vendorBalanceConfig({ ...mimo, endpoint: 'https://relay.example/v1' }).preset, 'newapi-token')
  assert.equal(vendorBalanceConfig({ ...mimo, balance: { enabled: true, preset: 'custom', path: '/x', field: 'y' } }).preset, 'custom')
  let seen
  const result = await fetchVendorBalance({
    vendor: mimo, key: 'sk-mimo',
    fetchImpl: async (url, options) => {
      seen = { url, auth: options.headers.Authorization }
      return { ok: true, status: 200, json: async () => ({ is_available: true, balance_infos: [{ currency: 'CNY', total_available: '12.34' }] }) }
    },
  })
  assert.deepEqual([result.ok, result.remaining, result.currency, result.source, seen.url, seen.auth],
    [true, 12.34, '¥', 'account', 'https://api.xiaomimimo.com/v1/platform/balance', 'Bearer sk-mimo'])
})

test('New API：user_quota 是账户余额，不限额令牌如实报查不到，令牌额度标注来源', async () => {
  const account = await fetchVendorBalance({
    vendor: relay(), key: 'sk-1',
    fetchImpl: async () => ({ ok: true, status: 200, json: async () => ({ data: { unlimited_quota: true, user_quota: 2500000, total_available: 0 } }) }),
  })
  assert.deepEqual([account.ok, account.remaining, account.source], [true, 5, 'account'])
  const unlimited = await fetchVendorBalance({
    vendor: relay(), key: 'sk-1',
    fetchImpl: async () => ({ ok: true, status: 200, json: async () => ({ data: { unlimited_quota: true, total_available: 999999999 } }) }),
  })
  assert.deepEqual([unlimited.ok, unlimited.remaining, unlimited.reason], [false, null, 'unlimited-token'])
  assert.match(balanceFailureText(unlimited), /不限额/)
  const token = await fetchVendorBalance({
    vendor: relay(), key: 'sk-1',
    fetchImpl: async () => ({ ok: true, status: 200, json: async () => ({ data: { unlimited_quota: false, total_available: 1000000 } }) }),
  })
  assert.deepEqual([token.ok, token.remaining, token.source], [true, 2, 'token'])
})

test('主动查询 probe：读 /api/status 的 quota_per_unit，404 回退 billing 双接口，401 不回退', async () => {
  const urls = []
  const scaled = await fetchVendorBalance({
    vendor: relay(), key: 'sk-1', probe: true, force: true,
    fetchImpl: async (url) => {
      urls.push(url)
      if (url.endsWith('/api/status')) return { ok: true, status: 200, json: async () => ({ data: { quota_per_unit: 100000 } }) }
      return { ok: true, status: 200, json: async () => ({ data: { total_available: 250000 } }) }
    },
  })
  assert.deepEqual([scaled.ok, scaled.remaining], [true, 2.5])
  assert.equal(urls.some(u => u.endsWith('/api/status')), true)

  const fallback = await fetchVendorBalance({
    vendor: relay(), key: 'sk-1', probe: true,
    fetchImpl: async (url) => {
      if (url.includes('/api/usage/token/')) return { ok: false, status: 404, json: async () => ({}) }
      if (url.endsWith('/api/status')) return { ok: false, status: 404, json: async () => ({}) }
      if (url.endsWith('/dashboard/billing/subscription')) return { ok: true, status: 200, json: async () => ({ hard_limit_usd: 100 }) }
      if (url.endsWith('/dashboard/billing/usage')) return { ok: true, status: 200, json: async () => ({ total_usage: 2550 }) }
      throw Error('unexpected ' + url)
    },
  })
  assert.deepEqual([fallback.ok, fallback.remaining, fallback.source], [true, 74.5, 'billing'])

  let billingCalls = 0
  const unauthorized = await fetchVendorBalance({
    vendor: relay(), key: 'sk-1', probe: true,
    fetchImpl: async (url) => {
      if (url.includes('billing')) billingCalls++
      return { ok: false, status: url.endsWith('/api/status') ? 404 : 401, json: async () => ({}) }
    },
  })
  assert.deepEqual([unauthorized.ok, unauthorized.reason, unauthorized.status, billingCalls], [false, 'http', 401, 0])
  assert.match(balanceFailureText(unauthorized), /面板令牌/)

  // 非 probe（调用前后快照）不叠加 status/billing 请求，只查配置接口。
  const snapshotUrls = []
  await fetchVendorBalance({
    vendor: relay(), key: 'sk-1',
    fetchImpl: async (url) => { snapshotUrls.push(url); return { ok: false, status: 404, json: async () => ({}) } },
  })
  assert.deepEqual(snapshotUrls, ['https://api.jiuzhan.top/api/usage/token/'])
})

test('面板目标：开监控有 Key 的列入，有日志的保留，订阅/无 Key 无日志的不列', () => {
  const vendors = normalizeVendors([
    relay(),
    { id: 'xiaomi', name: '小米', endpoint: 'https://api.xiaomimimo.com/v1', keys: [{ id: 'k', label: '主号', value: 'sk-m', role: 'primary' }], models: [], balance: { enabled: false } },
    { id: 'deepseek', name: 'DeepSeek', endpoint: 'https://api.deepseek.com/v1', keys: [{ id: 'k', label: '主号', value: 'sk-d', role: 'primary' }], models: [] },
    { id: 'nokey', name: '没填Key', endpoint: 'https://x.example/v1', keys: [], models: [] },
  ])
  const summary = summarizeRelayCalls([
    { id: '1', at: new Date().toISOString(), kind: 'chat', vendorId: 'xiaomi', vendorName: '小米', model: 'mimo-v2.6-pro', ok: false, status: 402, latencyMs: 1, cost: null, costSource: 'unknown', currency: '¥', balanceAfter: null },
    { id: '2', at: new Date().toISOString(), kind: 'chat', vendorId: 'gone', vendorName: '已删的站', model: 'm', ok: true, status: 200, latencyMs: 1, cost: 1, costSource: 'estimate', currency: '$', balanceAfter: null },
  ])
  const targets = activeBalanceTargets(vendors, summary.vendors)
  assert.deepEqual(targets.map(t => t.vendorId), ['xiaomi', 'gone', 'jiuzhan'])
  assert.equal(targets[0].queryable, true)
  assert.deepEqual([targets[1].queryable, /只剩使用日志/.test(targets[1].skipReason)], [false, true])
})

test('日志折叠：连续同模型同状态合并计数，超限组数折叠并报数', () => {
  const row = (id, patch = {}) => ({
    id, at: '2026-12-19T04:22:00.000Z', kind: 'chat', vendorId: 'xiaomi', vendorName: '小米',
    model: 'mimo-v2.6-pro', ok: false, status: 402, latencyMs: 1, cost: null,
    costSource: 'unknown', currency: '¥', balanceAfter: null, ...patch,
  })
  const rows = [
    ...Array.from({ length: 10 }, (_, i) => row('f' + i)),
    row('ok1', { ok: true, status: 200, cost: 0.1, costSource: 'estimate' }),
    row('ok2', { ok: true, status: 200, cost: 0.2, costSource: 'estimate' }),
    ...Array.from({ length: 8 }, (_, i) => row('g' + i, { model: 'other-' + i })),
  ]
  const collapsed = collapseRelayLogs(rows, 5)
  assert.equal(collapsed.groups[0].count, 10)
  assert.deepEqual([collapsed.groups[1].count, Math.round(collapsed.groups[1].cost * 100), collapsed.groups[1].costSource], [2, 30, 'estimate'])
  assert.deepEqual([collapsed.groups.length, collapsed.total, collapsed.hidden], [5, 20, 5])
})
