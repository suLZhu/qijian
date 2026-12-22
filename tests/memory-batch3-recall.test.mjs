import test from 'node:test'
import assert from 'node:assert/strict'
import { selectMemoryCandidateSet } from '../src/memoryDatabase.mjs'
import { selectMemoryRecall } from '../src/memoryRecall.mjs'
import { eventProgressContext, eventProgressSelection } from '../src/memoryEvents.mjs'
import { lifeMemorySelection } from '../src/lifeMemory.mjs'
import { buildMidTermSelection, writeMidTermState, normalizeMidTermState } from '../src/midTermMemory.mjs'
import { circleMemorySelection } from '../src/circleMemory.mjs'
import { canVectorizeMemoryQuery } from '../src/localVectorIndex.mjs'
import { rerankDocuments, syncVectorIndex, runHistoryPreRetrieval, messageVectorItems, memoryVectorItems } from '../src/vectorRecall.mjs'
import { readInjectionCooldown, recordInjectionCooldown, injectionCooling, scopedCooldownIds, scopedCooldownMap, groupCooldownMap } from '../src/injectionCooldown.mjs'
import { guardRequestBudget } from '../src/contextBudget.mjs'
import { assembleRequestMessages } from '../src/contextAssembly.mjs'

const now = Date.parse('2026-12-21T09:00:00+08:00')
const iso = ms => new Date(ms).toISOString()
const mem = (id, extra = {}) => ({
  id, person: 'a', assistantId: 'a', title: id, content: id, summary: id,
  lifecycle: 'active', scope: 'private', keywords: '',
  createdAt: iso(now - 86400000), updatedAt: iso(now - 86400000), ...extra,
})

test('候选向量桶：同义零词面重叠旧记忆进池，complete 按截断诚实报', () => {
  const rows = []
  for (let i = 0; i < 200; i++) rows.push(mem('f' + i, {
    title: '日常' + i, content: '吃饭天气散步' + i,
    createdAt: iso(now - i * 3600000), updatedAt: iso(now - i * 3600000),
  }))
  rows.push(mem('earphone', {
    title: '蓝牙耳机', content: '蓝牙耳机落在出租车上了', keywords: '蓝牙耳机',
    createdAt: iso(now - 90 * 86400000), updatedAt: iso(now - 90 * 86400000),
  }))
  const byScores = selectMemoryCandidateSet(rows, {
    query: '昨天我丢的那个听歌的东西', forRecall: true,
    vectorScores: new Map([['earphone', 0.82]]),
  })
  assert.ok(byScores.records.some(r => r.id === 'earphone'), '向量桶应把同义旧记忆带进候选池')
  assert.equal(byScores.truncated, true)
  assert.ok(byScores.dropped > 0)
  const byVector = selectMemoryCandidateSet(
    rows.map(r => ({ ...r, embedding: r.id === 'earphone' ? [1, 0] : [0, 1], embedModel: 'm' })),
    { query: '听歌的东西', forRecall: true, queryVector: [1, 0], vectorModel: 'm' })
  assert.ok(byVector.records.some(r => r.id === 'earphone'))
  const small = selectMemoryCandidateSet([mem('only')], { query: 'only', forRecall: true })
  assert.equal(small.truncated, false)
  assert.equal(small.dropped, 0)
})

