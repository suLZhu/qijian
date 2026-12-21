// 工单第2部分：记忆召回/纠正/来源回归（假数据，不用真实聊天/API）。
// 同一助手两窗口：昨天一个数字、今天又提到；近似数字、无关同词、
// 全角数字、另一助手数据、已删/已更正/L3/ops 旧值都不得串入。
import assert from 'node:assert/strict'
import test from 'node:test'
import { createHistoryIndex, historyPreflight } from '../src/historyIndex.mjs'
import { runHistoryPreRetrieval } from '../src/vectorRecall.mjs'
import { selectMemoryRecall } from '../src/memoryRecall.mjs'
import { selectMemoryCandidates } from '../src/memoryDatabase.mjs'
import { buildMidTermContext, writeMidTermState } from '../src/midTermMemory.mjs'
import { deriveEventThreads, mergeMidTermEvents, eventProgressContext } from '../src/memoryEvents.mjs'
import { latentRecallWanted } from '../src/latentMcp.mjs'
import { createChatToolMountPlan } from '../src/chatToolMountPlan.mjs'
import { assembleRequestMessages } from '../src/contextAssembly.mjs'
import { circleMemoryContext } from '../src/circleMemory.mjs'

const now = new Date('2026-12-19T12:00:00+08:00').getTime()
const Y = '2026-12-18T10:00:00+08:00'
const T = '2026-12-19T10:00:00+08:00'
const convs = [
  { id: 'a1', title: '窗1', messages: [{ id: 'm1', role: 'user', at: Y, content: '昨天那个数字是 48291 记好' }] },
  { id: 'a2', title: '窗2', messages: [{ id: 'm2', role: 'user', at: T, content: '今天又提 48291 还有近似 48292 和 １４８２９１' }] },
  { id: 'a3', title: '窗3', messages: [{ id: 'm3', role: 'user', at: T, content: '无关同词 数字 数字 数字' }] },
]
const rec = (id, at, content, extra = {}) => ({
  id, person: 'p1', title: content, content, keywords: '', category: '事实',
  lifecycle: 'active', occurredAt: at, createdAt: at, updatedAt: at,
  sourceConversationId: 'a1', sourceMessageIds: [id], ...extra,
})
const records = [
  rec('old', Y, '数字 48291'),
  rec('new', T, '数字 48291 今天'),
  rec('near', T, '数字 48292 与 148291'),
  rec('other', Y, '数字 48291', { person: 'p2' }),
  rec('deleted', Y, '数字 48291 已删', { deletedAt: T }),
  rec('superseded', Y, '数字 48291 旧值', { factState: 'superseded', supersededBy: 'old' }),
  rec('intimate', Y, '数字 48291 私密', { privacyLevel: 'L3_intimate' }),
  rec('ops', Y, '数字 48291 运维', { scope: 'ops' }),
]

test('只搜数字找到正确来源；近似/子串数字不命中；全角归一', () => {
  const idx = createHistoryIndex(); idx.sync(convs)
  assert.deepEqual(idx.search('48291').map(h => h.id).sort(), ['m1', 'm2'])
  assert.deepEqual(idx.search('４８２９１').map(h => h.id).sort(), ['m1', 'm2'])
  const hits = selectMemoryRecall(records, '48291', { now, assistantId: 'p1' }).hits.map(h => h.record.id)
  assert.ok(hits.includes('old') && hits.includes('new'))
  for (const bad of ['near', 'other', 'deleted', 'superseded', 'intimate', 'ops']) assert.ok(!hits.includes(bad), bad)
  const full = selectMemoryRecall(records, '４８２９１', { now, assistantId: 'p1' }).hits.map(h => h.record.id)
  assert.ok(full.includes('old'))
  // 候选预筛同口径：近似数字不进 lexical 桶挤占名额
  const cand = selectMemoryCandidates(records, { query: '48291', forRecall: true }).map(r => r.id)
  // 候选集含 recent 桶兜底，近似数字可能在集内，但不得排进 lexical 前列挤占精确命中
  assert.ok(cand.indexOf('old') >= 0 && cand.indexOf('old') < cand.indexOf('near'))
})

