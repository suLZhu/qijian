import test from 'node:test'
import assert from 'node:assert/strict'
import {
  RELAY_LEDGER_KEY, maskSecret, groupLedgerSites,
  normalizeLedgerSiteConfig, normalizeRelayLedger, readRelayLedger, writeRelayLedger,
  redactRelayLedgerForExport, applyQueryResult, manualBalanceResult, isLowBalance,
  fetchPanelAccount, fetchSiteLogs, parseSiteLogRows, mergeSiteBalances,
  summarizeLedgerCosts, filterLedgerCalls,
} from '../src/relayLedger.mjs'

const vendor = (patch = {}) => ({
  id: 'jiuzhan', name: '酒栈', endpoint: 'https://api.jiuzhan.top/v1', builtin: false,
  keys: [{ id: 'k1', label: '主号', value: 'sk-secret-aaaa1111', role: 'primary' }],
  models: [], ...patch,
})
const record = (patch = {}) => ({
  id: 'r1', at: '2026-12-23T10:00:00.000Z', kind: 'chat', vendorId: 'jiuzhan',
  vendorName: '酒栈', site: 'api.jiuzhan.top', model: 'gpt-x', ok: true, status: 200,
  latencyMs: 100, cost: 0.5, costSource: 'balance', currency: '$', balanceAfter: 9.5, ...patch,
})
const fakeStorage = (init = {}) => {
  const map = new Map(Object.entries(init))
  return {
    map,
    getItem: k => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => map.set(k, String(v)),
  }
}
const jsonResponse = (json, status = 200) => ({ ok: status < 400, status, json: async () => json })

test('分组：同站多供应商多 Key 归一站，订阅单独标，记录站也列，展示结构无 Key 明文', () => {
  const sites = groupLedgerSites([
    vendor(),
    vendor({ id: 'jiuzhan2', name: '酒栈二号', endpoint: 'https://api.jiuzhan.top/v1/chat',
      keys: [{ id: 'k2', label: '备用', value: 'sk-secret-bbbb2222', role: 'backup' }] }),
    vendor({ id: 'sub1', name: '订阅号', endpoint: 'https://api.jiuzhan.top/v1', subscription: true, keys: [] }),
    vendor({ id: 'other', name: '别家', endpoint: 'https://relay.example.com/v1' }),
  ], [
    record(),
    record({ id: 'r2', vendorId: 'gone', vendorName: '已删的站', site: 'old.example.com' }),
    record({ id: 'r3', vendorId: 'gone2', vendorName: '同 host 已删', site: 'api.jiuzhan.top' }),
  ])
  const jiuzhan = sites.find(s => s.origin === 'https://api.jiuzhan.top' && s.kind === 'relay')
  assert.deepEqual(jiuzhan.vendorIds.sort(), ['gone2', 'jiuzhan', 'jiuzhan2'])
  assert.equal(jiuzhan.keys.length, 2)
  assert.deepEqual(jiuzhan.keys.map(k => k.maskedKey), ['••••1111', '••••2222'])
  assert.equal(jiuzhan.recordCount, 2)
  const display = JSON.stringify(sites, (k, v) => (k === 'keyForQuery' ? undefined : v))
  assert.equal(display.includes('sk-secret'), false)
  assert.equal(jiuzhan.keys[0].keyForQuery, 'sk-secret-aaaa1111')
  const sub = sites.find(s => s.kind === 'subscription')
  assert.equal(sub.vendors[0].vendorId, 'sub1')
  const recordOnly = sites.find(s => s.host === 'old.example.com')
  assert.equal(recordOnly.recordOnly, true)
  assert.equal(recordOnly.origin, '')
  assert.equal(maskSecret(''), '')
  assert.equal(maskSecret('abc'), '••••')
  assert.equal(maskSecret('sk-12345678'), '••••5678')
})

