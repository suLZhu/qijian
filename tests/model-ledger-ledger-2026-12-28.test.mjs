import test from 'node:test'
import assert from 'node:assert/strict'
import { makeBackupEnvelope } from '../src/backups.mjs'
import { buildBackupPayload } from '../src/backupService.mjs'
import { loadLedgerPricing, lookupLedgerPrice, saveLedgerPrice, priceCost, isPriced } from '../src/ledgerPricing.mjs'
import { ledgerCallRows, recordMediaUsage, readMediaUsage, MEDIA_USAGE_MAX } from '../src/usageLedger.mjs'
import { applyLedgerEstimates, groupLedgerSites, summarizeLedgerCosts, isLowBalance } from '../src/relayLedger.mjs'
import { foldTokenLedgerStock, tokenLedgerRows, mergeTokenLedgerValues, normalizeLedgerRows } from '../src/tokenLedger.mjs'
import { backgroundUsageToday, noteBackgroundBudget, writeBackgroundBudget } from '../src/backgroundBudget.mjs'
import { observeAuxiliaryRequest } from '../src/auxiliaryModel.mjs'
import { embedBatch } from '../src/vectorRecall.mjs'

const storage = (entries = {}) => {
  const data = new Map(Object.entries(entries))
  return {
    getItem: k => data.get(k) ?? null,
    setItem: (k, v) => data.set(k, String(v)),
    removeItem: k => data.delete(k),
    key: i => [...data.keys()][i] ?? null,
    get length() { return data.size },
    dump: () => Object.fromEntries(data),
  }
}

test('密钥导出：旧线路内联 Key、向量 Key、供应商 Key、面板令牌进聊天文字也不进瘦包，账键在包内', async () => {
  const secrets = ['sk-fake-vendor-111', 'sk-fake-route-222', 'sk-fake-vector-333', 'pat-fake-panel-444']
  const s = storage({
    'ai-home.vendors': JSON.stringify([{ id: 'v1', name: '中转', endpoint: 'https://a.example/v1', keys: [{ value: secrets[0] }] }]),
    'ai-home.routeState': JSON.stringify({ routes: [{ id: 'r1', apiKey: secrets[1] }] }),
    'ai-home.vectorRecall.yan': JSON.stringify({ apiKey: secrets[2], model: 'bge' }),
    'ai-home.relayLedger.v1': JSON.stringify({ version: 1, sites: { 'https://a.example': { method: 'panel', panelToken: secrets[3], panelUserId: '7' } } }),
    'ai-home.conversations': JSON.stringify({ yan: [{ id: 'c1', messages: [{ role: 'user', content: '我的钥匙 ' + secrets.join(' ') }] }] }),
    'ai-home.tokenLedger.v1': JSON.stringify({ version: 1, rows: {}, seen: [] }),
    'ai-home.usagePricing': JSON.stringify({ yan: {} }),
    'ai-home.mediaUsage.yan': JSON.stringify([]),
    'ai-home.backgroundBudget.v1': JSON.stringify({ dailyTokens: 1000 }),
  })
  const payload = await buildBackupPayload('full', ['yan'], {
    storage: s, localMode: true,
    collectIndexed: async () => ({}),
    collectAlbum: async () => ({ rows: [] }),
    collectMemorySnapshot: async () => ({ emotions: {}, dreams: {}, tombstones: [] }),
  })
  const exported = JSON.stringify(payload)
  for (const secret of secrets) assert.equal(exported.includes(secret), false, 'secret leaked')
  const local = payload.data.local
  for (const key of ['ai-home.tokenLedger.v1', 'ai-home.usagePricing', 'ai-home.mediaUsage.yan', 'ai-home.relayLedger.v1', 'ai-home.backgroundBudget.v1'])
    assert.ok(key in local, key)
})