test('问昨天说的只找昨天那条，不用今天替代（记忆+历史+语义三路）', async () => {
  const mem = selectMemoryRecall(records, '昨天说的 48291 是多少', { now, assistantId: 'p1' }).hits.map(h => h.record.id)
  assert.deepEqual(mem, ['old'])
  const idx = createHistoryIndex(); idx.sync(convs)
  assert.deepEqual(historyPreflight(idx, '昨天说的 48291 是多少', [], { now }).hits.map(h => h.id), ['m1'])
  const pre = await runHistoryPreRetrieval({
    index: idx, text: '昨天说的 48291 是多少', now, queryVector: [1, 0], model: 'm',
    messageRows: [
      { kind: 'message', refId: 'm2', sessionId: 'a2', role: 'user', at: T, title: '窗2', snippet: '今天 48291', model: 'm', vector: [1, 0] },
      { kind: 'message', refId: 'gone', sessionId: 'a9', role: 'user', at: Y, title: '已删', snippet: '已删除旧值 48291', model: 'm', vector: [1, 0] },
    ],
  })
  assert.deepEqual(pre.hits.map(h => h.id), ['m1'])
  assert.ok(!pre.context.includes('已删除旧值'))
})

test('查不到 vs 检索未完成可区分，不拿无关结果硬凑', async () => {
  const idx = createHistoryIndex(); idx.sync(convs)
  const none = await runHistoryPreRetrieval({ index: idx, text: '火星基地密码是多少', now })
  assert.equal(none.hits.length, 0)
  assert.equal(none.diagnostic.outcome, 'no-hit')
  const incomplete = await runHistoryPreRetrieval({ index: idx, text: '火星基地密码是多少', now, semanticIncomplete: true })
  assert.equal(incomplete.hits.length, 0)
  assert.equal(incomplete.diagnostic.outcome, 'incomplete')
})

test('重排改变实际入选顺序，不只是日志标志', async () => {
  const idx = createHistoryIndex()
  idx.sync([{ id: 's', title: 'x', messages: [
    { id: 'r1', role: 'user', at: Y, content: '苹果 香蕉 葡萄 西瓜 芒果 荔枝' },
    { id: 'r2', role: 'user', at: Y, content: '苹果 香蕉 葡萄' },
    { id: 'r3', role: 'user', at: Y, content: '苹果 香蕉' },
  ] }])
  const plain = await runHistoryPreRetrieval({ index: idx, text: '苹果 香蕉 葡萄', now, maxSegments: 1 })
  const reranked = await runHistoryPreRetrieval({
    index: idx, text: '苹果 香蕉 葡萄', now, maxSegments: 1,
    rerank: async docs => docs.map((d, i) => ({ index: i, score: d.includes('西瓜') ? 0 : 10 })),
  })
  assert.equal(reranked.diagnostic.rerankUsed, true)
  assert.notEqual(reranked.hits[0].id, plain.hits[0].id)
  assert.ok(!reranked.hits[0].content.includes('西瓜'))
})

test('旧摘要含已更正旧值时整行剔除，新值不靠摘要带回', () => {
  const store = new Map()
  const storage = { getItem: k => store.get(k) || null, setItem: (k, v) => store.set(k, v) }
  writeMidTermState('p1', { version: 1, days: {
    '2026-12-18': { date: '2026-12-18', detail: '他说门牌是旧值48291不要了', highlights: ['门牌是旧值48291不要了', '一起吃了火锅'], events: [], sourceRefs: [] },
    '2026-12-19': { date: '2026-12-19', detail: '今天聊了新门牌', highlights: [], events: [], sourceRefs: [] },
  } }, storage)
  const ctx = buildMidTermContext('p1', { now, timeZone: 'Asia/Shanghai', storage, blockedPhrases: ['门牌是旧值48291不要了'] })
  assert.ok(!ctx.includes('48291'), ctx)
  assert.ok(ctx.includes('火锅') && ctx.includes('新门牌'))
})

