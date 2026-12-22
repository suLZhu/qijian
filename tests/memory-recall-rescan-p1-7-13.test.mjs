// 记忆再扫 P1-7..13 召回路回归（2026-12-21 再扫清单）：
// 群聊记账按发言者、泛问昨天分段取样、48h 账本分段/缺天/去重/记账、
// 证据豁免推广中期/事件/历史/生活线、记账后移、时间词误锁、
// 七天索引预算预留。纯模块层；App 接线点见交付回报。
import test from 'node:test'
import assert from 'node:assert/strict'
import {
  createHistoryIndex, historyPreflight, buildRecentOriginalLedger,
  shouldInjectOriginalLedger, parseRecallTimeRange, parseNaturalTimeRange,
} from '../src/historyIndex.mjs'
import { runHistoryPreRetrieval } from '../src/vectorRecall.mjs'
import { selectMemoryRecall } from '../src/memoryRecall.mjs'
import { buildMidTermSelection, writeMidTermState, normalizeMidTermState } from '../src/midTermMemory.mjs'
import { eventProgressSelection } from '../src/memoryEvents.mjs'
import { lifeMemorySelection } from '../src/lifeMemory.mjs'
import {
  readInjectionCooldown, groupTurnCooldownMap, recordGroupTurnInjection,
  createDeferredInjectionAccounting, cooldownMapExcluding, scopedCooldownMap,
} from '../src/injectionCooldown.mjs'

const now = new Date(2026, 11, 21, 12).getTime() // 本地 12-21 中午，时区无关
const iso = ms => new Date(ms).toISOString()
const y0 = new Date(2026, 11, 20, 8).getTime() // 昨天 08:00 本地
const dayKey = (y, m, d) => y + '-' + String(m).padStart(2, '0') + '-' + String(d).padStart(2, '0')
const memStorage = () => {
  const data = new Map()
  return { getItem: k => data.get(k) ?? null, setItem: (k, v) => data.set(k, v), removeItem: k => data.delete(k) }
}
const mem = (id, extra = {}) => ({
  id, person: 'a', assistantId: 'a', title: id, content: id, summary: id,
  lifecycle: 'active', scope: 'private', keywords: '',
  createdAt: iso(now - 86400000), updatedAt: iso(now - 86400000), ...extra,
})
function yesterdayIndex() {
  const messages = []
  for (let i = 0; i < 61; i++) messages.push({
    id: 'm' + i, role: i % 2 ? 'assistant' : 'user', at: iso(y0 + i * 10 * 60000),
    content: i === 4 ? '蓝牙耳机落在出租车上了，车牌尾号48291，司机说找到了会联系我'
      : '闲聊第' + i + '句，今天天气不错随便说说',
  })
  const idx = createHistoryIndex()
  idx.sync([{ id: 'c1', title: 't', messages }])
  return idx
}

test('P1-7 群聊记账只写发言者：第二位不被第一位冷却挡，私聊不误烧', () => {
  const storage = memStorage()
  recordGroupTurnInjection(storage, 'a', ['memory:x', 'msg:m4'], { now })
  const raw = readInjectionCooldown(storage)
  assert.equal(groupTurnCooldownMap(raw, 'a')['memory:x'], now)
  assert.equal(groupTurnCooldownMap(raw, 'b')['memory:x'], undefined, '第二位发言者没见过注入')
  assert.equal(scopedCooldownMap(raw, 'b')['msg:m4'], undefined, '另一位私聊不误烧')
  // 第二位用自己的冷却图召回同一条记忆照常命中
  const rec = mem('x', { title: '耳机', content: '耳机落在出租车', summary: '耳机落在出租车', keywords: '耳机' })
  const forB = selectMemoryRecall([rec], '耳机出租车那事', { now: now + 600000, cooldownMap: groupTurnCooldownMap(raw, 'b') })
  assert.ok(forB.hits.length >= 1, '第二位像有记忆')
  const forA = selectMemoryRecall([rec], '耳机出租车那事', { now: now + 600000, cooldownMap: groupTurnCooldownMap(raw, 'a') })
  assert.equal(forA.hits.length, 0, '发言者自己紧邻一轮提及仍去重')
})

