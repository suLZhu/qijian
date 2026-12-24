import 'fake-indexeddb/auto'
import test from 'node:test'
import assert from 'node:assert/strict'
const storageMap = new Map()
globalThis.localStorage = { getItem: k => storageMap.get(k) ?? null, setItem: (k, v) => storageMap.set(k, String(v)), removeItem: k => storageMap.delete(k) }
import { createHistoryIndex, historyPreflight } from '../src/historyIndex.mjs'
import { selectMemoryRecall } from '../src/memoryRecall.mjs'
import { asksForOlderChat } from '../src/contextCompression.mjs'
import { chooseChatLookupQuery, findOldChatHook } from '../src/oldChatHooks.mjs'
import { buildMidTermContext, readMidTermState, writeMidTermState } from '../src/midTermMemory.mjs'
import { chunkOrganizeEvidence, organizeRoundPrecheck, parseOrganizeReply, runOrganizeRound } from '../src/memoryOrganizeRound.mjs'
import { parseProfileReply, runProfileTraits } from '../src/profileTraits.mjs'
import { validateBackgroundOutput } from '../src/backgroundOutput.mjs'
import { localTrigger, pendingStats } from '../src/memoryLocalOrganize.mjs'
import { resolveAuxiliarySlot } from '../src/auxiliaryModel.mjs'
import { localHandle } from '../src/localBackend.mjs'

const TZ = 'Asia/Shanghai'
const NOW = Date.parse('2026-12-21T09:00:00+08:00')
const fakeStorage = () => { const m = new Map(); return { getItem: k => m.get(k) ?? null, setItem: (k, v) => m.set(k, String(v)) } }
const msg = (id, role, content, at) => ({ id, role, content, at: new Date(at).toISOString() })
const Y = Date.parse('2026-12-20T21:00:00+08:00')

test('昨天专项：五种问法预检/lookup/冷却统一词表', async () => {
  const convs = [{ id: 's1', title: '旧窗', messages: [
    msg('y1', 'user', '我把蓝牙耳机落在出租车上了，车牌尾号48291，明天打电话问司机', Y),
    msg('y2', 'assistant', '记下了，明天记得打电话问出租车司机耳机的事', Y + 60000),
    msg('t1', 'user', '早上好，今天天气不错', NOW - 3600000),
  ] }]
  const idx = createHistoryIndex(); idx.sync(convs)
  for (const q of ['昨天我说的蓝牙耳机落在出租车上，后来怎么办了', '你还记得昨天耳机的事吗', '耳机找到了吗']) {
    const pre = historyPreflight(idx, q, [], { now: NOW })
    assert.ok(pre.context.includes('蓝牙耳机'), q + ' 应注入原文，实际 ' + pre.diagnostic.outcome)
  }
  for (const q of ['昨天我们聊了什么？', '昨天我丢的那个听歌的东西，有消息吗', '前天聊了什么', '上周我们聊了什么']) {
    const pre = historyPreflight(idx, q, [], { now: NOW })
    // 听歌的东西经同义词表直达耳机原文（injected）优于分段取样兜底
    if (q.startsWith('昨天')) assert.ok(['time-fallback','injected'].includes(pre.diagnostic.outcome), q + ' ' + pre.diagnostic.outcome)
    if (q.includes('听歌')) assert.ok(pre.context.includes('蓝牙耳机'), q)
  }
  for (const q of ['昨天耳机的事后来怎么办了', '前天说的那件事呢', '上周聊的那个呢', '那天说的呢']) {
    assert.equal(asksForOlderChat(q), true, q)
    assert.ok(chooseChatLookupQuery(q, []), q + ' 应触发 lookup')
  }
  // 跨窗钩子：昨天原话（<24h）显式问能钩回，单强词耳机够格
  const hook = await findOldChatHook(convs, '昨天耳机的事后来怎么办了', [], { sessionId: 'other', now: NOW, timeZone: TZ })
  assert.match(hook, /蓝牙耳机/)
  // 冷却：1 小时前注入过，明确问昨天照常浮现；随口聊仍冷却
  const rec = { id: 'm1', title: '耳机落出租车', content: '他昨天把蓝牙耳机落在出租车上，车牌尾号48291',
    keywords: '耳机 出租车', lifecycle: 'active', createdAt: new Date(Y).toISOString(),
    updatedAt: new Date(Y).toISOString(), lastRecalledAt: new Date(NOW - 3600000).toISOString(),
    source: { occurredAt: new Date(Y).toISOString() } }
  assert.equal(selectMemoryRecall([rec], '昨天耳机的事后来怎么办了', { now: NOW, budget: 4000 }).hits.length, 1)
  assert.equal(selectMemoryRecall([rec], '前天耳机呢', { now: NOW, budget: 4000 }).hits.length, 0, '时间范围外不拿昨天条目替代')
})

