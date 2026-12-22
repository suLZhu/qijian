import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import { applyHighValueCandidates, factKindRecallable, recordFactKind, sensitiveRecallAllowed } from '../src/memoryFactKind.mjs'
import { eligibleForRecall } from '../src/memoryActivity.mjs'
import { selectMemoryRecall } from '../src/memoryRecall.mjs'
import { parseOrganizeReply } from '../src/memoryOrganizeRound.mjs'

const person = 'yan'
const now = Date.parse('2026-12-19T12:00:00+08:00')
let seq = 0
const idFactory = () => 'id-' + (++seq)
const evidence = { sessionId: 's1', messageId: 'm1', quote: '我工资涨到一万二了', at: '2026-12-19T11:00:00+08:00' }

test('高价值候选落表带证据，工资涨了旧事实 supersede 不再召回为现状', () => {
  const first = applyHighValueCandidates([], [
    { id: 'c1', kind: 'fact', factKey: 'salary', content: '工资每月一万', keywords: '工资', sensitive: true, evidence },
  ], { person, now, idFactory })
  assert.equal(first.created.length, 1)
  assert.equal(first.created[0].source.coreQuote, evidence.quote)
  assert.equal(first.created[0].sensitive, true)
  assert.equal(first.created[0].privacyLevel, 'L2_personal')

  const second = applyHighValueCandidates(first.rows, [
    { id: 'c2', kind: '真实事实', factKey: 'salary', content: '工资每月一万二', keywords: '工资', sensitive: true, evidence },
  ], { person, now: now + 1000, idFactory })
  assert.equal(second.created.length, 1)
  assert.equal(second.superseded.length, 1)
  const old = second.rows.find(row => row.id === first.created[0].id)
  assert.equal(old.factState, 'superseded')
  assert.equal(recordFactKind(old), 'changed')
  assert.equal(old.nextFactId, second.created[0].id)
  assert.equal(second.created[0].previousFactId, old.id)
  assert.equal(eligibleForRecall(old, now), false)
  const { hits } = selectMemoryRecall(second.rows, '我工资现在多少', { now, assistantId: person })
  assert.ok(hits.some(hit => hit.record.id === second.created[0].id))
  assert.ok(!hits.some(hit => hit.record.id === old.id))
})

test('玩笑/假设落表可见但不进事实召回，也不 supersede 真实事实', () => {
  const base = applyHighValueCandidates([], [
    { id: 'c1', kind: 'fact', factKey: 'salary', content: '工资每月一万', keywords: '工资', evidence },
    { id: 'c2', kind: 'joke', factKey: 'salary', content: '工资一个月一百万哈哈', keywords: '工资', evidence },
    { id: 'c3', kind: '假设', content: '假如工资翻倍就辞职', keywords: '工资 辞职', evidence },
  ], { person, now, idFactory })
  assert.equal(base.created.length, 3)
  assert.equal(base.superseded.length, 0)
  const joke = base.created[1], hypothesis = base.created[2]
  assert.equal(eligibleForRecall(joke, now), false)
  assert.equal(eligibleForRecall(hypothesis, now), false)
  const { hits } = selectMemoryRecall(base.rows, '工资一个月多少', { now, assistantId: person })
  assert.deepEqual(hits.map(hit => hit.record.id), [base.created[0].id])
})

test('临时情绪过期失效；无证据/重复候选不落表', () => {
  const result = applyHighValueCandidates([], [
    { id: 'c1', kind: 'mood', content: '今天有点烦躁', evidence },
    { id: 'c2', kind: 'fact', content: '没有证据的事实' },
    { id: 'c1', kind: 'fact', content: '重复候选 id', evidence },
  ], { person, now, idFactory })
  assert.equal(result.created.length, 1)
  assert.deepEqual(result.skipped.map(item => item.reason), ['no-evidence', 'duplicate'])
  const mood = result.created[0]
  assert.equal(factKindRecallable(mood, now + 3600000), true)
  assert.equal(factKindRecallable(mood, now + 73 * 3600000), false)
  assert.equal(eligibleForRecall(mood, now + 73 * 3600000), false)
})

test('敏感单独权限：只允许话题明确命中的事实通道', () => {
  const sensitive = { sensitive: true }
  assert.equal(sensitiveRecallAllowed(sensitive, { channel: 'facts', keywordHit: true }), true)
  assert.equal(sensitiveRecallAllowed(sensitive, { channel: 'facts', keywordHit: false }), false)
  assert.equal(sensitiveRecallAllowed(sensitive, { channel: 'pinned', keywordHit: true }), false)
  assert.equal(sensitiveRecallAllowed({}, { channel: 'pinned' }), true)
})

test('候选可挂事件节点落表', () => {
  const result = applyHighValueCandidates([], [
    { id: 'c1', kind: 'fact', content: '搬家打包完成一半', evidence,
      event: { title: '搬家', nodeText: '打包完成一半' } },
  ], { person, now, idFactory })
  assert.equal(result.created[0].event.title, '搬家')
  assert.equal(result.created[0].event.node.text, '打包完成一半')
  assert.equal(result.created[0].event.status, 'open')
})

test('候选投影字段保留 factKind 等（大库预筛不剥）', async () => {
  const source = await readFile(new URL('../src/memoryDatabase.mjs', import.meta.url), 'utf8')
  for (const field of ['factKind', 'factKey', 'sensitive', 'expiresAt', 'event']) {
    assert.ok(source.includes("'" + field + "'"), field)
  }
})

