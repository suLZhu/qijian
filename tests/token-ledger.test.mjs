import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  foldTokenLedgerStockAsync, ingestTokenEntries, ledgerEntriesFromConversations,
  loadTokenLedger, recordTokenLedgerUsage, tokenLedgerRows, TOKEN_LEDGER_KEY,
  flushTokenLedger,
} from '../src/tokenLedger.mjs'
import { readMediaUsage, recordMediaUsage } from '../src/usageLedger.mjs'

function storage(entries = []) {
  const data = new Map(entries)
  return {
    getItem: k => data.get(k) ?? null,
    setItem: (k, v) => data.set(k, String(v)),
    removeItem: k => data.delete(k),
    dump: () => Object.fromEntries(data),
  }
}
const round = (extra = {}) => ({
  model: 'model-a', vendorId: 'relay-1', vendor: '中转甲', site: 'a.example.test',
  promptTokens: 1000, completionTokens: 200, cachedTokens: 600, reasoningTokens: 50,
  at: '2026-12-01T10:00:00Z', ...extra,
})
const msg = (id, usage) => ({ id, role: 'assistant', at: '2026-12-01T10:00:00Z', usage })

test('存量折算逐行对账，重复折算不双加', async () => {
  const conversations = {
    yan: [{ id: 'c1', messages: [
      msg('m1', { ...round(), rounds: [round(), round({ model: 'model-b', promptTokens: 500, completionTokens: 100, cachedTokens: 0 })] }),
      msg('m2', { model: 'sub-model', vendorId: 'sub', vendor: '订阅家', subscription: true, promptTokens: 300, completionTokens: 40, at: '2026-12-02T10:00:00Z' }),
      msg('m3', { model: 'old-model', promptTokens: 10, completionTokens: 5 }),
      { id: 'u1', role: 'user', content: 'hi' },
    ] }],
    shuo: [{ id: 'c2', messages: [msg('m9', round({ promptTokens: 77, completionTokens: 3 }))] }],
  }
  const media = { yan: [{ role: 'assistant', usage: round({ model: 'tts', promptTokens: 0, completionTokens: 0 }) }] }
  const s = storage()
  const { ledger, added } = await foldTokenLedgerStockAsync(s, {
    conversationsByAssistant: conversations, mediaByAssistant: media, notify: false,
  })
  assert.equal(added, 6)
  const rows = tokenLedgerRows(ledger, 'yan')
  assert.deepEqual(rows.map(r => [r.model, r.calls, r.totalTokens]).sort(), [
    ['model-a', 1, 1200], ['model-b', 1, 600], ['old-model', 1, 15], ['sub-model', 1, 340], ['tts', 1, 0],
  ].sort())
  // 二次折算（恢复/重开页面）零新增，账面不变
  const before = s.getItem(TOKEN_LEDGER_KEY)
  const again = await foldTokenLedgerStockAsync(s, {
    conversationsByAssistant: conversations, mediaByAssistant: media, notify: false,
  })
  assert.equal(again.added, 0)
  assert.deepEqual(tokenLedgerRows(again.ledger, 'yan'), rows)
  assert.ok(before)
})

test('连发相加：实时入账逐条累加，同一记录重试不双加', () => {
  const s = storage()
  for (let i = 0; i < 5; i++) {
    assert.equal(recordTokenLedgerUsage(s, 'yan', { ...round(), ledgerId: 'gen-' + i }), 1)
  }
  // 重试同一条（同 ledgerId）不再加
  assert.equal(recordTokenLedgerUsage(s, 'yan', { ...round(), ledgerId: 'gen-3' }), 0)
  const [row] = tokenLedgerRows(loadTokenLedger(s), 'yan')
  assert.equal(row.calls, 5)
  assert.equal(row.totalTokens, 5 * 1200)
  assert.equal(row.promptTokens, 5000)
  assert.equal(row.completionTokens, 1000)
  assert.equal(row.cachedTokens, 3000)
  assert.equal(row.reasoningTokens, 250)
})

test('重新生成：原用量挪进 media 不双加，新用量照常累加', async () => {
  const s = storage()
  // 存量消息先折算
  const conversations = { yan: [{ id: 'c1', messages: [msg('m1', round())] }] }
  await foldTokenLedgerStockAsync(s, { conversationsByAssistant: conversations, notify: false })
  // 重新生成把原用量（无 ledgerId 的存量）按原消息键挪进 media
  recordMediaUsage(s, 'yan', { ...round(), ledgerId: 'msg:yan:c1:m1' })
  // 新回复用量实时入账
  recordTokenLedgerUsage(s, 'yan', { ...round({ promptTokens: 800, completionTokens: 100 }), ledgerId: 'gen-new' })
  // 页面再折算：消息已被新用量替换
  const replaced = { yan: [{ id: 'c1', messages: [msg('m1', { ...round({ promptTokens: 800, completionTokens: 100 }), ledgerId: 'gen-new' })] }] }
  const { ledger, added } = await foldTokenLedgerStockAsync(s, {
    conversationsByAssistant: replaced,
    mediaByAssistant: { yan: readMediaUsage(s, 'yan') },
    notify: false,
  })
  assert.equal(added, 0)
  const [row] = tokenLedgerRows(ledger, 'yan')
  assert.equal(row.calls, 2)
  assert.equal(row.totalTokens, 1200 + 900)
})