test('中期昨天保底 + 旧值按句剔除 + 敏感句不注入', () => {
  const store = fakeStorage()
  const day = (date, detail, highlights) => ({ date, detail, highlights, events: [], sourceRefs: [], manual: { detail: false, highlights: false }, updatedAt: 1 })
  writeMidTermState('p', { version: 1, cursor: 1, bootstrapped: true, lastRunAt: NOW, nextAttemptAt: 0, lastCheckAt: 0, days: {
    '2026-12-20': day('2026-12-20', '昨天他把蓝牙耳机落在出租车上，约定今天打电话问司机。他工资每月一万。晚上还聊了周末骑车。他的住址是幸福路12号。', ['耳机落出租车']),
    '2026-12-21': day('2026-12-21', '今天'.repeat(400), ['今天重点']),
  } }, store)
  const tight = buildMidTermContext('p', { now: NOW, timeZone: TZ, storage: store, budgetTokens: 500 })
  assert.ok(tight.includes('蓝牙耳机'), '紧预算昨天 detail 保底')
  const blocked = buildMidTermContext('p', { now: NOW, timeZone: TZ, storage: store, budgetTokens: 900, blockedPhrases: ['他工资每月一万'] })
  assert.ok(blocked.includes('蓝牙耳机') && blocked.includes('周末骑车'), '旧值只删那一句')
  assert.ok(!blocked.includes('一万') && !blocked.includes('幸福路'), '旧值与敏感句不注入')
})

test('后台输出校验：空/拒绝/截断/思考泄漏/工具残片分类', () => {
  assert.equal(validateBackgroundOutput('').status, 'empty')
  assert.equal(validateBackgroundOutput('   ').status, 'empty')
  assert.equal(validateBackgroundOutput('抱歉，我无法提供这方面的内容。').status, 'refusal')
  assert.equal(validateBackgroundOutput('{"midTerm":{"days":[{"date":"2026-12-20","detail":"耳机落').status, 'truncated')
  assert.equal(validateBackgroundOutput({ content: '{"a":1}', finishReason: 'length' }).status, 'truncated')
  assert.equal(validateBackgroundOutput('<think>想了很久还没想完{"a":1}').status, 'thinking-leak')
  assert.equal(validateBackgroundOutput('<tool_call>{"name":"x"').status, 'tool-residue')
  const cleaned = validateBackgroundOutput('<think>内部思考</think><tool_call>{"name":"x"}</tool_call>{"traits":[]}')
  assert.equal(cleaned.ok, true); assert.deepEqual(cleaned.cleaned.sort(), ['thinking', 'tool'])
  assert.equal(parseOrganizeReply('<think>未闭合{"midTerm":{"days":[]}}'), null, '思考泄漏不落坏数据')
  assert.equal(parseProfileReply('{"traits":[{"subject":"user"'), null, '画像截断拒绝')
  assert.equal(parseProfileReply('抱歉，我不能提供。'), null)
  // 敏感产出后过滤：住址/工资额句剔除，事件句保留；画像敏感条整条丢
  const parsed = parseOrganizeReply(JSON.stringify({ midTerm: { days: [{ date: '2026-12-20',
    detail: '他把耳机落在出租车上。他住址是幸福路12号3单元。他工资每月一万二。约定明天打电话问司机。',
    highlights: ['耳机落出租车', '他的手机号是13812345678'], events: [{ text: '耳机落出租车', sourceIds: ['u1'] }], sourceIds: ['u1'] }] },
    traits: [{ subject: 'user', kind: 'routine', statement: '他的住址是幸福路12号', evidenceIds: ['u1'] },
             { subject: 'user', kind: 'routine', statement: '他周末喜欢骑车', evidenceIds: ['u1'] }], facts: [] }))
  assert.ok(parsed.days[0].detail.includes('耳机') && !parsed.days[0].detail.includes('幸福路') && !parsed.days[0].detail.includes('一万二'))
  assert.deepEqual(parsed.days[0].highlights, ['耳机落出租车'])
  assert.equal(parsed.traits.length, 1)
})