test('配置：无配置/旧数据给默认值不编金额，损坏保留原文且拒绝自动写回，导出抹令牌', () => {
  assert.deepEqual(normalizeLedgerSiteConfig(undefined), {
    method: 'key', panelToken: '', panelUserId: '', manualBalance: null,
    manualCurrency: '¥', lowThreshold: null, mergeConfirmed: false,
    lastSuccess: null, lastError: null,
  })
  assert.equal(normalizeLedgerSiteConfig({ method: 'bogus', manualBalance: 'x', lowThreshold: -1 }).method, 'key')
  assert.equal(normalizeRelayLedger(null).sites && Object.keys(normalizeRelayLedger(null).sites).length, 0)

  const storage = fakeStorage()
  assert.equal(readRelayLedger(storage).corrupt, false)
  const ledger = { version: 1, sites: { 'https://api.jiuzhan.top': { method: 'panel', panelToken: 'panel-secret-9999', panelUserId: 42 } } }
  assert.equal(writeRelayLedger(storage, ledger), true)
  const read = readRelayLedger(storage)
  assert.equal(read.sites['https://api.jiuzhan.top'].panelUserId, '42')
  const exported = redactRelayLedgerForExport(read)
  assert.equal(JSON.stringify(exported).includes('panel-secret'), false)
  assert.equal(exported.sites['https://api.jiuzhan.top'].hasPanelToken, true)

  const corrupt = fakeStorage({ [RELAY_LEDGER_KEY]: '{坏了' })
  const bad = readRelayLedger(corrupt)
  assert.equal(bad.corrupt, true)
  assert.equal(corrupt.map.get(RELAY_LEDGER_KEY + '.corrupt-backup'), '{坏了')
  assert.equal(writeRelayLedger(corrupt, ledger), false)
  assert.equal(corrupt.map.get(RELAY_LEDGER_KEY), '{坏了')
  assert.equal(writeRelayLedger(corrupt, ledger, { force: true }), true)
  assert.equal(corrupt.map.get(RELAY_LEDGER_KEY + '.corrupt-backup'), '{坏了')
})

test('面板账户：带 Bearer + New-Api-User，除数读 /api/status，失败用配置除数，结果不含令牌', async () => {
  const seen = []
  const fetchImpl = async (url, options) => {
    seen.push({ url, headers: options.headers })
    if (url.endsWith('/api/status')) return jsonResponse({ data: { quota_per_unit: 100000 } })
    return jsonResponse({ success: true, data: { id: 7, username: 'guwei', quota: 250000 } })
  }
  const ok = await fetchPanelAccount({ vendor: vendor(), panelToken: 'panel-secret-9999', panelUserId: 7, fetchImpl })
  assert.deepEqual([ok.ok, ok.remaining, ok.source, ok.accountId, ok.username], [true, 2.5, 'account', 7, 'guwei'])
  const selfCall = seen.find(c => c.url.endsWith('/api/user/self'))
  assert.equal(selfCall.url, 'https://api.jiuzhan.top/api/user/self')
  assert.equal(selfCall.headers.Authorization, 'Bearer panel-secret-9999')
  assert.equal(selfCall.headers['New-Api-User'], '7')
  assert.equal(JSON.stringify(ok).includes('panel-secret'), false)

  const statusDown = async (url) => url.endsWith('/api/status')
    ? jsonResponse({}, 500)
    : jsonResponse({ data: { id: 7, quota: 1000000 } })
  const fallback = await fetchPanelAccount({ vendor: vendor(), panelToken: 't', panelUserId: '7', fetchImpl: statusDown })
  assert.equal(fallback.remaining, 2) // 配置默认除数 500000

  assert.deepEqual(
    await fetchPanelAccount({ vendor: vendor(), panelToken: '', panelUserId: '7', fetchImpl }),
    { ok: false, reason: 'no-panel' },
  )
  const denied = await fetchPanelAccount({
    vendor: vendor(), panelToken: 'panel-secret-9999', panelUserId: '7',
    fetchImpl: async (url) => url.endsWith('/api/status') ? jsonResponse({ data: {} }) : jsonResponse({ success: false }, 401),
  })
  assert.deepEqual(denied, { ok: false, reason: 'http', status: 401 })
  assert.equal(JSON.stringify(denied).includes('panel-secret'), false)
  const parse = await fetchPanelAccount({
    vendor: vendor(), panelToken: 't', panelUserId: '7',
    fetchImpl: async (url) => url.endsWith('/api/status') ? jsonResponse({ data: {} }) : jsonResponse({ data: {} }),
  })
  assert.equal(parse.reason, 'parse')
  const network = await fetchPanelAccount({
    vendor: vendor(), panelToken: 't', panelUserId: '7',
    fetchImpl: async () => { throw Error('down') },
  })
  assert.deepEqual(network, { ok: false, reason: 'network' })
})

