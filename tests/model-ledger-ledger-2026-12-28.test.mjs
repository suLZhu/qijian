import test from 'node:test'
import assert from 'node:assert/strict'
import { buildBackupPayload } from '../src/backupService.mjs'
import { loadLedgerPricing, lookupLedgerPrice, saveLedgerPrice, priceCost, isPriced } from '../src/ledgerPricing.mjs'
import { ledgerCallRows, recordMediaUsage, readMediaUsage, MEDIA_USAGE_MAX, mergeMediaUsageRows, recordVoiceAttempt, httpStatusFromError, failedChatUsage } from '../src/usageLedger.mjs'
import { applyLedgerEstimates, groupLedgerSites, summarizeLedgerCosts, isLowBalance } from '../src/relayLedger.mjs'
import { foldTokenLedgerStockAsync, tokenLedgerRows, mergeTokenLedgerValues, normalizeLedgerRows, ledgerRecordHash } from '../src/tokenLedger.mjs'
import { executeBackupRestore } from '../src/backupRestore.mjs'
import { mergeAssistantChatRestore } from '../src/backupAssistant.mjs'
import { clearRestoreCommittedForTests } from '../src/restoreWriteGate.mjs'
import { readChatStream } from '../src/chatStream.mjs'
import { synthesizeConfiguredSpeech } from '../src/speechProtocol.mjs'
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
  // 整包恢复真路径（executeBackupRestore）：包内账与本机合并只增
  // 不减，面板令牌保留本机，media 无 id 行恢复两次不涨。
  const mediaRow = { role: 'assistant', usage: { at: '2026-12-20T10:00:00Z', model: 'm', vendorId: 'v1', promptTokens: 10, completionTokens: 2, kind: 'image' } }
  const s = storage({
    'ai-home.tokenLedger.v1': current,
    'ai-home.relayLedger.v1': JSON.stringify({ version: 1, sites: { 'https://a.example': { method: 'panel', panelToken: 'pat-local', panelUserId: '7' } } }),
    'ai-home.mediaUsage.yan': JSON.stringify([mediaRow]),
  })
  const local = {
    'ai-home.tokenLedger.v1': incoming,
    'ai-home.relayLedger.v1': JSON.stringify({ version: 1, sites: { 'https://a.example': { method: 'panel', hasPanelToken: true, panelUserId: '7' } } }),
    'ai-home.mediaUsage.yan': JSON.stringify([mediaRow,
      { role: 'assistant', usage: { at: '2026-12-21T10:00:00Z', model: 'm', vendorId: 'v1', promptTokens: 5, completionTokens: 1, kind: 'voice' } }]),
  }
  try {
    await executeBackupRestore({ storage: s, local, mode: 'merge', restoreScope: 'partial',
      applyIndexed: async () => async () => {}, syncServer: async () => {} })
    assert.equal(JSON.parse(s.getItem('ai-home.tokenLedger.v1')).rows.k.totalTokens, 550)
    assert.equal(JSON.parse(s.getItem('ai-home.relayLedger.v1')).sites['https://a.example'].panelToken, 'pat-local')
    assert.equal(JSON.parse(s.getItem('ai-home.mediaUsage.yan')).length, 2)
    // 同一包再恢复一次（模拟刷新后）：账不涨、media 不涨。
    clearRestoreCommittedForTests()
    await executeBackupRestore({ storage: s, local, mode: 'merge', restoreScope: 'partial',
      applyIndexed: async () => async () => {}, syncServer: async () => {} })
    assert.equal(JSON.parse(s.getItem('ai-home.tokenLedger.v1')).rows.k.totalTokens, 550)
    assert.equal(JSON.parse(s.getItem('ai-home.mediaUsage.yan')).length, 2)
  } finally { clearRestoreCommittedForTests() }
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