test('向量同步：候选子集不删池，全量权威集才清 stale，空 desired 不清池', async () => {
  const store = {
    rows: new Map([
      ['a|memory|old', { key: 'a|memory|old', person: 'a', kind: 'memory', refId: 'old', model: 'm', hash: 'x' }],
      ['a|memory|gone', { key: 'a|memory|gone', person: 'a', kind: 'memory', refId: 'gone', model: 'm', hash: 'y' }],
    ]),
    async getAll() { return [...this.rows.values()] },
    async deleteKeys(keys) { keys.forEach(k => this.rows.delete(k)) },
    async putMany() {},
  }
  const item = id => ({ key: 'a|memory|' + id, person: 'a', kind: 'memory', refId: id, text: 'hello ' + id, model: 'm', at: '' })
  const subset = await syncVectorIndex({ person: 'a', kinds: ['memory'], desired: [item('new')], store, indexer: null })
  assert.equal(subset.stale, 0)
  assert.ok(store.rows.has('a|memory|old'), '候选外向量不被删')
  const empty = await syncVectorIndex({ person: 'a', kinds: ['memory'], desired: [], store, indexer: null, authoritative: true })
  assert.equal(empty.stale, 0, '空 desired 多半没加载完，不清池')
  const full = await syncVectorIndex({ person: 'a', kinds: ['memory'], desired: [item('old'), item('new')], store, indexer: null, authoritative: true })
  assert.equal(full.stale, 1)
  assert.equal(store.rows.has('a|memory|gone'), false)
  assert.ok(store.rows.has('a|memory|old'))
})

test('reranker 外发门+敏感词表：工资/病情/住址/手机/邮箱查询与候选都不外发，消息侧同表', async () => {
  for (const text of ['我工资多少', '病情怎么样', '住址在哪', '手机号是13800138000', '邮箱 a@b.com', '13800138000', '联系 a@b.com'])
    assert.equal(canVectorizeMemoryQuery(text), false, text)
  assert.equal(canVectorizeMemoryQuery('昨天耳机落出租车了'), true)
  let fetched = 0
  const fetchImpl = async () => { fetched++; return { ok: true, json: async () => ({ results: [{ index: 0, relevance_score: 1 }] }) } }
  const target = { rerankUrl: 'https://x/rerank', rerankModel: 'r', apiKey: 'k' }
  assert.equal(await rerankDocuments(target, '我的工资是多少', ['工资五千'], fetchImpl), null)
  assert.equal(await rerankDocuments(target, '耳机在哪', ['他的住址在某小区'], fetchImpl), null, '候选原文敏感也不发')
  assert.equal(fetched, 0)
  assert.ok(await rerankDocuments(target, '耳机在哪', ['耳机落出租车了'], fetchImpl))
  assert.equal(fetched, 1)
  // 消息/记忆向量索引同表过滤
  const msgs = messageVectorItems({ person: 'a', model: 'm', conversations: [{ id: 'c1', title: '', messages: [
    { id: 'm1', role: 'user', content: '我工资发了五千块钱', at: iso(now) },
    { id: 'm2', role: 'user', content: '昨天耳机落出租车上了', at: iso(now) },
  ] }] })
  assert.deepEqual(msgs.map(i => i.refId), ['m2'])
  const mems = memoryVectorItems({ person: 'a', model: 'm', records: [
    mem('salary', { title: '工资', content: '工资五千' }),
    mem('earphone', { title: '耳机', content: '耳机落出租车了' }),
  ] })
  assert.deepEqual(mems.map(i => i.refId), ['earphone'])
})

test('事件资格过滤：joke/candidate/rejected/sensitive/superseded/过期mood不注入，正常事件注入', () => {
  const base = extra => [mem('e1', {
    title: '耳机事件', event: { id: 'ev', title: '耳机事件', status: 'open', node: { at: iso(now), text: '耳机最新进展秘密', kind: 'progress' } }, ...extra,
  })]
  for (const extra of [{ factKind: 'joke' }, { factKind: 'hypothesis' }, { lifecycle: 'candidate' },
    { lifecycle: 'rejected' }, { sensitive: true }, { supersededBy: 'x', factState: 'superseded' },
    { factKind: 'mood', expiresAt: iso(now - 1000) }]) {
    assert.equal(eventProgressContext(base(extra), 'a', '耳机事件怎么样了', { now }).includes('秘密'), false, JSON.stringify(extra))
  }
  assert.ok(eventProgressContext(base({}), 'a', '耳机事件怎么样了', { now }).includes('秘密'))
  assert.ok(eventProgressContext(base({ factKind: 'mood', expiresAt: iso(now + 3600000) }), 'a', '耳机事件怎么样了', { now }).includes('秘密'))
})