test('P1-8 泛问昨天分段取样覆盖全天，说说/回顾也触发，向量路不砍回3条', async () => {
  const idx = yesterdayIndex()
  for (const q of ['昨天我们聊了什么', '说说昨天', '回顾一下昨天', '昨天丢的那个听歌的东西有消息吗']) {
    const pre = historyPreflight(idx, q, [], { now })
    assert.ok(pre.context.includes('48291'), q + ' 应含上午耳机段，实际 ' + pre.hits.map(h => h.id))
    assert.ok(pre.hits.length >= 5, q + ' 分段样本不止尾段')
    const vr = await runHistoryPreRetrieval({ index: idx, text: q, now })
    assert.ok(vr.context.includes('48291'), q + ' 向量路同样覆盖')
    assert.ok(vr.hits.length >= 5, q + ' 向量路段数上限放宽')
  }
  // 强话题命中不补样本
  const strong = historyPreflight(idx, '昨天耳机出租车', [], { now })
  assert.ok(strong.context.includes('48291'))
  assert.equal(strong.diagnostic.timeFallback, false)
})

test('P1-9 账本分段取样长消息不只装中间段，ids 可记账', () => {
  const messages = []
  for (let i = 0; i < 50; i++) messages.push({
    id: 'L' + i, role: 'user', at: iso(y0 + i * 15 * 60000),
    content: (i === 2 ? '护照放在抽屉第二层蓝色文件袋里 ' : '长消息填充') + '字'.repeat(180) + i,
  })
  const idx = createHistoryIndex(); idx.sync([{ id: 'c2', title: 't', messages }])
  const led = buildRecentOriginalLedger(idx, { now, budget: 2400 })
  assert.ok(led.context.includes('护照'), '上午护照段进账本，实际 ' + led.hits.map(h => h.id))
  assert.deepEqual(led.ids, led.hits.map(h => 'msg:' + h.id))
  // 可见历史/详情已注入的原文不重复吃预算
  const dedup = buildRecentOriginalLedger(idx, {
    now, budget: 2400, visibleIds: new Set(['L2']), detailIds: new Set(led.hits.slice(1, 3).map(h => h.id)),
  })
  assert.ok(!dedup.hits.some(h => h.id === 'L2'), 'visibleIds 排除')
  assert.ok(!dedup.context.includes('护照'), '已注入原文不重复')
  // 冷却轮换：刚注入过的段非明确问时换段取样，不原样重复
  const cooled = Object.fromEntries(led.ids.map(id => [id, now - 600000]))
  const rotated = buildRecentOriginalLedger(idx, { now, budget: 2400, cooldownMap: cooled, query: '随便聊聊' })
  assert.ok(rotated.hits.every(h => !led.hits.some(x => x.id === h.id)), '连轮不原样重复')
  const asked = buildRecentOriginalLedger(idx, { now, budget: 2400, cooldownMap: cooled, query: '昨天聊了什么' })
  assert.ok(asked.hits.length >= 1, '明确问豁免冷却')
})

test('P1-9 缺天补回：游标追平也补缺天原文，同义问触发、闲聊不触发', () => {
  const messages = []
  for (let i = 0; i < 20; i++) messages.push({
    id: 'd' + i, role: 'user', at: iso(new Date(2026, 11, 18, 9).getTime() + i * 30 * 60000),
    content: i === 3 ? '前天把备用钥匙放在门垫下面了' : '前天闲聊第' + i + '句随便说说',
  })
  const idx = createHistoryIndex(); idx.sync([{ id: 'c3', title: 't', messages }])
  const missing = [dayKey(2026, 12, 18)]
  const led = buildRecentOriginalLedger(idx, { now, budget: 2400, organizeCursor: now, missingDates: missing })
  assert.ok(led.context.includes('备用钥匙'), '缺天原文补回，实际 ' + led.hits.map(h => h.id))
  assert.deepEqual(led.missingDays, missing)
  // 触发判定
  const state = { missingDates: missing, cursor: now, bootstrapped: true, backlog: false }
  assert.equal(shouldInjectOriginalLedger({ query: '耳机找到了吗', state, now }), true, '同义问触发')
  assert.equal(shouldInjectOriginalLedger({ query: '昨天聊了什么', state, now }), true)
  assert.equal(shouldInjectOriginalLedger({ query: '今天好累想躺会儿', state, now }), false, '纯闲聊不塞原文')
  assert.equal(shouldInjectOriginalLedger({
    query: '耳机找到了吗', now,
    state: { missingDates: [], cursor: now, bootstrapped: true, backlog: false },
  }), false, '整理追平且无缺天不注入')
})