test('站点日志：参数齐全，缺失字段 null 不填假数，other 字符串也能解析，无令牌/401 如实报', async () => {
  const seen = []
  const fetchImpl = async (url, options) => {
    seen.push({ url, headers: options.headers })
    if (url.includes('/api/status')) return jsonResponse({ data: { quota_per_unit: 500000 } })
    return jsonResponse({ success: true, data: { total: 41, items: [
      { id: 1, created_at: 1766484000, type: 2, model_name: 'gpt-x', prompt_tokens: 100,
        completion_tokens: 50, quota: 250000,
        other: { upstream_model_name: 'gpt-x-up', cache_tokens: 30 } },
      { id: 2, created_at: 1766484060, type: 5, model_name: 'gpt-y',
        other: JSON.stringify({ cache_read_tokens: 12 }) },
      { id: 3, type: 2 },
    ] } })
  }
  const out = await fetchSiteLogs({
    vendor: vendor(), panelToken: 'panel-secret-9999', panelUserId: '7', fetchImpl,
    page: 2, pageSize: 20, startTs: 1766400000, endTs: 1766500000, model: 'gpt-x',
  })
  assert.equal(out.ok, true)
  assert.deepEqual([out.total, out.page, out.pages], [41, 2, 3])
  const logCall = seen.find(c => c.url.includes('/api/log/self'))
  for (const part of ['p=2', 'page_size=20', 'type=0', 'start_timestamp=1766400000', 'end_timestamp=1766500000', 'model_name=gpt-x']) {
    assert.ok(logCall.url.includes(part), part)
  }
  assert.equal(logCall.headers['New-Api-User'], '7')
  assert.deepEqual(out.rows[0], {
    id: 1, at: new Date(1766484000 * 1000).toISOString(), model: 'gpt-x',
    responseModel: 'gpt-x-up', promptTokens: 100, completionTokens: 50,
    cacheTokens: 30, cost: 0.5, amount: 0.5, currency: '$', ok: true, kind: 2, category: 'consume',
  })
  assert.deepEqual(
    [out.rows[1].ok, out.rows[1].kind, out.rows[1].cacheTokens, out.rows[1].promptTokens, out.rows[1].cost, out.rows[1].responseModel],
    [false, 5, 12, null, null, null],
  )
  assert.deepEqual(
    [out.rows[2].at, out.rows[2].model, out.rows[2].cost],
    [null, null, null],
  )
  assert.equal(JSON.stringify(out).includes('panel-secret'), false)
  assert.deepEqual(
    await fetchSiteLogs({ vendor: vendor(), panelToken: '', panelUserId: '', fetchImpl }),
    { ok: false, reason: 'no-panel' },
  )
  const denied = await fetchSiteLogs({
    vendor: vendor(), panelToken: 't', panelUserId: '7',
    fetchImpl: async (url) => url.includes('/api/status') ? jsonResponse({ data: {} }) : jsonResponse({}, 401),
  })
  assert.deepEqual(denied, { ok: false, reason: 'http', status: 401 })
  assert.equal(parseSiteLogRows({ data: {} }), null)
})

test('合并：多 Key 同账户只取一份不加总，token 额度单独列', () => {
  const merged = mergeSiteBalances([
    { ok: true, remaining: 10, currency: '$', source: 'account', accountId: 7, keyId: 'k1' },
    { ok: true, remaining: 10, currency: '$', source: 'account', accountId: '7', keyId: 'k2' },
    { ok: true, remaining: 3, currency: '$', source: 'token', keyId: 'k1' },
  ])
  assert.equal(merged.merged, true)
  assert.equal(merged.total, 10)
  assert.equal(merged.tokenQuotas.length, 1)
  assert.equal(merged.tokenQuotas[0].remaining, 3)
  assert.deepEqual(merged.separate, [])
})

