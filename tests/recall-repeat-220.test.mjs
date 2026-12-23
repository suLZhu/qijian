import test from 'node:test'
import assert from 'node:assert/strict'
import { selectMemoryRecall, decayedRepeatWeight, recallCooldownFactor } from '../src/memoryRecall.mjs'
import { takeDreamTrace, peekDreamTraceNote, dreamMaterialPool } from '../src/nightDream.mjs'

const H = 3600000, DAY = 24 * H
const now = Date.parse('2026-12-19T12:00:00Z')
const rec = (id, extra = {}) => ({
  id, title: '桂花糯米藕', content: '他喜欢桂花糯米藕，桂花要新鲜的', keywords: '',
  lifecycle: 'active', createdAt: new Date(now - 30 * DAY).toISOString(),
  updatedAt: new Date(now - 30 * DAY).toISOString(), ...extra,
})

test('220 召回冷却分档降权，强相关豁免', () => {
  const at = ms => new Date(now - ms).toISOString()
  assert.equal(recallCooldownFactor({ lastRecalledAt: at(1 * H) }, now, false), 0.35)
  assert.equal(recallCooldownFactor({ lastRecalledAt: at(12 * H) }, now, false), 0.6)
  assert.equal(recallCooldownFactor({ lastRecalledAt: at(2 * DAY) }, now, false), 0.85)
  assert.equal(recallCooldownFactor({ lastRecalledAt: at(4 * DAY) }, now, false), 1)
  assert.equal(recallCooldownFactor({ lastRecalledAt: at(1 * H) }, now, true), 1, '强相关豁免')
  assert.equal(recallCooldownFactor({}, now, false), 1)
})

test('220 repeatWeight 按 repeatWeightAt 半衰期衰减', () => {
  const fresh = { repeatWeight: 0.6, repeatWeightAt: new Date(now).toISOString() }
  assert.equal(decayedRepeatWeight(fresh, now), 0.6)
  const half = { repeatWeight: 0.6, repeatWeightAt: new Date(now - 14 * DAY).toISOString() }
  assert.ok(Math.abs(decayedRepeatWeight(half, now) - 0.3) < 1e-9)
  assert.equal(decayedRepeatWeight({ repeatWeight: 0.6 }, now), 0.6, '无时间戳兼容存量')
})

test('220 facts 门槛：长句单词面沾边不进，短话题/关键词/双词面进', () => {
  const weak = rec('weak', { title: '桂花', content: '桂花开了' })
  // 2026-12-23 修订：只说「桂花」是短话题句，单命中就是真话题；
  // 长闲聊里沾一个词才算弱沾边不进 facts。
  assert.equal(selectMemoryRecall([weak], '桂花', { now }).hits.some(h => h.channel === 'facts'), true)
  const hitsWeak = selectMemoryRecall([weak], '今天路上看到桂花心情不错晚上想吃火锅', { now }).hits
  assert.equal(hitsWeak.some(h => h.channel === 'facts'), false)
  const strong = rec('strong', { keywords: '桂花糯米藕' })
  const hitsStrong = selectMemoryRecall([strong], '桂花糯米藕', { now }).hits
  assert.equal(hitsStrong.some(h => h.channel === 'facts'), true)
})

test('220 recent 要求相关；221 稳定事实配额2内 relationship 轮换', () => {
  const recentIrrelevant = rec('r1', {
    title: '无关近事', content: '昨天去超市买了纸巾',
    occurredAt: new Date(now - H).toISOString(),
  })
  const hits = selectMemoryRecall([recentIrrelevant], '桂花糯米藕', { now }).hits
  assert.equal(hits.some(h => h.channel === 'recent'), false, '无关 recent 不塞')
  const rel = [1, 2, 3].map(i => rec('rel' + i, {
    title: '相处' + i, content: '相处习惯' + i, category: '相处潜规则',
    lastRecalledAt: new Date(now - i * DAY).toISOString(),
  }))
  const relHits = selectMemoryRecall(rel, '今天天气', { now }).hits
    .filter(h => h.channel === 'stable')
  assert.equal(relHits.length, 2, '221 稳定事实配额2')
  assert.equal(relHits[0].record.id, 'rel3', '最久未召回的轮换上来')
})

test('221 pinned 进稳定事实配额2，超额按最久未召回轮换', () => {
  const pinned = [1, 2, 3, 4, 5, 6].map(i => rec('p' + i, {
    title: '置顶' + i, content: '置顶内容' + i, tier: 'pinned', activityTier: 'pinned',
    lastRecalledAt: new Date(now - i * H).toISOString(),
  }))
  const hits = selectMemoryRecall(pinned, '今天天气', { now }).hits
    .filter(h => h.channel === 'stable').map(h => h.record.id)
  assert.equal(hits.length, 2, '221 稳定事实配额2')
  assert.ok(!hits.includes('p1') && !hits.includes('p2'), '刚召回的置顶让位')
})

test('220 梦痕展示一次即消耗，助手隔离，两天过期', () => {
  const store = new Map()
  const storage = { getItem: k => store.get(k) ?? null, setItem: (k, v) => store.set(k, v) }
  const notes = [{ id: 'n1', nonFactual: true, createdAt: now - 8 * H, summary: '梦见江边有座桥', monologue: '梦见江边有座桥。' }]
  const taken = takeDreamTrace(notes, { now, assistantId: 'a', storage })
  assert.match(taken.text, /梦痕.*虚构/)
  assert.doesNotMatch(taken.text, /可以自然提起/)
  assert.equal(takeDreamTrace(notes, { now, assistantId: 'a', storage }), null, '消耗后不再展示')
  assert.ok(takeDreamTrace(notes, { now, assistantId: 'b', storage }), '另一位助手独立标记')
  assert.equal(peekDreamTraceNote(notes, { now: now + 3 * DAY, assistantId: 'c', storage }), null, '两天过期')
  assert.equal(takeDreamTrace(notes, { now, assistantId: 'c', storage, eligible: false }), null, '不 eligible 不消耗')
  assert.ok(peekDreamTraceNote(notes, { now, assistantId: 'c', storage }))
})

test('220 做梦素材过滤助手梦话，保留用户与普通对话', () => {
  const pool = dreamMaterialPool([{ id: 's1', messages: [
    { id: 'm1', role: 'assistant', content: '我昨夜梦见江边有座桥，梦里你还在桥头。', at: new Date(now - H).toISOString() },
    { id: 'm2', role: 'user', content: '我昨晚也做梦了，梦见下雪。', at: new Date(now - H).toISOString() },
    { id: 'm3', role: 'assistant', content: '今天的桂花糯米藕做得不错。', at: new Date(now - H).toISOString() },
  ] }], [], now)
  assert.deepEqual(pool.map(r => r.id).sort(), ['m2', 'm3'])
})