test('已完成事件被提起只算回顾，中期摘要不重开；新同类另记', () => {
  const rows = [
    { id: 'e1', person: 'p1', title: '搬家', lifecycle: 'active', event: { id: 'ev1', title: '搬家', status: 'open', node: { at: Y, text: '开始搬家', kind: 'start' } } },
    { id: 'e2', person: 'p1', title: '搬家', lifecycle: 'active', event: { id: 'ev1', title: '搬家', status: 'done', node: { at: T, text: '搬家完成', kind: 'done' } } },
    { id: 'e3', person: 'p1', title: '搬家旧节点', lifecycle: 'active', factState: 'superseded', event: { id: 'ev1', title: '搬家', status: 'open', node: { at: T, text: '旧节点不应计数', kind: 'progress' } } },
  ]
  const threads = deriveEventThreads(rows, { person: 'p1' })
  assert.equal(threads[0].status, 'done')
  assert.ok(threads[0].nodes.some(n => n.text.includes('旧节点') && n.superseded), 'supersede 后节点保留在时间线')
  assert.equal(threads[0].latest.text, '搬家完成', '状态以未退役节点为准')
  const merged = mergeMidTermEvents(threads, [{ date: '2026-12-19', events: [{ text: '搬家这事又聊到了', at: T }] }])
  assert.equal(merged.find(t => t.id === 'ev1').status, 'done')
  const ctx = eventProgressContext(rows, 'p1', '搬家后来怎么样了', {})
  assert.ok(ctx.includes('已完成'))
})

test('随口聊天不挂 Latent 开场，明确需要旧记忆仍能搜', () => {
  assert.equal(latentRecallWanted('今天好累啊，想躺会儿'), false)
  assert.equal(latentRecallWanted('你还记得我昨天说的那个数字吗'), true)
  assert.equal(latentRecallWanted('把这件事记下来'), true)
  const tools = [
    { type: 'function', function: { name: 'qijian_capabilities', description: '清单', parameters: { type: 'object', properties: {} } } },
    { type: 'function', function: { name: 'mcp_latent_search', description: 'search', parameters: { type: 'object', properties: {} } } },
  ]
  const routes = new Map([['mcp_latent_search', { id: 'x', person: 'p1', name: 'latent_search', connectionName: 'Latent 长期记忆' }]])
  const casual = createChatToolMountPlan(tools, { text: '今天好累啊', routes, remembered: [{ id: 'mcp_latent_search', left: 3 }] })
  assert.ok(!casual.schemas().some(t => t.function.name === 'mcp_latent_search'))
  const explicit = createChatToolMountPlan(tools, { text: '你还记得以前那件事吗，查一下长期记忆', routes })
  assert.ok(explicit.schemas().some(t => t.function.name === 'mcp_latent_search'))
})

test('群聊共享允许记忆摘要，两助手隔离，L3/已删不进群', () => {
  const ctx = circleMemoryContext(records, 'p1', '48291', { members: ['p1', 'p2'], now })
  assert.ok(ctx.includes('48291'))
  assert.ok(!ctx.includes('私密') && !ctx.includes('已删') && !ctx.includes('旧值') && !ctx.includes('运维'))
})

test('假数据截获最终模型请求：正确内容入请求，旧值与不可用内容没入', async () => {
  const idx = createHistoryIndex(); idx.sync(convs)
  const pre = await runHistoryPreRetrieval({ index: idx, text: '昨天说的 48291 是多少', now })
  const mem = selectMemoryRecall(records, '昨天说的 48291 是多少', { now, assistantId: 'p1' })
  const messages = assembleRequestMessages({
    system: '系统', history: [], user: { role: 'user', content: '昨天说的 48291 是多少' },
    dynamicTail: [pre.context, mem.hits.map(h => h.content).join('\n')],
  })
  const wire = JSON.stringify(messages)
  assert.ok(wire.includes('48291'))
  for (const bad of ['48292', '148291', '已删', '旧值', '私密', '运维', '今天又提']) assert.ok(!wire.includes(bad), bad)
})