test('合并：不同账户 ID 返回 separate、total 为 null，确认合并也不合并；ID 不明确认后只取一份', () => {
  const results = [
    { ok: true, remaining: 10, currency: '$', source: 'account', accountId: 7 },
    { ok: true, remaining: 4, currency: '$', source: 'account', accountId: 8 },
  ]
  const separate = mergeSiteBalances(results, false)
  assert.equal(separate.total, null)
  assert.equal(separate.separate.length, 2)
  const confirmed = mergeSiteBalances(results, true)
  assert.equal(confirmed.merged, false) // 已知账户 ID 不同，勾了合并也不合并
  assert.equal(confirmed.total, null)
  assert.equal(confirmed.separate.length, 2)
  const unknownIds = mergeSiteBalances([
    { ok: true, remaining: 10, currency: '$', source: 'account' },
    { ok: true, remaining: 10, currency: '$', source: 'account' },
  ])
  assert.equal(unknownIds.total, null)
  assert.equal(mergeSiteBalances([
    { ok: true, remaining: 10, currency: '$', source: 'account' },
    { ok: true, remaining: 10, currency: '$', source: 'account' },
  ], true).total, 10)
})

test('合并：无限 Key 不算无限余额，面板低余额照常报低；不同币种不合并', () => {
  const merged = mergeSiteBalances([
    { ok: false, remaining: null, currency: '$', reason: 'unlimited-token', keyId: 'k1' },
    { ok: true, remaining: 0.8, currency: '$', source: 'account', accountId: 7 },
  ])
  assert.equal(merged.total, 0.8)
  assert.equal(merged.unlimitedTokenCount, 1)
  assert.equal(isLowBalance(merged, 1), true)
  assert.equal(isLowBalance({ ok: false, remaining: null, reason: 'unlimited-token' }, 1), false)
  assert.equal(isLowBalance(0.8, null), false)

  const twoCurrencies = mergeSiteBalances([
    { ok: true, remaining: 10, currency: '$', source: 'account', accountId: 7 },
    { ok: true, remaining: 70, currency: '¥', source: 'account', accountId: 7 },
  ], true)
  assert.equal(twoCurrencies.total, null)
  assert.equal(twoCurrencies.separate.length, 2)
  const tokenOnly = mergeSiteBalances([{ ok: true, remaining: 3, currency: '$', source: 'token' }])
  assert.equal(tokenOnly.total, null)
  assert.equal(tokenOnly.tokenQuotas[0].remaining, 3)
})

test('查询结果落配置：失败保留 lastSuccess 只记 lastError，成功更新并清错', () => {
  const at = '2026-12-23T10:00:00.000Z'
  const okConfig = applyQueryResult({}, { ok: true, remaining: 5, currency: '$', source: 'account' }, at)
  assert.deepEqual(okConfig.lastSuccess, { remaining: 5, currency: '$', source: 'account', at })
  const failed = applyQueryResult(okConfig, { ok: false, reason: 'http', status: 401 }, '2026-12-23T11:00:00.000Z')
  assert.equal(failed.lastSuccess.remaining, 5)
  assert.deepEqual(failed.lastError, { reason: 'http', status: 401, at: '2026-12-23T11:00:00.000Z' })
  const recovered = applyQueryResult(failed, { ok: true, remaining: 4.5, currency: '$', source: 'account' }, at)
  assert.equal(recovered.lastSuccess.remaining, 4.5)
  assert.equal(recovered.lastError, null)
})

test('手动记录：填了才有结果，没填不编 0；手动余额可合并与报低', () => {
  assert.equal(manualBalanceResult({ method: 'manual' }), null)
  const result = manualBalanceResult(
    { method: 'manual', manualBalance: 12.5, manualCurrency: '¥' }, '2026-12-23T10:00:00.000Z',
  )
  assert.deepEqual([result.ok, result.remaining, result.currency, result.source], [true, 12.5, '¥', 'manual'])
  const config = applyQueryResult({ method: 'manual', manualBalance: 12.5, manualCurrency: '¥' }, result)
  assert.equal(config.lastSuccess.source, 'manual')
  assert.equal(mergeSiteBalances([result]).total, 12.5)
  assert.equal(isLowBalance(result, 20), true)
})