test('统一注入冷却：事件/生活线/中期/历史预检/记忆连轮不重复，明确问豁免', async () => {
  const cooldownMap = {
    'event:ev': now - 600000, 'life:life1': now - 600000,
    'midterm:a:2026-12-20': now - 600000, 'msg:old1': now - 600000, 'memory:mem1': now - 600000,
  }
  const eventRows = [mem('e1', { title: '耳机事件', event: { id: 'ev', title: '耳机事件', status: 'open', node: { at: iso(now - 86400000), text: '耳机进展', kind: 'progress' } } })]
  // 证据提及（非问句）紧邻一轮不重复；话题问句豁免见 rescan P1-10 回归
  assert.equal(eventProgressSelection(eventRows, 'a', '耳机事件还没解决好烦', { now, cooldownMap }).context, '')
  assert.ok(eventProgressSelection(eventRows, 'a', '昨天耳机事件怎么样了', { now, cooldownMap }).context.includes('耳机进展'), '明确问昨天豁免')

  const lifeRows = [mem('life1', {
    title: '周末露营', ledgerWorkState: 'open', updatedAt: iso(now - 86400000),
    life: { v: 1, kind: 'outing', startedAt: iso(now - 86400000), when: '这周末', hooks: ['露营'], points: [{ kind: '开始', text: '这周末去露营', at: iso(now - 86400000), sessionId: 's1', messageId: 'x1' }] },
  })]
  assert.equal(lifeMemorySelection(lifeRows, 'a', '露营装备还没收拾', { now, cooldownMap }).context, '')
  assert.ok(lifeMemorySelection(lifeRows, 'a', '昨天说的露营怎么样了', { now, cooldownMap }).context.includes('露营'))

  const storageData = new Map()
  const storage = { getItem: k => storageData.get(k) ?? null, setItem: (k, v) => storageData.set(k, v), removeItem: k => storageData.delete(k) }
  const state = normalizeMidTermState(null)
  state.days = {
    '2026-12-20': { date: '2026-12-20', detail: '昨天耳机落出租车', highlights: ['昨天重点'], events: [], sourceRefs: [], manual: { detail: false, highlights: false }, updatedAt: now },
    '2026-12-21': { date: '2026-12-21', detail: '今天上班', highlights: [], events: [], sourceRefs: [], manual: { detail: false, highlights: false }, updatedAt: now },
  }
  writeMidTermState('a', state, storage)
  const cooled = buildMidTermSelection('a', { now, timeZone: 'Asia/Shanghai', storage, cooldownMap, query: '今天好累' })
  assert.equal(cooled.context.includes('耳机落出租车'), false, '昨天摘要冷却中不重复塞')
  assert.ok(cooled.context.includes('今天上班'), '今天 detail 常驻')
  const asked = buildMidTermSelection('a', { now, timeZone: 'Asia/Shanghai', storage, cooldownMap, query: '昨天耳机怎么样了' })
  assert.ok(asked.context.includes('耳机落出租车'), '明确问昨天豁免')

  const index = {
    search: () => [{ id: 'old1', sessionId: 's0', title: '旧窗', role: 'user', at: iso(now - 86400000), content: '蓝牙耳机落在出租车上了', score: 6, visibility: 'inject' }],
    get: () => ({ id: 'old1', sessionId: 's0', title: '旧窗', role: 'user', at: iso(now - 86400000), content: '蓝牙耳机落在出租车上了' }),
  }
  const pre = await runHistoryPreRetrieval({ index, text: '耳机出租车', now, cooldownMap })
  assert.equal(pre.hits.length, 0, '历史原文冷却中不连轮注入')
  assert.ok(pre.diagnostic.filtered.some(f => /冷却/.test(f.reason)))
  const preAsked = await runHistoryPreRetrieval({ index, text: '昨天耳机出租车怎么样了', now, cooldownMap })
  assert.equal(preAsked.hits.length, 1, '明确问豁免')

  const recall = selectMemoryRecall([mem('mem1', { title: '耳机', content: '耳机落出租车', summary: '耳机落出租车', keywords: '耳机' })],
    '耳机出租车', { now, cooldownMap })
  assert.equal(recall.hits.length, 0, '群聊记账的记忆私聊冷却中')
  const recallAsked = selectMemoryRecall([mem('mem1', { title: '耳机', content: '耳机落出租车', summary: '耳机落出租车', keywords: '耳机' })],
    '昨天耳机出租车怎么样了', { now, cooldownMap })
  assert.ok(recallAsked.hits.length >= 1)
  // 自主回合不被冷却挡
  const agent = selectMemoryRecall([mem('mem1', { title: '耳机', content: '耳机落出租车', summary: '耳机落出租车', keywords: '耳机', lastRecalledAt: iso(now - 600000) })],
    '耳机出租车', { now, cooldownMap, ignoreCooldown: true })
  assert.ok(agent.hits.length >= 1)
})

