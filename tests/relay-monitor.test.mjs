import test from 'node:test'
import assert from 'node:assert/strict'
import {
  normalizeBalanceConfig, vendorBalanceConfig, balanceRequestUrl, parseBalanceValue,
  fetchVendorBalance, normalizeRelayRecord,
  isMimoBalanceEndpoint, balanceFailureText,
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

test('保留旧中转记录的解析：旧余额差不算真实扣费、估算仍单列', () => {
  const old={id:'old',at:'2026-12-17T10:00:00.000Z',vendorId:'jiuzhan',model:'m',ok:true,cost:0.25,costSource:'balance',balanceAfter:9.75,secret:'sk-secret'}
  const row=normalizeRelayRecord(old)
  assert.equal(row.cost,null)
  assert.equal(row.costSource,'unknown')
  assert.equal(row.balanceChange,0.25)
  assert.equal(row.balanceAfter,9.75)
  assert.equal(JSON.stringify(row).includes('sk-secret'),false)
  const estimated=normalizeRelayRecord({...old,costSource:'estimate',cost:0.5})
  assert.equal(estimated.costSource,'estimate')
  assert.equal(estimated.cost,0.5)
})

test('监控记录落盘不含 Key；备份排除纯凭证键，监控数据本身无凭证可带', () => {
  const store = new Map()
  const storage = {
    getItem: k => store.get(k) ?? null,
    setItem: (k, v) => store.set(k, v),
    key: i => [...store.keys()][i] ?? null,
    get length() { return store.size },
  }
  const RELAY_MONITOR_KEY='ai-home.relayMonitor.v1'
  const legacy=normalizeRelayRecord({id:'keep',at:'2026-12-17T10:00:00.000Z',vendorId:'jiuzhan',model:'m',ok:true,balanceAfter:1.9})
  storage.setItem(RELAY_MONITOR_KEY,JSON.stringify([legacy]))
  assert.equal(store.get(RELAY_MONITOR_KEY).includes('sk-secret'),false)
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