const dayReply = (dates) => JSON.stringify({ midTerm: { days: dates.map(date => ({
  date, detail: date + ' 发生了重要的事，约定了后续安排。', highlights: [date + ' 重点'],
  events: [{ text: date + ' 事件', sourceIds: [] }], sourceIds: [] })) }, traits: [], facts: [] })

test('部分/漏天/空产出不推进游标，第三次有界接受并明示', async () => {
  const store = fakeStorage()
  const conversations = [{ id: 's1', messages: [
    msg('u1', 'user', '昨天把耳机落在出租车上了', Y),
    msg('u2', 'user', '今天上午把整理做完', NOW - 3600000),
    msg('u3', 'user', '下午去骑车', NOW - 1800000),
    msg('u4', 'user', '晚上吃火锅', NOW - 900000),
  ] }]
  // 只产出今天，漏昨天
  const partial = () => runOrganizeRound({ person: 'cov', manual: true, conversations, memories: [],
    now: () => NOW, storage: store, timeZone: TZ, generate: async () => dayReply(['2026-12-21']) })
  const first = await partial()
  assert.equal(first.status, 'partial'); assert.deepEqual(first.missingDates, ['2026-12-20'])
  assert.equal(readMidTermState('cov', store).cursor, 0, '漏天不推进游标')
  assert.equal(readMidTermState('cov', store).lastStatus, 'partial')
  const second = await partial()
  assert.equal(second.status, 'partial', '第二次也不冒充成功')
  assert.equal(readMidTermState('cov', store).cursor, 0)
  const third = await partial()
  assert.equal(third.status, 'partial-accepted')
  assert.ok(readMidTermState('cov', store).cursor > 0, '有界接受才推进')
  assert.equal(readMidTermState('cov', store).lastStatus, 'partial-accepted')
  assert.match(readMidTermState('cov', store).lastError, /缺 2026-12-20/)
  // 空产出同样三段式
  const store2 = fakeStorage()
  const empty = () => runOrganizeRound({ person: 'cov2', manual: true, conversations, memories: [],
    now: () => NOW, storage: store2, timeZone: TZ,
    generate: async () => JSON.stringify({ midTerm: { days: [] }, traits: [], facts: [] }) })
  assert.equal((await empty()).status, 'empty')
  assert.equal((await empty()).status, 'empty')
  assert.equal((await empty()).status, 'empty-accepted')
  assert.equal(readMidTermState('cov2', store2).lastStatus, 'empty-accepted')
})