test('221 整合：敏感记忆 pick 门控——近期/稳定不带，关键词明确命中才进 facts', () => {
  const rows = [
    { id: 'sal', person, title: '工资', content: '工资每月一万二', keywords: '工资', lifecycle: 'active',
      sensitive: true, tier: 'pinned', activityTier: 'pinned',
      occurredAt: new Date(now - 3600000).toISOString(), createdAt: new Date(now - 3600000).toISOString() },
    { id: 'tea', person, title: '茶', content: '喜欢桂花乌龙茶', keywords: '桂花乌龙', lifecycle: 'active',
      occurredAt: new Date(now - 3600000).toISOString(), createdAt: new Date(now - 3600000).toISOString() },
  ]
  // 话题没明确命中工资：敏感不进 stable/recent（哪怕置顶+近期）
  const offTopic = selectMemoryRecall(rows, '桂花乌龙茶好喝吗', { now, assistantId: person })
  assert.ok(!offTopic.hits.some(hit => hit.record.id === 'sal'), '敏感不主动带出')
  assert.ok(offTopic.filtered.some(item => item.id === 'sal' && /敏感/.test(item.reason)), '过滤原因可查')
  // 明确问工资（关键词命中）：进 facts 通道
  const onTopic = selectMemoryRecall(rows, '我工资现在多少', { now, assistantId: person })
  const hit = onTopic.hits.find(item => item.record.id === 'sal')
  assert.ok(hit, '明确命中可召回')
  assert.equal(hit.channel, 'facts')
})

test('sensitive/L2 证据线可召回、ambient 受控：不靠 keywords 字段命中', () => {
  const at = new Date(now - 3600000).toISOString()
  const rows = [
    // 速记形态：敏感条目 keywords 为空，正文词面是唯一话题证据
    { id: 'phone', person, title: '我新换的手机号尾号是6620', content: '我新换的手机号尾号是6620',
      keywords: '', lifecycle: 'active', sensitive: true, privacyLevel: 'L2_personal',
      tier: 'pinned', activityTier: 'pinned', occurredAt: at, createdAt: at, updatedAt: at },
    // 只带 L2 等级、没带 sensitive 标记的存量形态同等受控
    { id: 'wage', person, title: '工资', content: '他的工资每月一万', keywords: '',
      lifecycle: 'active', privacyLevel: 'L2_personal',
      tier: 'pinned', activityTier: 'pinned', occurredAt: at, createdAt: at, updatedAt: at },
  ]
  // 明确话题问句（单词面命中）进 facts，不被关键词门挡死
  const phone = selectMemoryRecall(rows, '尾号呢', { now, assistantId: person })
  assert.equal(phone.hits.find(h => h.record.id === 'phone')?.channel, 'facts')
  assert.ok(phone.hits.some(h => h.content.includes('6620')))
  const wage = selectMemoryRecall(rows, '我工资现在多少来着', { now, assistantId: person })
  assert.ok(wage.hits.some(h => h.record.id === 'wage' && h.content.includes('一万')))
  // ambient：置顶+近期也不随口带出；泛问昨天不借 explicit 带出
  for (const q of ['今天天气不错', '中午吃点什么好', '昨天我们聊了什么']) {
    const off = selectMemoryRecall(rows, q, { now, assistantId: person })
    assert.ok(!off.hits.some(h => h.record.id === 'phone' || h.record.id === 'wage'),
      q + ' 不带出敏感记忆')
  }
  assert.equal(sensitiveRecallAllowed({ privacyLevel: 'L2_personal' },
    { channel: 'facts', topicHit: true }), true)
  assert.equal(sensitiveRecallAllowed({ privacyLevel: 'L2_personal' },
    { channel: 'recent', topicHit: true }), false)
})

test('软敏感漏标自动标记不丢弃：整理事实与落表兜底，keywords 不带值', () => {
  // 模型没标 sensitive 的工资事实：保留并自动标记，不整条丢弃
  const parsed = parseOrganizeReply(JSON.stringify({
    midTerm: { days: [{ date: '2026-12-19', detail: '他纠正了工资数额。', highlights: [], events: [], sourceIds: ['m1'] }] },
    traits: [],
    facts: [
      { title: '工资', content: '他的工资每月一万', keywords: '工资 糖尿病', factKey: 'monthly_salary', evidenceIds: ['m1'] },
      { title: '搬家', content: '他搬到望京路12号了，邮箱a@b.com', keywords: '搬家 望京路12号', evidenceIds: ['m1'] },
    ],
  }))
  assert.equal(parsed.facts.length, 2)
  assert.equal(parsed.facts[0].sensitive, true)
  assert.equal(parsed.facts[0].content, '他的工资每月一万')
  assert.equal(parsed.facts[0].keywords, '工资', 'keywords 不复述病名等敏感值')
  assert.equal(parsed.facts[1].sensitive, true, '住址/邮箱脱敏后仍按原文自动标记')
  assert.doesNotMatch(JSON.stringify(parsed.facts[1]), /望京路12号|a@b\.com/, '脱敏值不泄漏')
  // 落表层兜底：候选漏标也标 L2，keywords 同样过滤
  const applied = applyHighValueCandidates([], [
    { id: 'c9', kind: 'fact', content: '工资每月一万', keywords: '工资 手机号', evidence },
  ], { person, now, idFactory })
  assert.equal(applied.created[0].sensitive, true)
  assert.equal(applied.created[0].privacyLevel, 'L2_personal')
  assert.equal(applied.created[0].keywords, '工资')
})