test('冷却记账失败可见：存储抛错返回 ok:false 不吞', () => {
  const bad = { getItem: () => null, setItem: () => { throw new Error('quota') } }
  const failed = recordInjectionCooldown(bad, ['memory:x'], { now })
  assert.equal(failed.ok, false)
  assert.match(failed.error, /quota/)
  const data = new Map()
  const good = { getItem: k => data.get(k) ?? null, setItem: (k, v) => data.set(k, v) }
  assert.equal(recordInjectionCooldown(good, ['memory:x', 'msg:y'], { now }).ok, true)
  const map = readInjectionCooldown(good)
  assert.equal(injectionCooling(map, 'memory:x', { now: now + 600000, query: '随便聊聊' }), true)
  assert.equal(injectionCooling(map, 'memory:x', { now: now + 600000, query: '昨天说的那个' }), false)
})

test('群聊 facts 可达：stable/unfinished/recent 占满时 facts 不被 slice 切掉', () => {
  const rows = []
  for (let i = 0; i < 2; i++) rows.push(mem('pin' + i, { title: '京都规则' + i, summary: '京都相处规则' + i, content: '京都规则', tier: 'pinned', category: '相处潜规则' }))
  rows.push(mem('unf', { title: '京都待办', summary: '京都待跟进事项', content: '京都待办', ledgerWorkState: 'open' }))
  for (let i = 0; i < 4; i++) rows.push(mem('r' + i, {
    title: '京都日常' + i, summary: '京都散步吃饭' + i, content: '京都散步',
    createdAt: iso(now - i * 3600000), occurredAt: iso(now - i * 3600000), updatedAt: iso(now - i * 3600000),
  }))
  rows.push(mem('fact1', {
    title: '京都约定', summary: '京都约定在岚山见面带伞', content: '京都约定岚山', keywords: '京都约定岚山',
    createdAt: iso(now - 30 * 86400000), occurredAt: iso(now - 30 * 86400000), updatedAt: iso(now - 30 * 86400000),
  }))
  const selection = circleMemorySelection(rows, 'a', '京都约定岚山', { members: ['a'], now })
  assert.ok(selection.hits.some(h => h.id === 'fact1' && h.channel === 'facts'), JSON.stringify(selection.hits))
  assert.ok(selection.context.includes('岚山'))
})