test('积压分批续跑不被 3 小时挡 + 截断分批重试', async () => {
  const store = fakeStorage()
  const messages = []
  for (let i = 0; i < 260; i++) messages.push(msg('u' + i, i % 2 ? 'assistant' : 'user', '第' + i + '条聊天内容说点正事', Y - 9 * 3600000 + i * 60000))
  let calls = 0
  const result = await runOrganizeRound({ person: 'backlog', conversations: [{ id: 's1', messages }],
    memories: [], now: () => NOW, storage: store, timeZone: TZ,
    generate: async () => { calls++; return dayReply(['2026-12-20']) } })
  assert.equal(result.status, 'success')
  assert.equal(result.backlog, true, '260 条一轮处理 210，剩余积压')
  assert.ok(calls >= 3, '分批多次调用，实际 ' + calls)
  assert.equal(organizeRoundPrecheck('backlog', { now: NOW + 60000, storage: store, timeZone: TZ }), false, '积压限速：15 分钟内不连轴续跑')
  assert.equal(organizeRoundPrecheck('backlog', { now: NOW + 16 * 60000, storage: store, timeZone: TZ }), true, '限速后积压续跑，不被 3 小时挡')
  assert.equal(chunkOrganizeEvidence(messages.map((m, i) => ({ ...m, content: m.content, at: Y + i, date: '2026-12-20' }))).length, 4)
  // 截断：大批先截断，压缩重试仍截断后对半分批成功
  const store2 = fakeStorage()
  const many = []
  for (let i = 0; i < 40; i++) many.push(msg('v' + i, i % 2 ? 'assistant' : 'user', '昨天聊的第' + i + '件事', Y + i * 60000))
  let seen = 0
  const splitResult = await runOrganizeRound({ person: 'trunc', manual: true, conversations: [{ id: 's1', messages: many }],
    memories: [], now: () => NOW, storage: store2, timeZone: TZ,
    generate: async (messagesArg) => {
      seen++
      const evidenceLines = messagesArg[1].content.split('\n').filter(line => line.startsWith('{')).length
      if (evidenceLines > 25) return { content: '{"midTerm":{"days":[{"date":"2026-12-20","detail":"被截', finishReason: 'length' }
      return dayReply(['2026-12-20'])
    } })
  assert.equal(splitResult.status, 'success', JSON.stringify(splitResult))
  assert.equal(splitResult.split, true)
  assert.ok(seen > 3)
})

test('自动整理开关管住模型轮 + 跨天到期 + 槽位失效回退', async () => {
  const store = fakeStorage()
  writeMidTermState('sw', { version: 1, cursor: Y, bootstrapped: true, lastRunAt: NOW - 12 * 3600000,
    nextAttemptAt: 0, lastCheckAt: 0, days: {} }, store)
  assert.equal(organizeRoundPrecheck('sw', { now: NOW, storage: store, enabled: false, timeZone: TZ }), false, '关开关不自动跑')
  assert.equal(organizeRoundPrecheck('sw', { now: NOW, storage: store, enabled: false, manual: true }), true, '手动仍可')
  assert.equal(organizeRoundPrecheck('sw', { now: NOW, storage: store, enabled: true, timeZone: TZ }), true, '跨天未整理到期（上次成功在昨天）')
  const disabled = await runOrganizeRound({ person: 'sw', enabled: false, conversations: [], memories: [],
    now: () => NOW, storage: store, timeZone: TZ, generate: async () => { throw Error('不该调用') } })
  assert.equal(disabled.status, 'disabled')
  assert.deepEqual(resolveAuxiliarySlot({ vendorId: 'gone', model: 'deepseek' }, [{ id: 'a', enabled: true }]),
    { slot: undefined, vendor: undefined, fallback: true })
  assert.equal(resolveAuxiliarySlot({ vendorId: 'a', model: 'm' }, [{ id: 'a', enabled: false }]).fallback, true)
  assert.equal(resolveAuxiliarySlot({ vendorId: 'a', model: 'm' }, [{ id: 'a', enabled: true }]).fallback, false)
  assert.equal(resolveAuxiliarySlot(undefined, []).fallback, false)
})

test('请记住及时：显式标记绕过阈值', () => {
  const cfg = { enabled: true, minMessages: 12, minChars: 1200, minDays: 3 }
  const recent = Date.now()
  const stats = pendingStats([msg('u1', 'user', '请记住：我不吃香菜', recent - 60000)], null)
  assert.equal(stats.explicitRemember, 1)
  assert.equal(localTrigger(cfg, stats), 'explicit')
  assert.equal(localTrigger({ ...cfg, enabled: false }, stats), 'disabled')
  assert.equal(localTrigger(cfg, pendingStats([msg('u1', 'user', '随便聊聊', recent)], null)), 'below_threshold')
})