test('agent 两处副本（消息+运行记录）只计一次', async () => {
  const s = storage()
  const usage = { ...round(), ledgerId: 'gen-agent', ledgerRunId: 'run-1' }
  recordTokenLedgerUsage(s, 'yan', usage, 'run:run-1')
  const { ledger, added } = await foldTokenLedgerStockAsync(s, {
    conversationsByAssistant: { yan: [{ id: 'c1', messages: [msg('m1', usage)] }] },
    agentMessagesByAssistant: { yan: [{ role: 'assistant', usage, runId: 'run-1' }] },
    notify: false,
  })
  assert.equal(added, 0)
  assert.equal(tokenLedgerRows(ledger, 'yan')[0].calls, 1)
})

test('删聊天后账面不减（只增），恢复旧账本重扫补齐', async () => {
  const s = storage()
  const conversations = { yan: [{ id: 'c1', messages: [msg('m1', round()), msg('m2', round())] }] }
  await foldTokenLedgerStockAsync(s, { conversationsByAssistant: conversations, notify: false })
  const emptied = await foldTokenLedgerStockAsync(s, { conversationsByAssistant: { yan: [] }, notify: false })
  assert.equal(tokenLedgerRows(emptied.ledger, 'yan')[0].calls, 2)
  // 只恢复聊天、账本是空的：折算补齐历史
  const fresh = storage()
  const refolded = await foldTokenLedgerStockAsync(fresh, { conversationsByAssistant: conversations, notify: false })
  assert.equal(refolded.added, 2)
  assert.equal(tokenLedgerRows(refolded.ledger, 'yan')[0].totalTokens, 2400)
})

test('渠道改名不另开行，显示名跟最新一条', () => {
  const s = storage()
  recordTokenLedgerUsage(s, 'yan', { ...round({ vendor: '旧名字' }), ledgerId: 'a' })
  recordTokenLedgerUsage(s, 'yan', { ...round({ vendor: '新名字', at: '2026-12-03T10:00:00Z' }), ledgerId: 'b' })
  const rows = tokenLedgerRows(loadTokenLedger(s), 'yan')
  assert.equal(rows.length, 1)
  assert.equal(rows[0].channel, '新名字')
  assert.equal(rows[0].calls, 2)
})

test('大库折算耗时与 seen 体积', async () => {
  const messages = Array.from({ length: 30000 }, (_, i) => msg('m' + i, round({ promptTokens: 100 + i % 50 })))
  const conversations = { yan: [{ id: 'big', messages }] }
  const s = storage()
  const started = performance.now()
  const { ledger, added } = await foldTokenLedgerStockAsync(s, { conversationsByAssistant: conversations, notify: false })
  const foldMs = performance.now() - started
  assert.equal(added, 30000)
  assert.equal(tokenLedgerRows(ledger, 'yan')[0].calls, 30000)
  const bytes = s.getItem(TOKEN_LEDGER_KEY).length
  console.log(`  [ledger] 3万条折算 ${foldMs.toFixed(0)}ms，账本 ${bytes}B`)
  assert.ok(foldMs < 3000, '折算太慢 ' + foldMs)
  // 重扫对账（开页面）也要快
  const started2 = performance.now()
  const again = await foldTokenLedgerStockAsync(s, { conversationsByAssistant: conversations, notify: false })
  const refoldMs = performance.now() - started2
  console.log(`  [ledger] 3万条重扫对账 ${refoldMs.toFixed(0)}ms`)
  assert.equal(again.added, 0)
  assert.ok(refoldMs < 3000, '重扫太慢 ' + refoldMs)
})

test('ingest 只增：负数/坏数据不扣账', () => {
  const ledger = { version: 1, migratedAt: '', rows: {}, seen: [] }
  const entries = ledgerEntriesFromConversations('yan', [{ id: 'c', messages: [
    msg('m1', { model: 'x', vendorId: 'v', promptTokens: -5, completionTokens: 'oops' }),
  ] }])
  assert.equal(ingestTokenEntries(ledger, entries), 1)
  const [row] = tokenLedgerRows(ledger, 'yan')
  assert.equal(row.totalTokens, 0)
  assert.equal(row.calls, 1)
})