test('账目往返：恢复旧账不让累计变小、不双计，面板令牌不被抹', async () => {
  const current = JSON.stringify({ version: 1, migratedAt: '2026-01-01', seen: ['a', 'b'], rows: {
    k: { assistantId: 'yan', channelKey: 'v1', channel: '中转', model: 'm', subscription: false, identified: true, sites: [], calls: 5, promptTokens: 500, completionTokens: 50, cachedTokens: 0, reasoningTokens: 0, totalTokens: 550, lastAt: '' },
  } })
  const incoming = JSON.stringify({ version: 1, migratedAt: '2026-02-01', seen: ['b', 'c'], rows: {
    k: { assistantId: 'yan', channelKey: 'v1', channel: '中转', model: 'm', subscription: false, identified: true, sites: [], calls: 3, promptTokens: 300, completionTokens: 30, cachedTokens: 0, reasoningTokens: 0, totalTokens: 330, lastAt: '' },
  } })
  const merged = JSON.parse(mergeTokenLedgerValues(current, incoming))
  assert.equal(merged.rows.k.totalTokens, 550)
  assert.deepEqual(new Set(merged.seen), new Set(['a', 'b', 'c']))
  assert.equal(merged.migratedAt, '2026-01-01')
  // 整包恢复：包内账与本机合并，面板令牌保留本机
  const { restoreBackupLocal } = await import('../src/backupRestore.mjs').catch(() => ({}))
  if (restoreBackupLocal) {
    const s = storage({
      'ai-home.tokenLedger.v1': current,
      'ai-home.relayLedger.v1': JSON.stringify({ version: 1, sites: { 'https://a.example': { method: 'panel', panelToken: 'pat-local', panelUserId: '7' } } }),
    })
    const envelope = makeBackupEnvelope('full', {
      'ai-home.tokenLedger.v1': incoming,
      'ai-home.relayLedger.v1': JSON.stringify({ version: 1, sites: { 'https://a.example': { method: 'panel', hasPanelToken: true, panelUserId: '7' } } }),
    })
    await restoreBackupLocal(s, envelope, { mode: 'merge' }).catch(() => {})
    const ledger = JSON.parse(s.getItem('ai-home.tokenLedger.v1'))
    assert.equal(ledger.rows.k.totalTokens, 550)
    assert.equal(JSON.parse(s.getItem('ai-home.relayLedger.v1')).sites['https://a.example'].panelToken, 'pat-local')
  }
})

test('价格源唯一：旧 modelPricing 迁移、改价三处同价、同名模型不同渠道不串、估算单价兜底', () => {
  const s = storage({ 'ai-home.modelPricing': JSON.stringify({ 'model-x': { mode: 'perToken', input: '2000', output: '4000', cache: '' } }) })
  let { pricing } = loadLedgerPricing(s)
  const migrated = lookupLedgerPrice(pricing, 'yan', 'v1', 'model-x')
  assert.equal(isPriced(migrated), true)
  assert.equal(priceCost(migrated, { promptTokens: 1000, completionTokens: 1000, cachedTokens: 0 }).cost, 6)
  // 聊天面板/Token 页同走 saveLedgerPrice，Relay 估算读同一份
  pricing = saveLedgerPrice(s, pricing, 'yan', 'v1', 'model-x', false,
    { mode: 'perCall', price: '0.5', currency: '¥' })
  pricing = saveLedgerPrice(s, pricing, 'yan', 'v2', 'model-x', false,
    { mode: 'perCall', price: '2', currency: '$' })
  const rows = applyLedgerEstimates([
    { id: '1', at: '2026-12-23T10:00:00Z', assistantId: 'yan', vendorId: 'v1', model: 'model-x', promptTokens: 1, completionTokens: 1, cacheTokens: null },
    { id: '2', at: '2026-12-23T10:00:00Z', assistantId: 'yan', vendorId: 'v2', model: 'model-x', promptTokens: 1, completionTokens: 1, cacheTokens: null },
    { id: '3', at: '2026-12-23T10:00:00Z', assistantId: 'yan', vendorId: 'v3', model: 'other', promptTokens: 1, completionTokens: 1, cacheTokens: null },
  ], { pricing, vendors: [{ id: 'v3', name: '三号', endpoint: 'https://c.example/v1', balance: { estimatePerCall: 0.25, currency: '¥' } }] })
  assert.deepEqual(rows.map(r => [r.cost, r.currency]), [[0.5, '¥'], [2, '$'], [0.25, '¥']])
  // 未设价不冒充 0；订阅不计价
  assert.equal(priceCost(undefined, { promptTokens: 1, completionTokens: 1 }), null)
  assert.equal(lookupLedgerPrice(pricing, 'yan', 'v1', 'model-x', true), undefined)
})

test('未知不冒充 0：无 usage 入账未知条数、订阅不进未知/估算汇总', () => {
  const s = storage()
  const { ledger } = foldTokenLedgerStock(s, {
    conversationsByAssistant: { yan: [{ messages: [
      { role: 'assistant', usage: { model: 'm', vendorId: 'v1', vendor: '中转' } },
      { role: 'assistant', usage: { model: 'm', vendorId: 'v1', vendor: '中转', promptTokens: 10, completionTokens: 2 } },
    ] }] },
    notify: false,
  })
  const [row] = tokenLedgerRows(ledger, 'yan')
  assert.deepEqual([row.calls, row.totalTokens, row.unknownCalls], [2, 12, 1])
  const costs = summarizeLedgerCosts([
    { id: '1', at: new Date().toISOString(), currency: '¥', cost: null, subscription: false },
    { id: '2', at: new Date().toISOString(), currency: '¥', cost: null, subscription: true },
    { id: '3', at: new Date().toISOString(), currency: '¥', cost: 1.5, costSource: 'estimate', subscription: false },
  ])
  assert.deepEqual([costs.currencies[0].today.unknownCalls, costs.currencies[0].today.subscriptionCalls, costs.currencies[0].today.estimateCost], [1, 1, 1.5])
  assert.equal(isLowBalance(1, null), false)
  assert.equal(isLowBalance(1, 5), true)
})