test('情绪共鸣不能单独顶进无关旧事，有词面相关时只加权排序', () => {
  const sad = mem('sad-old', {
    title: '旧事', content: '那天因为考试很难过', summary: '那天因为考试很难过',
    emotion: { primaryEmotion: '委屈', emotionIntensity: 5 },
    createdAt: iso(now - 86400000), occurredAt: iso(now - 86400000),
  })
  const alone = selectMemoryRecall([sad], '我今天好难过委屈想哭', { now, queryEmotion: { primaryEmotion: '委屈' } })
  assert.equal(alone.hits.length, 0, '只有情绪共鸣、无话题相关不注入')
  const anchored = selectMemoryRecall([sad], '考试那天我好难过委屈', { now, queryEmotion: { primaryEmotion: '委屈' } })
  assert.ok(anchored.hits.length >= 1, '有话题相关时照常召回')
})

test('注入预算：昨天/强相关不被弱 recent 与弱背景挤掉', async () => {
  // 预检预算只够一段：昨天强命中先于弱近期装载
  const index = {
    search: () => [
      { id: 'weak', sessionId: 's0', title: '', role: 'user', at: iso(now - 3600000), content: '耳机' + 'x'.repeat(120), score: 2, visibility: 'inject' },
      { id: 'yday', sessionId: 's0', title: '', role: 'user', at: iso(now - 86400000), content: '昨天蓝牙耳机落在出租车上了车牌尾号48291', score: 6, visibility: 'inject' },
    ],
    get: () => null,
  }
  const pre = await runHistoryPreRetrieval({ index, text: '昨天耳机出租车', now, budget: 80, maxSegments: 3 })
  assert.ok(pre.hits.some(h => h.id === 'yday'), JSON.stringify(pre.hits.map(h => h.id)))
  // 总预算守卫：低优先级弱背景先截，高优先级昨天材料保留且不带 priority 字段外发
  const messages = assembleRequestMessages({
    system: 'sys', history: [{ role: 'user', content: 'hi' }],
    dynamicTail: [
      { content: '弱背景'.repeat(200), priority: 5 },
      { content: '昨天耳机落出租车48291', priority: 90 },
    ],
    user: { role: 'user', content: '昨天耳机呢' },
  })
  const guarded = guardRequestBudget(messages, 400)
  const joined = guarded.messages.map(m => m.content).join('\n')
  assert.ok(joined.includes('48291'), '昨天材料不被弱背景挤掉')
  assert.ok(guarded.messages.every(m => !('priority' in m)), 'priority 不进供应商请求')
  // 记忆召回预算：facts 强相关先装，弱 recent 后装
  const rows = []
  for (let i = 0; i < 4; i++) rows.push(mem('weak' + i, {
    title: '耳机日常' + i, summary: '耳机日常琐事'.repeat(30), content: '耳机日常',
    createdAt: iso(now - i * 3600000), occurredAt: iso(now - i * 3600000), updatedAt: iso(now - i * 3600000),
  }))
  rows.push(mem('strong', {
    title: '耳机出租车', summary: '耳机落在出租车上车牌48291', content: '耳机出租车48291', keywords: '耳机出租车',
    createdAt: iso(now - 30 * 86400000), occurredAt: iso(now - 30 * 86400000), updatedAt: iso(now - 30 * 86400000),
  }))
  const selected = selectMemoryRecall(rows, '耳机出租车48291', { now, budget: 500 })
  assert.ok(selected.hits.some(h => h.record.id === 'strong'), JSON.stringify(selected.hits.map(h => h.record.id)))
})

test('冷却按助手分账：甲注入不挡乙，群聊全员冷却才挡', () => {
  const raw = {}
  for (const id of scopedCooldownIds('a', ['msg:shared'])) raw[id] = now
  assert.equal(scopedCooldownMap(raw, 'a')['msg:shared'], now)
  assert.equal(scopedCooldownMap(raw, 'b')['msg:shared'], undefined)
  assert.equal(groupCooldownMap(raw, ['a', 'b'])['msg:shared'], undefined)
  for (const id of scopedCooldownIds('b', ['msg:shared'])) raw[id] = now + 1000
  assert.equal(groupCooldownMap(raw, ['a', 'b'])['msg:shared'], now)
})