test('费用汇总：按币种分开，本地只有估算与账户变化、真实扣费恒零，今日/近7天/本月口径对', () => {
  const now = new Date(2026, 11, 23, 12, 0, 0)
  const at = (d, h = 10) => new Date(2026, 11, d, h).toISOString()
  const { currencies, totalCalls } = summarizeLedgerCosts([
    record({ id: 'a', at: at(23), cost: 1, costSource: 'balance', currency: '$' }),
    record({ id: 'b', at: at(23), cost: 0.2, costSource: 'estimate', currency: '$', ok: false }),
    record({ id: 'c', at: at(18), cost: 2, costSource: 'balance', currency: '$' }),
    record({ id: 'd', at: at(10), cost: 4, costSource: 'balance', currency: '$' }),
    record({ id: 'e', at: at(23), cost: 7, costSource: 'balance', currency: '¥' }),
    record({ id: 'f', at: at(23), cost: null, costSource: 'unknown', currency: '¥' }),
    { vendorId: 'old', at: at(23) }, // 旧记录缺字段
    { nope: true },
  ], now)
  assert.equal(totalCalls, 7)
  const usd = currencies.find(c => c.currency === '$')
  const cny = currencies.find(c => c.currency === '¥')
  assert.deepEqual(
    [usd.today.calls, usd.today.ok, usd.today.failed, usd.today.balanceCost, usd.today.estimateCost],
    [2, 1, 1, 0, 0.2],
  )
  assert.equal(usd.today.accountChange, 1)
  assert.equal(usd.last7Days.accountChange, 3)
  assert.equal(usd.month.accountChange, 7)
  assert.equal(cny.today.accountChange, 7)
  assert.equal(cny.today.unknownCalls, 2) // e 旧差额 + f 未知
  const noCurrency = currencies.find(c => c.currency === '')
  assert.equal(noCurrency.today.unknownCalls, 1) // 旧记录无币种不编 ¥
})

test('记录筛选分页：供应商/助手/模型/时间范围，倒序，页码钳制，旧记录无助手不冒充', () => {
  const rows = Array.from({ length: 25 }, (_, i) => record({
    id: 'r' + i,
    at: new Date(2026, 11, 23, 10, i).toISOString(),
    vendorId: i % 2 ? 'other' : 'jiuzhan',
    model: i % 3 ? 'gpt-x' : 'claude-y',
    assistantId: i % 2 ? 'yan-shuo' : 'yan-weixi',
  }))
  rows.push({ vendorId: 'jiuzhan', at: new Date(2026, 11, 22, 9).toISOString() })
  const page1 = filterLedgerCalls(rows, { page: 1, pageSize: 10 })
  assert.deepEqual([page1.total, page1.pages, page1.rows.length], [26, 3, 10])
  assert.equal(page1.rows[0].id, 'r24')
  const page3 = filterLedgerCalls(rows, { page: 99, pageSize: 10 })
  assert.deepEqual([page3.page, page3.rows.length], [3, 6])
  assert.equal(filterLedgerCalls(rows, { vendorIds: ['jiuzhan'] }).total, 14)
  assert.equal(filterLedgerCalls(rows, { assistantId: 'yan-weixi' }).total, 13)
  assert.equal(filterLedgerCalls(rows, { model: 'CLAUDE' }).total, 9)
  assert.equal(filterLedgerCalls(rows, { from: '2026-12-23', to: '2026-12-23' }).total, 25)
  assert.equal(filterLedgerCalls(rows, { vendorIds: 'other', assistantId: 'yan-shuo', pageSize: 5 }).rows.length, 5)
  const empty = filterLedgerCalls([], {})
  assert.deepEqual([empty.total, empty.pages, empty.page], [0, 0, 1])
})


test('账单类型：消费才真实扣费，充值/退款/错误/管理/系统按类型分开', () => {
  const parsed = parseSiteLogRows({ data: { total: 6, items: [
    { id: 1, type: 1, quota: 5000000 },
    { id: 2, type: 2, quota: 250000 },
    { id: 3, type: 3, quota: 100000 },
    { id: 4, type: 4, quota: 100000 },
    { id: 5, type: 5, quota: 250000 },
    { id: 6, type: 6, quota: 500000 },
  ] } }, { divisor: 500000, currency: '$' })
  assert.deepEqual(parsed.rows.map(r => r.category),
    ['topup', 'consume', 'manage', 'system', 'error', 'refund'])
  assert.deepEqual(parsed.rows.map(r => r.cost), [null, 0.5, null, null, null, null])
  assert.deepEqual(parsed.rows.map(r => r.amount), [10, 0.5, 0.2, 0.2, 0.5, 1])
  assert.deepEqual(parsed.rows.map(r => r.ok), [null, true, null, null, false, null])
})

