import test from 'node:test'
import assert from 'node:assert/strict'
import { runOrganizeRound } from '../src/memoryOrganizeRound.mjs'
import { buildMidTermContext, readMidTermState } from '../src/midTermMemory.mjs'
import { selectMemoryRecall } from '../src/memoryRecall.mjs'

// 顾惟 2026-12-21 报：1 记不住最近的事 3 老重复提旧事。
const now = Date.parse('2026-12-21T08:00:00+08:00')
const y = Date.parse('2026-12-20T21:00:00+08:00')
const m = (id, role, content, at) => ({ id, role, content, at: new Date(at).toISOString() })
const memStorage = () => {
  const store = new Map()
  return { getItem: k => store.get(k) ?? null, setItem: (k, v) => store.set(k, v) }
}
const salaryDay = JSON.stringify({ midTerm: { days: [{ date: '2026-12-20', detail: '他说工资到账八千', highlights: ['工资到账'], events: [{ text: '工资到账八千', sourceIds: ['u1'] }], sourceIds: ['u1'] }] }, traits: [], facts: [] })

test('昨天只聊三句（含工资）跨天也整理，今天注入能看到', async () => {
  const storage = memStorage()
  const result = await runOrganizeRound({ person: 'p1', now: () => now, storage, timeZone: 'Asia/Shanghai',
    generate: async () => salaryDay,
    conversations: [{ id: 'c1', messages: [
      m('u1', 'user', '工资到账了，八千', y),
      m('a1', 'assistant', '太好了恭喜你', y + 60000),
      m('u2', 'user', '明天想吃火锅', y + 120000),
    ] }] })
  assert.equal(result.status, 'success')
  assert.match(buildMidTermContext('p1', { now, timeZone: 'Asia/Shanghai', storage }), /工资到账/)
})

test('整理模型返回空 days 不推进游标，证据保留重试', async () => {
  const storage = memStorage()
  const conversations = [{ id: 'c1', messages: [
    m('u1', 'user', '工资到账了八千', y), m('a1', 'assistant', '好的知道了', y + 1000),
    m('u2', 'user', '明天吃火锅', y + 2000), m('a2', 'assistant', '好的知道了', y + 3000),
    m('u3', 'user', '周末去爬山', y + 4000),
  ] }]
  const empty = await runOrganizeRound({ person: 'p2', now: () => now, storage, timeZone: 'Asia/Shanghai',
    generate: async () => JSON.stringify({ midTerm: { days: [] }, traits: [], facts: [] }), conversations })
  assert.equal(empty.status, 'empty', '空产出明示 empty，不冒充成功')
  assert.equal(readMidTermState('p2', storage).cursor, 0, '游标不推进')
  assert.equal(readMidTermState('p2', storage).lastStatus, 'empty')
  const retry = await runOrganizeRound({ person: 'p2', now: () => now + 4 * 3600000, storage, timeZone: 'Asia/Shanghai',
    generate: async () => salaryDay, conversations })
  assert.equal(retry.status, 'success')
  assert.match(buildMidTermContext('p2', { now: now + 4 * 3600000, timeZone: 'Asia/Shanghai', storage }), /工资/)
})

test('敏感词行脱敏保留事件，不整句丢弃', async () => {
  const storage = memStorage()
  let seen = ''
  await runOrganizeRound({ person: 'p3', now: () => now, storage, timeZone: 'Asia/Shanghai',
    generate: async messages => { seen = messages[1].content; return salaryDay },
    conversations: [{ id: 'c1', messages: [
      m('u1', 'user', '工资打到银行卡了八千，卡号6222021234567890', y),
      m('a1', 'assistant', '好的知道了', y + 1000),
      m('u2', 'user', '明天吃火锅', y + 2000), m('a2', 'assistant', '好的知道了', y + 3000),
    ] }] })
  // P1-3（再扫）：证据外发默认连工资额一起脱敏（整理槽位可换供应商），
  // 事件本身保留；App 确认同供应商时可传 redactAmounts:false 保留金额。
  assert.match(seen, /工资打到银行卡了\[金额\]/)
  assert.doesNotMatch(seen, /6222021234567890/)
})

test('稳定记忆不超过配额时不连轮重复注入，相关时照常', () => {
  let recs = [1, 2].map(i => ({ id: 's' + i, person: 'p', title: '稳定' + i, content: '旧事' + i,
    summary: '旧事' + i, lifecycle: 'active', tier: 'pinned', category: '重要约定',
    createdAt: new Date(now - 30 * 86400000).toISOString() }))
  const round = (query, at) => {
    const sel = selectMemoryRecall(recs, query, { now: at, assistantId: 'p', budget: 4000, render: r => r.content })
    recs = recs.map(r => sel.hits.some(h => h.record.id === r.id)
      ? { ...r, lastRecalledAt: new Date(at).toISOString() } : r)
    return sel.hits.map(h => h.record.id)
  }
  assert.deepEqual(round('今天天气不错随便聊聊', now), ['s1', 's2'])
  assert.deepEqual(round('今天天气不错随便聊聊', now + 60000), [], '第二轮不重复塞')
  assert.deepEqual(round('今天天气不错随便聊聊', now + 120000), [])
  assert.ok(round('旧事1后来怎么样了', now + 180000).includes('s1'), '相关时照常浮现')
})

test('强相关旧事连轮不重复，明确问旧事照常', () => {
  let recs = [{ id: 'k1', person: 'p', title: '火锅', content: '上次吃火锅辣哭了',
    summary: '上次吃火锅辣哭了', keywords: '火锅', lifecycle: 'active',
    createdAt: new Date(now - 20 * 86400000).toISOString() }]
  const round = (query, at) => {
    const sel = selectMemoryRecall(recs, query, { now: at, assistantId: 'p', budget: 4000, render: r => r.content })
    recs = recs.map(r => sel.hits.some(h => h.record.id === r.id)
      ? { ...r, lastRecalledAt: new Date(at).toISOString() } : r)
    return sel.hits.map(h => h.record.id)
  }
  assert.deepEqual(round('火锅好吃吗', now), ['k1'])
  assert.deepEqual(round('火锅好吃吗', now + 60000), [], '同话题连轮不重复注入')
  assert.deepEqual(round('上次火锅那次怎么回事', now + 120000), ['k1'], '明确问旧事照常')
})