test('P1-10 证据豁免推广：中期/事件/历史/生活线话题问句10分钟放行，提及挡紧邻轮', async () => {
  const storage = memStorage()
  const state = normalizeMidTermState(null)
  state.days = {
    [dayKey(2026, 12, 20)]: { date: dayKey(2026, 12, 20), detail: '昨天蓝牙耳机落在出租车上', highlights: ['耳机丢了'], events: [], sourceRefs: [], manual: { detail: false, highlights: false }, updatedAt: now },
    [dayKey(2026, 12, 21)]: { date: dayKey(2026, 12, 21), detail: '今天上班', highlights: [], events: [], sourceRefs: [], manual: { detail: false, highlights: false }, updatedAt: now },
  }
  writeMidTermState('a', state, storage)
  const cd = { ['midterm:a:' + dayKey(2026, 12, 20)]: now - 600000, 'event:ev': now - 600000, 'msg:m4': now - 600000, 'life:life1': now - 600000 }
  // 中期
  assert.ok(buildMidTermSelection('a', { now, storage, cooldownMap: cd, query: '耳机找到了吗' }).context.includes('耳机落'),
    '中期话题问句豁免')
  assert.ok(!buildMidTermSelection('a', { now, storage, cooldownMap: cd, query: '耳机那事好烦' }).context.includes('耳机落'),
    '中期提及挡紧邻轮')
  assert.ok(buildMidTermSelection('a', { now: now + 40 * 60000, storage, cooldownMap: cd, query: '耳机那事好烦' }).context.includes('耳机落'),
    '证据提及只挡30分钟')
  assert.ok(!buildMidTermSelection('a', { now: now + 40 * 60000, storage, cooldownMap: cd, query: '今天好累' }).context.includes('耳机落'),
    'ambient 无话题吃满2小时')
  // 事件
  const evRows = [mem('e1', { title: '耳机事件', event: { id: 'ev', title: '耳机事件', status: 'open', node: { at: iso(now - 86400000), text: '耳机进展司机回复了', kind: 'progress' } } })]
  assert.ok(eventProgressSelection(evRows, 'a', '耳机找到了吗', { now, cooldownMap: cd }).context.includes('司机回复'))
  assert.equal(eventProgressSelection(evRows, 'a', '耳机事件还没解决好烦', { now, cooldownMap: cd }).context, '')
  // 历史原文（向量路 + 预检路）
  const idx = yesterdayIndex()
  const vr = await runHistoryPreRetrieval({ index: idx, text: '耳机找到了吗', now, cooldownMap: cd })
  assert.ok(vr.hits.some(h => h.id === 'm4'), '历史话题问句豁免')
  const vrMention = await runHistoryPreRetrieval({ index: idx, text: '耳机出租车那事好烦', now, cooldownMap: cd })
  assert.ok(!vrMention.hits.some(h => h.id === 'm4'), '历史提及挡紧邻轮')
  const pre = historyPreflight(idx, '耳机找到了吗', [], { now, cooldownMap: cd })
  assert.ok(pre.hits.some(h => h.id === 'm4'), '预检路同口径')
  // 生活线
  const lifeRows = [mem('life1', {
    title: '周末露营', ledgerWorkState: 'open',
    life: { v: 1, kind: 'outing', startedAt: iso(now - 86400000), when: '这周末', hooks: ['露营'], points: [{ kind: '开始', text: '这周末去露营', at: iso(now - 86400000), sessionId: 's1', messageId: 'x1' }] },
  })]
  assert.ok(lifeMemorySelection(lifeRows, 'a', '露营准备得怎么样了', { now, cooldownMap: cd }).context.includes('露营'),
    '生活线话题问句豁免')
  assert.equal(lifeMemorySelection(lifeRows, 'a', '露营装备还没收拾', { now, cooldownMap: cd }).context, '')
})

test('P1-11 记账后移：失败/被预算截掉不记账，成功真注入才记，重新生成不自挡', () => {
  const storage = memStorage()
  // 请求失败不落账
  const failed = createDeferredInjectionAccounting({ storage, person: 'a' })
  failed.collect(['memory:x'], { surface: 'memory', content: '耳机落在出租车上' })
  assert.equal(failed.commit({ success: false }).recorded, 0)
  assert.deepEqual(readInjectionCooldown(storage), {})
  // 预算截掉（sentText 里没有）不记，留下的记
  const acct = createDeferredInjectionAccounting({ storage, person: 'a' })
  acct.collect(['midterm:a:2026-12-20'], { surface: 'midterm', content: '昨天蓝牙耳机落在出租车上还没找回' })
  acct.collect(['memory:y'], { surface: 'memory', content: '护照放在书房抽屉里' })
  const done = acct.commit({ success: true, sentText: '系统提示 护照放在书房抽屉里 用户问题', at: now })
  assert.deepEqual(done.recordedIds, ['memory:y'])
  assert.deepEqual(done.skipped, ['midterm:a:2026-12-20'])
  assert.equal(scopedCooldownMap(readInjectionCooldown(storage), 'a')['memory:y'], now)
  assert.equal(acct.commit({ success: true, at: now }).recorded, 0, 'commit 幂等')
  // discard 后不落账
  const dropped = createDeferredInjectionAccounting({ storage, person: 'a' })
  dropped.collect(['memory:z'])
  dropped.discard()
  assert.equal(dropped.commit({ success: true, at: now }).recorded, 0)
  assert.equal(scopedCooldownMap(readInjectionCooldown(storage), 'a')['memory:z'], undefined)
  // 重新生成：原轮 ids 从冷却图剔除，不越重试越没记忆
  const map = { 'memory:y': now, 'msg:m4': now }
  assert.deepEqual(cooldownMapExcluding(map, ['memory:y']), { 'msg:m4': now })
  assert.deepEqual(map, { 'memory:y': now, 'msg:m4': now }, '不改原图')
})