test('失败入账：辅助 HTTP/网络失败、向量失败都有记录且标失败', async () => {
  const s = storage()
  const identify = () => ({ model: 'aux-m', vendorId: 'v1', vendor: '中转', site: 'a.example', subscription: false })
  await observeAuxiliaryRequest({ storage: s, person: 'yan', trigger: '夜梦', body: {}, identify,
    request: async () => ({ ok: false, status: 500, json: async () => ({}) }) }).catch(() => {})
  await observeAuxiliaryRequest({ storage: s, person: 'yan', trigger: '夜梦', body: {}, identify,
    request: async () => { throw new Error('network down') } }).catch(() => {})
  const media = readMediaUsage(s, 'yan')
  assert.equal(media.length, 2)
  assert.ok(media.every(row => row.usage.failed === true && row.usage.ok === false))
  let vectorInfo = null
  await embedBatch({ model: 'bge', endpoint: 'https://vec.example/v1', embeddingsUrl: 'https://vec.example/v1/embeddings', apiKey: 'k' }, ['你好'],
    async () => ({ ok: false, status: 429, json: async () => ({}) }),
    info => { vectorInfo = info }).catch(() => {})
  assert.deepEqual([vectorInfo.ok, vectorInfo.status], [false, 429])
  assert.ok(vectorInfo.estimatedTokens > 0)
})

test('中转私聊可见三源去重 + 同 host 两站只归一站 + 旧记录账户变化', () => {
  const vendors = [
    { id: 'v1', name: '酒栈', endpoint: 'https://api.jiuzhan.top/v1', keys: [{ value: 'k1' }] },
    { id: 'v2', name: '酒栈二号', endpoint: 'https://api.jiuzhan.top/v1', keys: [{ value: 'k2' }] },
  ]
  const chatUsage = { ledgerId: 'chat-1', at: '2026-12-23T10:00:00Z', model: 'gpt-x', vendorId: 'v1', vendor: '酒栈', site: 'api.jiuzhan.top', promptTokens: 100, completionTokens: 20 }
  const rows = ledgerCallRows({
    conversationsByAssistant: { yan: [{ messages: [{ role: 'assistant', usage: chatUsage }] }] },
    mediaByAssistant: { yan: [{ role: 'assistant', usage: chatUsage }] },
    agentByAssistant: { yan: [{ usage: chatUsage }] },
    legacyRecords: [{ at: '2026-12-22T10:00:00Z', model: 'gpt-x', vendorId: 'v1', site: 'api.jiuzhan.top', balanceChange: -0.3, currency: '¥' }],
    vendors,
  })
  assert.equal(rows.length, 2)
  assert.equal(rows.find(r => r.balanceChange !== null)?.balanceChange, -0.3)
  const sites = groupLedgerSites(vendors, rows)
  const owners = sites.filter(site => site.recordIds.length)
  assert.equal(owners.length, 1)
  assert.equal(owners[0].recordIds.length, 2)
})

test('后台软上限：可见账分类、超限只提醒一次、工作流不计入', () => {
  const s = storage()
  writeBackgroundBudget(s, { dailyTokens: 100 })
  const now = new Date().toISOString()
  recordMediaUsage(s, 'yan', { at: now, model: 'm', kind: 'dream', trigger: '夜梦', promptTokens: 80, completionTokens: 40 })
  recordMediaUsage(s, 'yan', { at: now, model: 'm', kind: 'workflow', trigger: '工作流', promptTokens: 9999, completionTokens: 0 })
  const today = backgroundUsageToday(s, 'yan')
  assert.deepEqual([today.calls, today.tokens, today.over], [1, 120, true])
  assert.equal(noteBackgroundBudget(s, 'yan'), true)
  assert.equal(noteBackgroundBudget(s, 'yan'), false)
})

test('media 裁剪到上限且存量无 id 先盖稳定 id；行归一化不 NaN', () => {
  const s = storage({ 'ai-home.mediaUsage.yan': JSON.stringify(
    Array.from({ length: MEDIA_USAGE_MAX + 5 }, (_, i) => ({ role: 'assistant', usage: { at: '2026-12-01T00:00:00Z', model: 'm' + i } }))) })
  recordMediaUsage(s, 'yan', { at: new Date().toISOString(), model: 'new', kind: 'image' })
  const rows = readMediaUsage(s, 'yan')
  assert.equal(rows.length, MEDIA_USAGE_MAX)
  assert.ok(rows.every(row => row.usage.ledgerId || row.usage.ledgerRunId))
  const normalized = normalizeLedgerRows({ k: { assistantId: 'yan', calls: '3', totalTokens: 'x', promptTokens: '10' } })
  assert.deepEqual([normalized.k.calls, normalized.k.totalTokens, normalized.k.promptTokens, normalized.k.unknownCalls], [3, 0, 10, 0])
})
