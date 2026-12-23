import test from 'node:test'
import assert from 'node:assert/strict'
import { selectMemoryRecall } from '../src/memoryRecall.mjs'
import { selectMemoryCandidateSet } from '../src/memoryDatabase.mjs'
import { buildMidTermSelection, writeMidTermState } from '../src/midTermMemory.mjs'
import { createHistoryIndex, historyPreflight } from '../src/historyIndex.mjs'
import { circleMemoryQuery, circleMemorySelection } from '../src/circleMemory.mjs'

const NOW = Date.parse('2026-12-23T20:00:00+08:00')
const DAY = 86400000
const rec = (id, at, text, extra = {}) => ({ id, assistantId: 'a', person: 'a', lifecycle: 'active',
  title: text.slice(0, 10), summary: text, content: text, keywords: '工作 吃饭',
  createdAt: new Date(at).toISOString(), updatedAt: new Date(at).toISOString(),
  occurredAt: new Date(at).toISOString(), ...extra })

test('闲聊随口提工作不连塞近期记录轮换（老提旧事噪声）', () => {
  const rows = Array.from({ length: 30 }, (_, i) =>
    rec('new' + i, NOW - i * 3600000, '今天聊了工作和吃饭，记录编号' + i))
  const { hits } = selectMemoryRecall(rows, '今天工作好忙，晚上想吃火锅', { now: NOW, assistantId: 'a' })
  assert.equal(hits.filter(h => h.channel === 'recent' || h.channel === 'facts').length, 0)
  // 短话题/话题问句单命中照常
  const passport = rec('p', NOW - DAY, '护照放在书桌第二个抽屉里', { keywords: '护照 抽屉' })
  assert.ok(selectMemoryRecall([passport], '护照呢', { now: NOW, assistantId: 'a' }).hits.length)
  assert.ok(selectMemoryRecall([passport], '昨天护照放哪了来着', { now: NOW, assistantId: 'a' }).hits.length)
})

test('泛问昨天记忆层兜底取昨天记录', () => {
  const y = rec('y', NOW - DAY, '护照放在书桌第二个抽屉里', { keywords: '护照' })
  const t = rec('t', NOW - 3600000, '今天买了牛奶', { keywords: '牛奶' })
  const { hits } = selectMemoryRecall([y, t], '昨天我们聊了什么', { now: NOW, assistantId: 'a' })
  assert.ok(hits.some(h => h.record.id === 'y'))
})

test('候选预筛：今天造几十条不挤掉昨天，强桶不挤掉 recent 保底', () => {
  const rows = []
  for (let i = 0; i < 3000; i++) rows.push(rec('old' + i, NOW - 60 * DAY, '我们聊了什么事情都说了，旧记录' + i))
  for (let i = 0; i < 40; i++) rows.push(rec('new' + i, NOW - i * 60000, '今天新整理记录' + i))
  rows.push(rec('yest', NOW - DAY, '护照在抽屉里', { keywords: '护照' }))
  const set = selectMemoryCandidateSet(rows, { query: '昨天我们聊了什么', forRecall: true, now: NOW })
  assert.ok(set.records.some(r => r.id === 'yest'), '昨天记录应在候选池')
  assert.ok(set.records.length <= 128)
})

test('中期：前天 highlights 为空时事件/详情补位，显式问扩预算', () => {
  const store = new Map()
  const storage = { getItem: k => store.get(k) ?? null, setItem: (k, v) => store.set(k, v) }
  const day = (date, detail, highlights, events = []) =>
    ({ date, detail, highlights, events, sourceRefs: [], manual: { detail: false, highlights: false }, updatedAt: NOW })
  writeMidTermState('a', { days: {
    '2026-12-21': day('2026-12-21', '前天把胶片相机送修了，师傅说一周后取。', [],
      [{ text: '胶片相机送修', at: '2026-12-21T10:00:00+08:00' }]),
    '2026-12-22': day('2026-12-22', '昨天护照放进书桌抽屉。', ['护照收好']),
    '2026-12-23': day('2026-12-23', '今天工作忙。', []),
  } }, storage)
  const sel = buildMidTermSelection('a', { now: NOW, timeZone: 'Asia/Shanghai', storage, query: '前天我们聊了什么' })
  assert.ok(sel.context.includes('胶片相机'), sel.context)
  const sel2 = buildMidTermSelection('a', { now: NOW, timeZone: 'Asia/Shanghai', storage, query: '胶片相机后来怎么样了' })
  assert.ok(sel2.context.includes('胶片相机'), sel2.context)
})

test('历史预检：最近/前几天/昨天晚上泛问走分段取样', () => {
  const idx = createHistoryIndex()
  idx.sync([{ id: 's1', messages: [
    { id: 'y1', role: 'user', content: '护照放在书桌第二个抽屉里了', at: new Date(NOW - DAY).toISOString() },
    { id: 't1', role: 'user', content: '今天天气不错', at: new Date(NOW - 3600000).toISOString() },
  ] }])
  for (const q of ['最近聊了什么', '前几天我们聊了什么', '昨天晚上我们都聊了些啥来着', '昨天那个证件放哪了']) {
    const pre = historyPreflight(idx, q, [], { now: NOW, timeZone: 'Asia/Shanghai' })
    assert.ok(pre.context.includes('护照'), q + ' outcome=' + pre.diagnostic.outcome)
  }
})

test('群聊：当前句不被上一条昨天时间锁污染，DB 冷却不挡第二位', () => {
  const q = circleMemoryQuery([
    { authorId: null, text: '昨天我们聊了耳机的事' },
    { authorId: 'a', text: '嗯' },
    { authorId: null, text: '护照在哪' },
  ])
  assert.ok(q.startsWith('护照在哪') && !q.includes('昨天'), q)
  const row = rec('p', NOW - 3600000, '护照放在书桌抽屉里', { keywords: '护照',
    lastRecalledAt: new Date(NOW - 60000).toISOString() })
  const sel = circleMemorySelection([row], 'a', '护照在哪', { members: ['a', 'b'], now: NOW })
  assert.ok(sel.hits.length, '甲刚注入过不能挡乙')
})

test('回声式摘要闲聊不连塞；同义问记忆层直达；真实泛问法', () => {
  const echo = Array.from({ length: 10 }, (_, i) =>
    rec('echo' + i, NOW - i * 3600000, '他今天工作好忙，晚上想吃火锅 编号' + i, { keywords: '工作安排 火锅' }))
  const idle = selectMemoryRecall(echo, '今天工作好忙，晚上想吃火锅', { now: NOW, assistantId: 'a' })
  assert.equal(idle.hits.length, 0)
  const passport = rec('pp', NOW - DAY, '护照放在书桌抽屉里', { keywords: '护照' })
  assert.ok(selectMemoryRecall([passport], '那个证件放哪了', { now: NOW, assistantId: 'a' }).hits.length)
  const idx = createHistoryIndex()
  idx.sync([{ id: 's1', messages: [
    { id: 'y1', role: 'user', content: '护照放在书桌第二个抽屉里了', at: new Date(NOW - DAY).toISOString() },
  ] }])
  for (const q of ['昨天都干嘛了', '最近有什么消息吗', '这几天都干嘛了', '最近在忙什么', '最近怎么样']) {
    const pre = historyPreflight(idx, q, [], { now: NOW, timeZone: 'Asia/Shanghai' })
    assert.ok(pre.context.includes('护照'), q + ' outcome=' + pre.diagnostic.outcome)
  }
})