test('31 写合并：连发入账不逐条写盘，flush 后落盘且不双加', () => {
  let writes = 0
  const data = new Map()
  const s = {
    getItem: k => data.get(k) ?? null,
    setItem: (k, v) => { if (k === TOKEN_LEDGER_KEY) writes++; data.set(k, String(v)) },
    removeItem: k => data.delete(k),
  }
  for (let i = 0; i < 10; i++) recordTokenLedgerUsage(s, 'yan', { ...round(), ledgerId: 'burst-' + i })
  assert.equal(writes, 0, '入账不应逐条同步写盘')
  assert.equal(tokenLedgerRows(loadTokenLedger(s), 'yan')[0].calls, 10, '未落盘时读账也要看到最新')
  assert.equal(flushTokenLedger(s), true)
  assert.equal(writes, 1)
  assert.equal(flushTokenLedger(s), false, '无待写时 flush 不写盘')
  // 落盘后同记录重试不双加
  assert.equal(recordTokenLedgerUsage(s, 'yan', { ...round(), ledgerId: 'burst-3' }), 0)
})

test('31 折算无新增不写盘；异步分片账本幂等', async () => {
  let writes = 0
  const data = new Map()
  const s = {
    getItem: k => data.get(k) ?? null,
    setItem: (k, v) => { if (k === TOKEN_LEDGER_KEY) writes++; data.set(k, String(v)) },
    removeItem: k => data.delete(k),
  }
  const messages = []
  for (let i = 0; i < 5000; i++) messages.push(msg('m' + i, round()))
  const conversations = { yan: [{ id: 'c1', messages }] }
  let yields = 0
  const first = await foldTokenLedgerStockAsync(s, { conversationsByAssistant: conversations, notify: false },
    async () => { yields++ })
  assert.equal(first.added, 5000)
  assert.ok(yields >= 2, '大库折算必须分片让主线程，实际让行 ' + yields)
  const writesAfterFirst = writes
  const again = await foldTokenLedgerStockAsync(s, { conversationsByAssistant: conversations, notify: false },
    async () => {})
  assert.equal(again.added, 0)
  assert.equal(writes, writesAfterFirst, '无新增折算不许写盘')
  assert.equal(tokenLedgerRows(again.ledger, 'yan')[0].calls, 5000)
})

test('并发折算让行期间实时入账和第二个折算不会丢 seen 或重复计算', async () => {
  const s = storage()
  const live = {...round(), ledgerId: 'live'}
  const historical = {...round(), ledgerId: 'historical'}
  let entered = false
  const sources = {conversationsByAssistant:{yan:[{id:'c',messages:[msg('hist',historical)]}]},notify:false}
  const first = await foldTokenLedgerStockAsync(s,sources,async () => {
    if (entered) return
    entered = true
    assert.equal(recordTokenLedgerUsage(s,'yan',historical),0,'已折算的历史先发布去重标记')
    assert.equal(recordTokenLedgerUsage(s,'yan',live),1)
    const parallel = await foldTokenLedgerStockAsync(s, sources, async()=>{})
    assert.equal(parallel.added,0)
  })
  assert.equal(first.added,1)
  assert.equal(recordTokenLedgerUsage(s,'yan',live),0,'实时新增的标记不能被旧折算覆盖')
  assert.equal(tokenLedgerRows(loadTokenLedger(s),'yan')[0].calls,2)
  const persisted = JSON.parse(s.getItem(TOKEN_LEDGER_KEY))
  assert.equal(persisted.seen.length,2)
  assert.equal(Object.values(persisted.rows)[0].calls,2)
})

test('账本独立分叉可精确相加，交叠分叉保留可靠下界并明示不确定', async () => {
  const {mergeTokenLedgerValues}=await import('../src/tokenLedger.mjs')
  const a=storage(), b=storage()
  recordTokenLedgerUsage(a,'yan',{...round(),ledgerId:'a'})
  recordTokenLedgerUsage(b,'yan',{...round(),ledgerId:'b'})
  flushTokenLedger(a);flushTokenLedger(b)
  const combined=JSON.parse(mergeTokenLedgerValues(a.getItem(TOKEN_LEDGER_KEY),b.getItem(TOKEN_LEDGER_KEY)))
  assert.equal(tokenLedgerRows(combined,'yan')[0].calls,2)
  assert.equal(combined.mergeUncertain,undefined)
  recordTokenLedgerUsage(a,'yan',{...round(),ledgerId:'overlap'})
  recordTokenLedgerUsage(b,'yan',{...round(),ledgerId:'overlap'})
  flushTokenLedger(a);flushTokenLedger(b)
  const overlap=JSON.parse(mergeTokenLedgerValues(a.getItem(TOKEN_LEDGER_KEY),b.getItem(TOKEN_LEDGER_KEY)))
  assert.equal(tokenLedgerRows(overlap,'yan')[0].calls,2)
  assert.equal(overlap.mergeUncertain,true)
  const restored=storage([[TOKEN_LEDGER_KEY,JSON.stringify(overlap)]])
  assert.equal(loadTokenLedger(restored).mergeUncertain,true)
})