test('P1-12 时间词误锁：今天/最近/这周当下语境不硬锁，问那段时间说过什么才锁', () => {
  assert.equal(parseRecallTimeRange('我今天很难过，耳机找到了吗', now), null)
  assert.equal(parseRecallTimeRange('最近耳机找到了吗', now), null)
  assert.equal(parseRecallTimeRange('这周的安排是什么', now), null)
  assert.equal(parseRecallTimeRange('早上好，耳机找到了吗', now), null)
  assert.ok(parseRecallTimeRange('昨天耳机找到了吗', now), '昨天仍硬锁')
  assert.ok(parseRecallTimeRange('今天我们聊了什么', now), '问今天聊过什么锁今天')
  assert.ok(parseRecallTimeRange('早上我说的地址在哪', now), '早上说的锁今早')
  assert.ok(parseRecallTimeRange('最近聊了什么', now), '泛问最近锁')
  assert.ok(parseNaturalTimeRange('今天', now), '工具参数解析不变')
  // 集成：今天难过问耳机，昨天事实照常召回（记忆+历史）
  const rec = mem('r1', { title: '耳机', content: '耳机落在出租车', summary: '耳机落在出租车', keywords: '耳机', occurredAt: iso(now - 86400000) })
  assert.ok(selectMemoryRecall([rec], '我今天很难过，耳机找到了吗', { now }).hits.length >= 1)
  const pre = historyPreflight(yesterdayIndex(), '我今天很难过，耳机找到了吗', [], { now })
  assert.ok(pre.context.includes('48291'))
  // 情绪词不单独顶进旧难过记忆
  const sad = mem('sad', { title: '旧事', content: '那天因为考试很难过', summary: '那天因为考试很难过', occurredAt: iso(now - 86400000) })
  assert.equal(selectMemoryRecall([sad], '我今天好难过委屈想哭', { now }).hits.length, 0)
})

test('P1-13 七天索引预算预留：索引真注入才记账，相关度排序，泛词不命中', () => {
  const storage = memStorage()
  const state = normalizeMidTermState(null)
  const days = {}
  for (let off = -6; off <= 0; off++) {
    const d = new Date(2026, 11, 21 + off)
    const k = dayKey(d.getFullYear(), d.getMonth() + 1, d.getDate())
    days[k] = {
      date: k, detail: '详细'.repeat(400), highlights: ['重点'.repeat(80)],
      events: off === -5 ? [{ text: '耳机在五天前落在出租车', sourceRefs: [] }]
        : off === -4 ? [{ text: '耳机出租车司机回复说找到了', sourceRefs: [] }] : [],
      sourceRefs: [], manual: { detail: false, highlights: false }, updatedAt: now,
    }
  }
  state.days = days
  writeMidTermState('b', state, storage)
  const sel = buildMidTermSelection('b', { now, storage, query: '耳机出租车', budgetTokens: 300 })
  assert.ok(sel.context.includes('七天事件索引'), '索引行真注入：' + sel.context)
  assert.ok(sel.context.includes('司机回复'), '相关度高/更新的索引条目优先')
  for (const id of sel.ids) {
    const date = id.split(':').at(-1)
    assert.ok(sel.context.includes(date), 'ids 只记真注入日期 ' + id)
  }
  // 泛词查询不命中索引
  const onlyOld = normalizeMidTermState(null)
  const oldKey = dayKey(2026, 12, 16)
  onlyOld.days = { [oldKey]: { date: oldKey, detail: '', highlights: [], events: [{ text: '耳机落在出租车', sourceRefs: [] }], sourceRefs: [], manual: { detail: false, highlights: false }, updatedAt: now } }
  writeMidTermState('c', onlyOld, storage)
  assert.equal(buildMidTermSelection('c', { now, storage, query: '今天怎么样' }).context, '', '泛 bigram 不算话题命中')
  assert.ok(buildMidTermSelection('c', { now, storage, query: '耳机找到了吗' }).context.includes('耳机落'))
})