test('备份脱敏：账本进瘦包但抹面板令牌，旧束切分/恢复都抹，假令牌带不回', async () => {
  const { collectBackupLocal, localKeysForRestore, makeBackupEnvelope } = await import('../src/backups.mjs')
  const { splitFullPayload, mergeCategoryPayloads } = await import('../src/backupPlan.mjs')
  const fake = 'pat-fake-ledger-secret'
  const ledgerValue = JSON.stringify({ version: 1, sites: {
    'https://api.jiuzhan.top': { method: 'panel', panelToken: fake, panelUserId: '7', manualBalance: 3 },
  } })
  const storage = fakeStorage({ [RELAY_LEDGER_KEY]: ledgerValue, 'ai-home.vendors': '[]' })
  storage.key = i => [...storage.map.keys()][i] ?? null
  Object.defineProperty(storage, 'length', { get: () => storage.map.size })
  const full = collectBackupLocal(storage, 'full')
  assert.equal(JSON.stringify(full).includes(fake), false)
  assert.ok(full[RELAY_LEDGER_KEY], '中转账本随瘦包（补29）')
  assert.equal(JSON.parse(full[RELAY_LEDGER_KEY]).sites['https://api.jiuzhan.top'].panelToken, undefined)
  // 每日增量束切分（settings 类）同样抹
  const split = splitFullPayload(makeBackupEnvelope('full', { [RELAY_LEDGER_KEY]: ledgerValue }))
  assert.equal(JSON.stringify(split).includes(fake), false)
  const merged = mergeCategoryPayloads(Object.values(split))
  assert.equal(JSON.stringify(merged).includes(fake), false)
  // 手改备份塞假令牌，恢复侧抹掉但保留其余配置
  const restored = localKeysForRestore(
    makeBackupEnvelope('full', { [RELAY_LEDGER_KEY]: ledgerValue }), 'full')
  assert.equal(JSON.stringify(restored).includes(fake), false)
  const restoredConfig = JSON.parse(restored[RELAY_LEDGER_KEY]).sites['https://api.jiuzhan.top']
  assert.equal(restoredConfig.panelUserId, '7')
  assert.equal(restoredConfig.manualBalance, 3)
})

test('栖间调用复用 usage 真实字段：逐轮展开、去重、未提供与 0 分开', async () => {
  const { usageCallRows } = await import('../src/usageLedger.mjs')
  const rows = usageCallRows({
    a: [
      { role: 'assistant', usage: { ledgerId: 'u1', at: '2026-12-23T10:00:00.000Z', model: 'gpt-x', rounds: [
        { model: 'gpt-x', vendorId: 'jiuzhan', vendor: '酒栈', site: 'api.jiuzhan.top', promptTokens: 100, completionTokens: 0, cachedTokens: 30 },
        { model: 'gpt-x', vendorId: 'jiuzhan', vendor: '酒栈', site: 'api.jiuzhan.top' },
      ] } },
      { role: 'assistant', usage: { ledgerId: 'u1', at: '2026-12-23T10:00:00.000Z', model: 'gpt-x' } },
    ],
    b: [{ role: 'assistant', usage: { at: '2026-12-23T11:00:00.000Z', model: 'img', vendorId: 'jiuzhan', vendor: '酒栈', site: 'api.jiuzhan.top' } }],
  }, [vendor()])
  assert.equal(rows.length, 3)
  assert.equal(rows[0].assistantId, 'b')
  const first = rows.find(r => r.promptTokens === 100)
  assert.deepEqual([first.completionTokens, first.cacheTokens, first.cost, first.ok], [0, 30, null, null])
  const missing = rows.find(r => r.id.endsWith('#1'))
  assert.deepEqual([missing.promptTokens, missing.completionTokens, missing.cacheTokens], [null, null, null])
  const filtered = filterLedgerCalls(rows, { vendorIds: ['jiuzhan'], assistantId: 'a' })
  assert.equal(filtered.total, 2)
  assert.equal(filtered.rows[0].promptTokens, 100)
})