test('错误摘要可更正：模型显式空值清空旧错，整天重写覆盖', async () => {
  const store = fakeStorage()
  writeMidTermState('fix', { version: 1, cursor: Y, bootstrapped: true, lastRunAt: NOW - 7200000,
    nextAttemptAt: 0, lastCheckAt: 0, days: {
      '2026-12-20': { date: '2026-12-20', detail: '错误摘要：他昨天去了医院', highlights: ['错误重点'],
        events: [{ text: '错误事件', sourceRefs: [] }], sourceRefs: [], manual: { detail: false, highlights: false }, updatedAt: 1 },
    } }, store)
  const conversations = [{ id: 's1', messages: [
    msg('u1', 'user', '更正一下，我昨天没去医院，是去修耳机了', NOW - 3600000),
    msg('u2', 'user', '耳机修好了', NOW - 3500000),
    msg('u3', 'user', '下午骑车', NOW - 3400000),
    msg('u4', 'user', '晚上火锅', NOW - 3300000),
  ] }]
  const result = await runOrganizeRound({ person: 'fix', manual: true, conversations, memories: [],
    now: () => NOW, storage: store, timeZone: TZ,
    generate: async () => JSON.stringify({ midTerm: { days: [
      { date: '2026-12-20', detail: '他昨天去修耳机了，没去医院。', highlights: ['修耳机'], events: [], sourceIds: ['u1'] },
      { date: '2026-12-21', detail: '他更正了昨天的事，耳机修好了，下午骑车晚上火锅。', highlights: ['耳机修好'], events: [], sourceIds: ['u1'] },
    ] }, traits: [], facts: [] }) })
  assert.equal(result.status, 'success')
  const state = readMidTermState('fix', store)
  assert.match(state.days['2026-12-20'].detail, /修耳机/)
  assert.ok(!JSON.stringify(state.days).includes('错误'))
})

test('画像空产出有界接受不冒充成功', async () => {
  const store = fakeStorage()
  const conversations = [{ id: 's1', messages: [
    msg('u1', 'user', '我周末喜欢去江边骑车', Y), msg('u2', 'user', '骑完买桂花糕', Y + 60000),
  ] }]
  const run = () => runProfileTraits({ person: 'prof', manual: true, conversations, memories: [],
    now: () => NOW, storage: store, generate: async () => '{"traits":[]}' })
  assert.equal((await run()).status, 'empty')
  assert.equal((await run()).status, 'empty')
  assert.equal((await run()).status, 'empty-accepted')
})

test('手动新增撞候选/拒绝/回收站可恢复生效', async () => {
  const person = 'manual-recover-' + Date.now()
  const call = async (path, data) => {
    const response = await localHandle(path, data ? { method: 'POST', body: JSON.stringify(data) } : undefined)
    return { status: response.status, ...await response.json() }
  }
  const candidate = await call('/api/memory/records', { person, title: '不吃香菜', content: '他不吃香菜', lifecycle: 'candidate', createdBy: 'model' })
  assert.equal(candidate.record.lifecycle, 'candidate')
  const recovered = await call('/api/memory/records', { person, title: '不吃香菜', content: '他不吃香菜' })
  assert.equal(recovered.recovered, true)
  assert.equal(recovered.previousLifecycle, 'candidate')
  assert.equal(recovered.record.lifecycle, 'active', '亲手补记恢复生效')
  const again = await call('/api/memory/records', { person, title: '不吃香菜', content: '他不吃香菜' })
  assert.equal(again.duplicate, true); assert.ok(!again.recovered, '已生效只报重复')
  // 回收站同文也可恢复
  await localHandle('/api/memory/records/' + recovered.record.id, { method: 'DELETE', body: JSON.stringify({ person, action: 'trash' }) })
  const fromTrash = await call('/api/memory/records', { person, title: '不吃香菜', content: '他不吃香菜' })
  assert.equal(fromTrash.recovered, true)
  assert.equal(fromTrash.previousLifecycle, 'trash')
  assert.equal(fromTrash.record.lifecycle, 'active')
  assert.ok(!fromTrash.record.deletedAt)
})