test('未知不冒充 0：无 usage 入账未知条数、订阅不进未知/估算汇总', async () => {
  const s = storage()
  const { ledger } = await foldTokenLedgerStockAsync(s, {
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

// ---- 账侧独立复扫 P1 回归（2026-12-28）---------------------------

test('P1-1 分助手语音/生图独立 Key 裸值不进瘦包（聊天引用后真实导出零命中）', async () => {
  const speechKey = 'sk-fake-speech-555', imageKey = 'sk-fake-image-666'
  const s = storage({
    'ai-home.speech.local-key.yan': JSON.stringify({ binding: 'compatible|https://tts.example', value: speechKey }),
    'ai-home.image.local-key.yan': JSON.stringify({ endpoint: 'https://img.example', value: imageKey }),
    'ai-home.conversations': JSON.stringify({ yan: [{ id: 'c1', messages: [
      { role: 'user', content: '语音钥匙 ' + speechKey + ' 生图钥匙 ' + imageKey },
    ] }] }),
  })
  const payload = await buildBackupPayload('full', ['yan'], {
    storage: s, localMode: true,
    collectIndexed: async () => ({}),
    collectAlbum: async () => ({ rows: [] }),
    collectMemorySnapshot: async () => ({ emotions: {}, dreams: {}, tombstones: [] }),
  })
  const exported = JSON.stringify(payload)
  assert.equal(exported.includes(speechKey), false, '语音裸 Key 漏进瘦包')
  assert.equal(exported.includes(imageKey), false, '生图裸 Key 漏进瘦包')
})

test('P1-2 存量无 id media 折算→盖章→再折算不双计（3 条 + 新 1 条 = 4 条）', async () => {
  const legacy = [1, 2, 3].map(i => ({ role: 'assistant', usage: {
    at: '2026-12-2' + i + 'T10:00:00Z', model: 'm', vendorId: 'v1', vendor: '中转',
    promptTokens: 10 * i, completionTokens: i, kind: 'image',
  } }))
  // 旧账 seen 里是旧下标形态 id（升级前折算过）：新折算认 alt 不双加。
  const s = storage({
    'ai-home.mediaUsage.yan': JSON.stringify(legacy),
    'ai-home.tokenLedger.v1': JSON.stringify({ version: 1, migratedAt: '2026-12-01',
      seen: [0, 1, 2].map(i => ledgerRecordHash('media:yan:' + i + '#0')),
      rows: { [JSON.stringify(['yan', 'v1', 'm', false])]: { assistantId: 'yan', channelKey: 'v1', channel: '中转', model: 'm',
        subscription: false, identified: true, sites: [], calls: 3,
        promptTokens: 60, completionTokens: 6, cachedTokens: 0, reasoningTokens: 0,
        totalTokens: 66, unknownCalls: 0, cacheUnknownCalls: 0, estimatedTokens: 0, estimatedCalls: 0, lastAt: '' } } }),
  })
  let { ledger, added } = await foldTokenLedgerStockAsync(s, { mediaByAssistant: { yan: readMediaUsage(s, 'yan') }, notify: false })
  assert.equal(added, 0)
  assert.equal(tokenLedgerRows(ledger, 'yan')[0].calls, 3)
  // 新记一条：存量三条被盖稳定 id；再折算整批只多新的一条。
  recordMediaUsage(s, 'yan', { at: new Date().toISOString(), model: 'm', vendorId: 'v1', vendor: '中转', promptTokens: 40, completionTokens: 4, kind: 'image' })
  const rows = readMediaUsage(s, 'yan')
  assert.equal(rows.length, 4)
  assert.ok(rows.every(row => row.usage.ledgerId))
  ;({ ledger, added } = await foldTokenLedgerStockAsync(s, { mediaByAssistant: { yan: rows }, notify: false }))
  const [row] = tokenLedgerRows(ledger, 'yan')
  assert.deepEqual([row.calls, row.totalTokens], [4, 110])
  // 再折算一次仍是 4 条。
  ;({ ledger, added } = await foldTokenLedgerStockAsync(s, { mediaByAssistant: { yan: readMediaUsage(s, 'yan') }, notify: false }))
  assert.equal(added, 0)
  assert.equal(tokenLedgerRows(ledger, 'yan')[0].calls, 4)
})

test('P1-3 恢复 media 并集无 id 去重：同包恢复两次不涨，真同用量两条不误合并', () => {
  const a = { role: 'assistant', usage: { at: '2026-12-20T10:00:00Z', model: 'm', promptTokens: 10, completionTokens: 2, kind: 'image' } }
  const b = { role: 'assistant', usage: { at: '2026-12-21T10:00:00Z', model: 'm', promptTokens: 5, completionTokens: 1, kind: 'voice' } }
  // 本机已有 a，包里有两条真 a（同时间同用量）+ b：合并应是 a,a,b。
  const merged = mergeMediaUsageRows([a], [a, a, b])
  assert.equal(merged.length, 3)
  assert.ok(merged.every(row => row.usage.ledgerId))
  assert.notEqual(merged[0].usage.ledgerId, merged[1].usage.ledgerId)
  // 同一包再恢复：不涨。
  assert.equal(mergeMediaUsageRows(merged, [a, a, b]).length, 3)
  // 两边都有 id 且 id 不同的同内容行是真两条，不误合并。
  const ided = id => ({ role: 'assistant', usage: { ...a.usage, ledgerId: id } })
  assert.equal(mergeMediaUsageRows([ided('x1')], [ided('x2')]).length, 2)
  assert.equal(mergeMediaUsageRows([ided('x1')], [ided('x1')]).length, 1)
  // 按助手恢复同口径。
  const aid = 'assistant-yan1'
  const s = storage({ ['ai-home.mediaUsage.' + aid]: JSON.stringify([a]) })
  const incoming = { 'ai-home.conversations': JSON.stringify({ [aid]: [] }),
    'ai-home.messages': JSON.stringify({ [aid]: [] }),
    'ai-home.activeConversationIds': JSON.stringify({ [aid]: '' }),
    ['ai-home.mediaUsage.' + aid]: JSON.stringify([a, b]) }
  const once = mergeAssistantChatRestore(s, incoming, aid)
  assert.equal(JSON.parse(once['ai-home.mediaUsage.' + aid]).length, 2)
  const s2 = storage({ ['ai-home.mediaUsage.' + aid]: once['ai-home.mediaUsage.' + aid] })
  const twice = mergeAssistantChatRestore(s2, incoming, aid)
  assert.equal(JSON.parse(twice['ai-home.mediaUsage.' + aid]).length, 2)
})

test('P1-4 辅助流式中途断记失败不记成功，已收 usage 照记、没收记未知', async () => {
  const identify = () => ({ model: 'aux-m', vendorId: 'v1', vendor: '中转', site: 'a.example', subscription: false })
  const sse = (chunks, failAtEnd) => {
    let step = 0
    return new Response(new ReadableStream({
      pull(controller) {
        const enc = new TextEncoder()
        if (step < chunks.length) { controller.enqueue(enc.encode('data: ' + JSON.stringify(chunks[step++]) + '\n\n')); return }
        if (failAtEnd) controller.error(new Error('stream broke'))
        else { controller.enqueue(enc.encode('data: [DONE]\n\n')); controller.close() }
      },
    }), { headers: { 'Content-Type': 'text/event-stream' } })
  }
  // 流断且 usage 帧已到：记失败，Token 用实报。
  const s1 = storage()
  const r1 = await observeAuxiliaryRequest({ storage: s1, person: 'yan', trigger: '三人群聊',
    body: { stream: true, messages: [] }, identify,
    request: async () => sse([{ choices: [{ delta: { content: 'hi' } }], usage: { prompt_tokens: 30, completion_tokens: 5 } }], true) })
  await assert.rejects(readChatStream(r1))
  let media = readMediaUsage(s1, 'yan')
  assert.equal(media.length, 1)
  assert.deepEqual([media[0].usage.failed, media[0].usage.ok, media[0].usage.promptTokens], [true, false, 30])
  // 流断且 usage 没到：记失败，Token 未知不填 0。
  const s2 = storage()
  const r2 = await observeAuxiliaryRequest({ storage: s2, person: 'yan', trigger: '夜梦',
    body: { stream: true, messages: [] }, identify,
    request: async () => sse([{ choices: [{ delta: { content: 'hi' } }] }], true) })
  await assert.rejects(readChatStream(r2))
  media = readMediaUsage(s2, 'yan')
  assert.equal(media.length, 1)
  assert.deepEqual([media[0].usage.failed, media[0].usage.promptTokens], [true, undefined])
  // 正常走完：记成功。
  const s3 = storage()
  const r3 = await observeAuxiliaryRequest({ storage: s3, person: 'yan', trigger: '夜梦',
    body: { stream: true, messages: [] }, identify,
    request: async () => sse([{ choices: [{ delta: { content: 'hi' }, finish_reason: 'stop' }], usage: { prompt_tokens: 9, completion_tokens: 1 } }], false) })
  await readChatStream(r3)
  media = readMediaUsage(s3, 'yan')
  assert.deepEqual([media[0].usage.ok, media[0].usage.failed, media[0].usage.promptTokens], [true, false, 9])
})

test('P1-5 语音合成失败入账、试测失败入账，没发出不虚记；首轮聊天失败补记', async () => {
  const settings = { provider: 'compatible', source: 'independent', endpoint: 'https://tts.example/v1',
    model: 'tts-m', voice: 'alloy', path: 'audio/speech' }
  // HTTP 500：onAttempt 给出来源，记失败未知一笔带状态。
  const s = storage()
  let attempt = null
  await assert.rejects(synthesizeConfiguredSpeech({ settings, text: '你好', apiKey: 'k-fake',
    onAttempt: info => { attempt = info },
    fetchImpl: async () => new Response('err', { status: 500 }) }))
  assert.ok(attempt && attempt.model === 'tts-m')
  recordVoiceAttempt(s, 'yan', attempt, { ok: false, trial: true, status: 500 })
  let media = readMediaUsage(s, 'yan')
  assert.equal(media.length, 1)
  assert.deepEqual([media[0].usage.kind, media[0].usage.failed, media[0].usage.trial, media[0].usage.status, media[0].usage.site],
    ['voice', true, true, 500, 'tts.example'])
  assert.equal(media[0].usage.promptTokens, undefined)
  // 成功记成功一笔。
  attempt = null
  const result = await synthesizeConfiguredSpeech({ settings, text: '你好', apiKey: 'k-fake',
    onAttempt: info => { attempt = info },
    fetchImpl: async () => new Response(new Uint8Array([1, 2, 3]), { headers: { 'Content-Type': 'audio/wav' } }) })
  recordVoiceAttempt(s, 'yan', result, { ok: true })
  media = readMediaUsage(s, 'yan')
  assert.equal(media.length, 2)
  assert.equal(media[1].usage.ok, true)
  // 没 Key 配置校验就拦下：onAttempt 不回调，调用方不记。
  attempt = null
  await assert.rejects(synthesizeConfiguredSpeech({ settings, text: '你好', apiKey: '',
    onAttempt: info => { attempt = info },
    fetchImpl: async () => { throw new Error('不应发出') } }))
  assert.equal(attempt, null)
  assert.equal(httpStatusFromError(new Error('语音接口（HTTP 429）：限流')), 429)
  // 首轮聊天失败：usageRounds 空、已发出 → 补记失败未知轮次。
  const attempted = { model: 'm', vendorId: 'v1', vendor: '中转', site: 'a.example', subscription: false }
  const failed = failedChatUsage({ rounds: [], attempted, attemptSent: true, ledgerId: 'f1' })
  assert.equal(failed.failed, true)
  assert.equal(failed.rounds.length, 1)
  assert.equal(failed.rounds[0].promptTokens, undefined)
  // 没发出不虚记；已完成轮次不重复加 attempted。
  assert.equal(failedChatUsage({ rounds: [], attempted, attemptSent: false }), undefined)
  const done = { ...attempted, promptTokens: 10, completionTokens: 2 }
  assert.equal(failedChatUsage({ rounds: [done], attempted: done, attemptSent: true }).rounds.length, 1)
  // 失败用量进三源账本可见且标失败、Token 未知。
  const rows = ledgerCallRows({ mediaByAssistant: { yan: [{ role: 'assistant', usage: failed }] } })
  assert.deepEqual([rows[0].failed, rows[0].promptTokens], [true, null])
})

test('近P1 无供应商无站点失败行在中转账本有未记录来源站点行', async () => {
  const s = storage()
  const identify = () => ({ model: 'aux-m', vendorId: 'v1', vendor: '中转', site: 'a.example', subscription: false })
  await assert.rejects(observeAuxiliaryRequest({ storage: s, person: 'yan', trigger: '夜梦',
    body: { messages: [] }, identify,
    request: async () => { throw new Error('network down') } }))
  const rows = ledgerCallRows({ mediaByAssistant: { yan: readMediaUsage(s, 'yan') } })
  assert.equal(rows.length, 1)
  assert.equal(rows[0].failed, true)
  const sites = groupLedgerSites([], rows)
  assert.equal(sites.length, 1)
  assert.equal(sites[0].name, '未记录来源')
  assert.deepEqual(sites[0].recordIds, [rows[0].id])
})

test('累计账含缓存未知轮次，不得把已知缓存小计冒充全部缓存计价', () => {
  const row = {calls:2,promptTokens:1000,completionTokens:100,cachedTokens:100,cacheUnknownCalls:1}
  assert.equal(priceCost({mode:'perToken',price:'',inputPrice:'1',outputPrice:'1',cachePrice:'0.1',currency:'¥'},row),null)
  assert.equal(priceCost({mode:'perToken',price:'',inputPrice:'1',outputPrice:'1',cachePrice:'1',currency:'¥'},row).cost,1.1)
  assert.equal(priceCost({mode:'perToken',price:'',inputPrice:'',outputPrice:'1',currency:'¥'},row),null)
})
