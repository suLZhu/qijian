// e652 再扫调度/查岗/工作流组（C）故障注入：once 手动恢复、defer
// 上限、duty 锁权限/晚安补发、messagesAllowed 旁路、remind 冷却
// 落盘拆分、claim/save 落盘确认、裸写守卫、journal 禁写、P2 接口。
import test from 'node:test'
import assert from 'node:assert/strict'
import 'fake-indexeddb/auto'
import {
  createLifeWorkflow, listLifeWorkflows, setLifeWorkflowPaused, dueLifeWorkflows,
  claimLifeWorkflow, finishLifeWorkflow, deferLifeWorkflow, claimSentinelDuty,
  pickGoodnightDuty, sentinelEvent, sentinelEventFromUserText, readLife,
  setCheckpoint, addRoutine, planDueAlarmRound, settleDueAlarmRound,
  wakeDeferredAlarms, deferCheckpoint, recordTrace, followupCandidate,
  recordFollowup, recordFollowupDecision, LIFE_STORAGE_PREFIX,
} from '../src/autonomyLife.mjs'
import { configurePulse, readPulse, relievePulse, autonomyDeliveryGate, PULSE_STORAGE_PREFIX } from '../src/autonomyPulse.mjs'
import { createAutonomousLockRuntime, AUTONOMOUS_LOCK_COOLDOWN_KEY } from '../src/autonomousAppLock.mjs'
import { saveWorkflow, runWorkflow, readWorkflows, lastWorkflowWriteError, WORKFLOW_STORAGE_KEY } from '../src/workflows.mjs'
import { runCandyTool } from '../src/candyCabinet.mjs'
import { RESTORE_JOURNAL_KEY } from '../src/restoreWriteGate.mjs'
import { idbSet, idbDelete, __resetIdbStateForTests } from '../src/idbStateStore.mjs'

const MIN = 60000, HOUR = 3600000
const T0 = new Date('2026-12-23T22:00:00').getTime()
const YAN = 'assistant-yanweixi', SHUO = 'assistant-yanshuo'
function mem(entries = {}) {
  const m = new Map(Object.entries(entries))
  return {
    map: m,
    get length() { return m.size },
    key: i => [...m.keys()][i] ?? null,
    getItem: k => m.get(String(k)) ?? null,
    setItem: (k, v) => { m.set(String(k), String(v)) },
    removeItem: k => { m.delete(String(k)) },
  }
}

// ── P1-11 once 手动恢复 + streak 清零 + defer 上限 ──────────────────
test('P1-11 once 连败暂停后手动恢复真重排、streak 清零、到期可跑', () => {
  const s = mem()
  const w = createLifeWorkflow('a', { name: '一次性', trigger: { type: 'once' },
    nextWakeInMinutes: 5, source: 'migrated', deleteAfterRun: true }, T0, s)
  // 连败 5 次（claim→finish failed，逐次推进到 retryAt）
  let now = T0 + 5 * MIN
  for (let i = 0; i < 5; i++) {
    assert.ok(claimLifeWorkflow('a', w.id, now, s), 'claim ' + i)
    const done = finishLifeWorkflow('a', w.id, { summary: '失败', failed: true }, now, s)
    now = (done.nextWakeAt || now) + MIN
  }
  let row = listLifeWorkflows('a', s)[0]
  assert.equal(row.paused, true); assert.equal(row.nextWakeAt, 0); assert.equal(row.failureStreak, 5)
  // 手动恢复：必须有下一次唤醒且 streak 清零，不再假成功永不跑
  assert.equal(setLifeWorkflowPaused('a', w.id, false, now, s), true)
  row = listLifeWorkflows('a', s)[0]
  assert.equal(row.paused, false); assert.equal(row.failureStreak, 0)
  assert.ok(row.nextWakeAt > now && row.nextWakeAt <= now + 5 * MIN, '恢复后尽快重排')
  assert.equal(dueLifeWorkflows('a', row.nextWakeAt, s).length, 1)
})

test('P1-11 daily 连败暂停恢复后下一次失败不立即再暂停', () => {
  const s = mem()
  const w = createLifeWorkflow('a', { name: '每日', trigger: { type: 'daily', time: '10:00', days: [] },
    nextWakeInMinutes: 5, source: 'migrated' }, T0, s)
  let now = T0 + 5 * MIN
  for (let i = 0; i < 5; i++) {
    claimLifeWorkflow('a', w.id, now, s)
    const done = finishLifeWorkflow('a', w.id, { summary: '失败', failed: true }, now, s)
    now = (done.nextWakeAt || now) + MIN
  }
  assert.equal(listLifeWorkflows('a', s)[0].paused, true)
  setLifeWorkflowPaused('a', w.id, false, now, s)
  const row = listLifeWorkflows('a', s)[0]
  assert.ok(row.nextWakeAt > now, 'daily 恢复也有下一次唤醒')
  claimLifeWorkflow('a', w.id, row.nextWakeAt, s)
  const done = finishLifeWorkflow('a', w.id, { summary: '又失败一次', failed: true }, row.nextWakeAt, s)
  assert.equal(done.paused, false, 'streak 已清零，一次失败不立即再暂停')
  assert.equal(done.failureStreak, 1)
})

test('P1-11 defer 连暂缓到上限暂停刷账有界，手动恢复重排', () => {
  const s = mem()
  const w = createLifeWorkflow('a', { name: '无会话', trigger: { type: 'self' }, nextWakeInMinutes: 1 }, T0, s)
  let now = T0 + MIN, last
  for (let i = 0; i < 8; i++) {
    last = deferLifeWorkflow('a', w.id, '没有可用的对话窗口', now, s)
    if (!last || last.paused) break
    now = last.retryAt
  }
  assert.equal(last.paused, true, 'defer 到上限暂停')
  const row = listLifeWorkflows('a', s)[0]
  assert.equal(row.paused, true); assert.equal(row.nextWakeAt, 0)
  assert.ok(row.runs.at(-1).summary.includes('手动恢复'))
  assert.equal(deferLifeWorkflow('a', w.id, '再 defer', now + HOUR, s), null, '暂停后不再 defer 刷账')
  setLifeWorkflowPaused('a', w.id, false, now + HOUR, s)
  assert.ok(listLifeWorkflows('a', s)[0].nextWakeAt > now + HOUR)
})

// ── P1-12/13 duty 锁权限 + 晚安被闸挡补发 ─────────────────────────
test('P1-12 duty 按锁权限选：言朔先晚安也不抢晏未晞的 duty', () => {
  const s = mem()
  sentinelEvent(SHUO, { type: 'goodnight' }, T0, s)
  sentinelEvent(YAN, { type: 'goodnight' }, T0 + 10 * MIN, s)
  assert.equal(claimSentinelDuty([SHUO, YAN], T0 + 11 * MIN, s), YAN)
  // 只有言朔 watching 时 duty 是言朔（只提醒）
  const s2 = mem()
  sentinelEvent(SHUO, { type: 'goodnight' }, T0, s2)
  assert.equal(claimSentinelDuty([SHUO, YAN], T0 + MIN, s2), SHUO)
})

test('P1-13 晚安 duty 被闸挡时另一位补发，全挡返回空不推进', () => {
  const s = mem()
  sentinelEvent(YAN, { type: 'goodnight' }, T0, s)
  sentinelEvent(SHUO, { type: 'goodnight' }, T0 + MIN, s)
  const gates = { [YAN]: { allowed: false, messagesAllowed: true }, [SHUO]: { allowed: true, messagesAllowed: true } }
  assert.equal(pickGoodnightDuty([YAN, SHUO], id => gates[id]), SHUO, '晏未晞被闸挡，言朔补发')
  gates[SHUO] = { allowed: true, messagesAllowed: false }
  assert.equal(pickGoodnightDuty([YAN, SHUO], id => gates[id]), SHUO, 'messagesAllowed 关仍选 duty 解锁（只解锁不发）')
  gates[SHUO] = { allowed: false, messagesAllowed: false }
  assert.equal(pickGoodnightDuty([YAN, SHUO], id => gates[id]), '', '全被 allowed 挡不选 duty，等闸开补发')
  gates[YAN] = { allowed: true, messagesAllowed: true }
  assert.equal(pickGoodnightDuty([YAN, SHUO], id => gates[id]), YAN)
})

test('P2 sentinel 失败回合认晚安：用户文本入口直接进状态机', () => {
  const s = mem()
  const r = sentinelEventFromUserText(YAN, '晚安，我睡了', T0, s)
  assert.equal(r.life.sentinel.state, 'watching')
  const r2 = sentinelEventFromUserText(YAN, '别查了', T0 + MIN, s)
  assert.equal(r2.action, 'resolved')
  assert.equal(readLife(YAN, s).sentinel.stoppedByUser, true)
})

// ── P1-14/15 查岗运行时 ────────────────────────────────────────────
const lockState = (duty, patch = {}) => ({
  enabled: true, assistantId: duty, owners: [YAN, SHUO],
  packagesByOwner: { [YAN]: ['com.a', 'com.b'], [SHUO]: ['com.a', 'com.b'] },
  packages: ['com.a', 'com.b'], pkg: 'com.a', label: '应用A', session: 's1',
  eligible: true, foregroundSince: T0 - 2 * MIN, lockedUntil: 0, hasPin: true, accessibility: true, ...patch,
})
function lockRuntime({ duty = YAN, gate, decision, state, storage, clock, counters }) {
  return createAutonomousLockRuntime({
    clock: () => clock.now, storage: () => storage,
    readState: async () => state.current,
    lastUserAt: () => T0 - 3 * HOUR,
    sentinelWatching: () => duty,
    autonomyGate: () => gate.current,
    requestDecision: async () => { counters.requests++; return typeof decision === 'function' ? decision() : decision },
    apply: async () => { counters.applied++; return true },
    publish: async (id, d) => { counters.published.push([id, d.action]) },
  })
}

test('P1-14 messagesAllowed 关且只能提醒：决策前退避不打模型', async () => {
  const counters = { requests: 0, applied: 0, published: [] }
  const clock = { now: T0 }
  const rt = lockRuntime({ duty: SHUO, gate: { current: { allowed: true, messagesAllowed: false } },
    decision: '{"action":"remind","message":"别刷了"}', state: { current: lockState(SHUO) },
    storage: mem(), clock, counters })
  await rt.tick(); clock.now += MIN; await rt.tick(); clock.now += MIN; await rt.tick()
  assert.equal(counters.requests, 0, '开关关着不每 45 秒打模型')
  assert.equal(counters.published.length, 0)
})

test('P1-14 messagesAllowed 关：晏未晞照样上锁但不发消息；remind 被吞记冷却', async () => {
  const counters = { requests: 0, applied: 0, published: [] }
  const clock = { now: T0 }
  const storage = mem()
  const gate = { current: { allowed: true, messagesAllowed: false } }
  const state = { current: lockState(YAN) }
  let decision = '{"action":"lock","minutes":10,"message":"睡了还刷"}'
  const rt = lockRuntime({ duty: YAN, gate, decision: () => decision, state, storage, clock, counters })
  await rt.tick()
  assert.equal(counters.applied, 1, '锁动作与消息分开，照常执法')
  assert.equal(counters.published.length, 0, 'lock 发布消息不绕 messagesAllowed')
  // remind 决策被吞 + 记冷却：同会话 20 分钟内不再打模型
  clock.now += MIN; decision = '{"action":"remind","message":"别刷了"}'
  const rt2 = lockRuntime({ duty: YAN, gate, decision: () => decision, state, storage, clock, counters })
  await rt2.tick()
  assert.equal(counters.published.length, 0)
  const before = counters.requests
  clock.now += MIN
  await lockRuntime({ duty: YAN, gate, decision: () => decision, state, storage, clock, counters }).tick()
  assert.equal(counters.requests, before, 'remind 冷却内不重复打模型')
})

test('P1-14 言朔 lock 降级 remind 不绕 messagesAllowed 与冷却', async () => {
  const counters = { requests: 0, applied: 0, published: [] }
  const clock = { now: T0 }
  const storage = mem()
  // 决策前闸开、投递前闸关（长回合期间他关了开关）
  let gateCalls = 0
  const rt = createAutonomousLockRuntime({
    clock: () => clock.now, storage: () => storage,
    readState: async () => lockState(SHUO), lastUserAt: () => T0 - 3 * HOUR,
    sentinelWatching: () => SHUO,
    autonomyGate: () => ({ allowed: true, messagesAllowed: gateCalls++ === 0 }),
    requestDecision: async () => { counters.requests++; return '{"action":"lock","minutes":10,"message":"先别刷了"}' },
    apply: async () => { counters.applied++; return true },
    publish: async (id, d) => counters.published.push([id, d.action]),
  })
  await rt.tick()
  assert.equal(counters.applied, 0, '言朔不上锁')
  assert.equal(counters.published.length, 0, '降级 remind 不绕 messagesAllowed')
  assert.ok(storage.getItem(AUTONOMOUS_LOCK_COOLDOWN_KEY), '降级 remind 记冷却落盘')
})

test('P1-15 remind 冷却落盘：重启不清零、换应用不全局挡', async () => {
  const counters = { requests: 0, applied: 0, published: [] }
  const clock = { now: T0 }
  const storage = mem()
  const gate = { current: { allowed: true, messagesAllowed: true } }
  const state = { current: lockState(YAN) }
  const decision = '{"action":"remind","message":"别刷了"}'
  await lockRuntime({ duty: YAN, gate, decision, state, storage, clock, counters }).tick()
  assert.equal(counters.published.length, 1)
  // 模拟进程被杀重启：新 runtime、同一 storage，5 分钟后同应用同会话
  clock.now += 5 * MIN
  await lockRuntime({ duty: YAN, gate, decision, state, storage, clock, counters }).tick()
  assert.equal(counters.requests, 1, '重启后冷却仍在，不打模型')
  assert.equal(counters.published.length, 1, '不重复提醒')
  // 换应用：不被全局冷却挡，照常进决策
  state.current = lockState(YAN, { pkg: 'com.b', label: '应用B', session: 's2', foregroundSince: clock.now - 2 * MIN })
  clock.now += MIN
  await lockRuntime({ duty: YAN, gate, decision, state, storage, clock, counters }).tick()
  assert.equal(counters.requests, 2, '其他应用不被全局挡')
  assert.equal(counters.published.length, 2)
  // 冷却过期后同应用可再提醒
  state.current = lockState(YAN, { foregroundSince: T0 + 19 * MIN })
  clock.now = T0 + 21 * MIN
  await lockRuntime({ duty: YAN, gate, decision, state, storage, clock, counters }).tick()
  assert.equal(counters.published.length, 3)
})

// ── P1-16 claim / save / candy 落盘确认 ────────────────────────────
test('P1-16 claim 写失败不执行（自定义 storage 故障注入）', async () => {
  const s = mem()
  saveWorkflow({ id: 'w1', assistantId: 'a', name: '示例', enabled: true,
    trigger: { type: 'manual' }, steps: [{ id: 's1', type: 'fixed', text: 'hi' }] }, s, T0)
  const realSet = s.setItem
  s.setItem = () => { throw Error('quota') }
  let executed = 0
  const result = await runWorkflow({ id: 'w1', manual: true, storage: s, now: T0 + MIN,
    execute: async () => { executed++ } })
  s.setItem = realSet
  assert.equal(executed, 0, '认领未落盘不执行，崩溃不重放')
  assert.equal(result.status, 'failed')
})

test('P1-16 claim skipped-unwarmed（冷启动合并失败）不执行', async () => {
  __resetIdbStateForTests()
  globalThis.localStorage = mem()
  await idbSet('local:' + WORKFLOW_STORAGE_KEY, 'not-json{损坏原文')
  __resetIdbStateForTests() // 冷启动未预热，真值只在 IDB 且损坏
  const rows = [{ id: 'w1', assistantId: 'a', name: '示例', enabled: true,
    trigger: { type: 'manual' }, steps: [{ id: 's1', type: 'fixed', text: 'hi' }], createdAt: T0, updatedAt: T0 }]
  globalThis.localStorage = mem({ [WORKFLOW_STORAGE_KEY]: JSON.stringify(rows) })
  let executed = 0
  const result = await runWorkflow({ id: 'w1', manual: true, now: T0 + MIN,
    execute: async () => { executed++ } })
  assert.equal(executed, 0)
  assert.deepEqual(result, { status: 'skipped', reason: 'claim-not-persisted' })
  __resetIdbStateForTests()
})

test('P1-16 saveWorkflow 写失败不全局锁死：journal 解除后重试成功清账', async () => {
  const {whenWorkflowWriteSettled}=await import('../src/workflows.mjs')
  __resetIdbStateForTests()
  await idbDelete('local:' + WORKFLOW_STORAGE_KEY)
  __resetIdbStateForTests()
  globalThis.localStorage = mem({ [RESTORE_JOURNAL_KEY]: JSON.stringify({ id: 'leftover', at: T0 }) })
  saveWorkflow({ id: 'w-journal', assistantId: 'a', name: '恢复期保存', enabled: true,
    trigger: { type: 'manual' }, steps: [{ id: 's1', type: 'fixed', text: 'hi' }] })
  await whenWorkflowWriteSettled()
  assert.ok(lastWorkflowWriteError(), '落盘失败记账明示')
  globalThis.localStorage.removeItem(RESTORE_JOURNAL_KEY)
  // 此前 assert 在写之前：重试 save 自清不了、永久锁死。现在照常尝试。
  saveWorkflow({ id: 'w-after', assistantId: 'a', name: '恢复后保存', enabled: true,
    trigger: { type: 'manual' }, steps: [{ id: 's1', type: 'fixed', text: 'yo' }] })
  await whenWorkflowWriteSettled()
  assert.equal(lastWorkflowWriteError(), null, '重试成功清账')
  assert.ok(readWorkflows().some(r => r.id === 'w-after'))
  __resetIdbStateForTests()
})

test('P1-16 糖果柜 save 返回 superseded/skipped-unwarmed 不报成功', async () => {
  for (const status of ['superseded', 'skipped-unwarmed']) {
    await assert.rejects(runCandyTool('candy_jar',
      { operation: 'create', name: '罐', theme: 'x' },
      { assistantId: YAN, load: () => null, save: async () => status }), /未保存/)
  }
  const ok = await runCandyTool('candy_jar', { operation: 'create', name: '罐', theme: 'x' },
    { assistantId: YAN, load: () => null, save: async () => 'indexed' })
  assert.ok(ok.jar?.id)
})

// ── P1-2 裸写守卫 + P1-4 journal 禁写 ──────────────────────────────
test('P1-2 autonomyLife/pulse 损坏原文保留失败时拒绝覆盖', () => {
  const lifeKey = LIFE_STORAGE_PREFIX + encodeURIComponent('a')
  const pulseKey = PULSE_STORAGE_PREFIX + encodeURIComponent('a')
  const s = mem({ [lifeKey]: '损坏{life', [pulseKey]: '损坏{pulse' })
  const realSet = s.setItem
  s.setItem = (k, v) => { if (k.endsWith('.corrupt-backup')) throw Error('quota'); realSet(k, v) }
  assert.equal(setCheckpoint('a', { wakeInMinutes: 30, reason: 'x' }, T0, s), null)
  assert.equal(s.getItem(lifeKey), '损坏{life', 'life 原文不被抹')
  const before = readPulse('a', s)
  const after = configurePulse('a', { enabled: true }, s)
  assert.equal(after.enabled, before.enabled, 'pulse 保存失败回旧值不假成功')
  assert.equal(s.getItem(pulseKey), '损坏{pulse', 'pulse 原文不被抹')
  // 保留能成功时照常写（不锁死真配置）
  s.setItem = realSet
  assert.ok(setCheckpoint('a', { wakeInMinutes: 30, reason: 'x' }, T0, s))
  assert.equal(s.getItem(lifeKey + '.corrupt-backup'), '损坏{life')
})

test('P1-4 journal 残留期间 life/pulse/查岗冷却/工作流不落盘拼代', async () => {
  const journal = { [RESTORE_JOURNAL_KEY]: JSON.stringify({ id: 'leftover', at: T0 }) }
  const s = mem(journal)
  recordTrace('a', { kind: 'explore', text: '探索' }, T0, s)
  assert.equal(s.getItem(LIFE_STORAGE_PREFIX + 'a'), null, 'life 不写')
  configurePulse('a', { enabled: true }, s)
  assert.equal(s.getItem(PULSE_STORAGE_PREFIX + 'a'), null, 'pulse 不写')
  assert.throws(() => saveWorkflow({ id: 'w', assistantId: 'a', name: 'x', enabled: true,
    trigger: { type: 'manual' }, steps: [{ id: 's1', type: 'fixed', text: 'hi' }] }, s, T0), /恢复/)
  // 查岗 remind 照常决策发布（消息通道不在本模块禁写范围），但冷却/决策账不落盘
  const counters = { requests: 0, applied: 0, published: [] }
  const clock = { now: T0 }
  await lockRuntime({ duty: YAN, gate: { current: { allowed: true, messagesAllowed: true } },
    decision: '{"action":"remind","message":"别刷了"}', state: { current: lockState(YAN) },
    storage: s, clock, counters }).tick()
  assert.equal(s.getItem(AUTONOMOUS_LOCK_COOLDOWN_KEY), null, '冷却账 journal 期间不落盘')
})

// ── P2 ─────────────────────────────────────────────────────────────
test('P2 退避聊天结束唤醒：relievePulse 立刻到期 deferred 工作流/检查点', () => {
  const s = mem()
  const w = createLifeWorkflow('a', { name: '暂缓的', trigger: { type: 'self' }, nextWakeInMinutes: 1 }, T0, s)
  deferLifeWorkflow('a', w.id, '助手正在聊天', T0 + MIN, s)
  assert.equal(dueLifeWorkflows('a', T0 + 2 * MIN, s).length, 0, '退避中未到期')
  const cp = setCheckpoint('a', { wakeInMinutes: 1, reason: '闹钟' }, T0, s)
  deferCheckpoint('a', cp, T0 + MIN, s)
  configurePulse('a', { enabled: true }, s)
  relievePulse('a', { id: 'msg-1', now: T0 + 2 * MIN, random: () => 0.5 }, s)
  assert.equal(dueLifeWorkflows('a', T0 + 2 * MIN, s).length, 1, '聊天结束立刻到期，不等退避')
  assert.ok(readLife('a', s).checkpoint.wakeAt <= T0 + 2 * MIN)
  // 正常未来排程不被误唤醒
  const w2 = createLifeWorkflow('a', { name: '未来的', trigger: { type: 'self' }, nextWakeInMinutes: 600 }, T0, s)
  wakeDeferredAlarms('a', T0 + 3 * MIN, s)
  assert.ok(listLifeWorkflows('a', s).find(r => r.id === w2.id).nextWakeAt > T0 + 3 * MIN)
})

test('P2 routine/checkpoint 同到期合并一轮 settle', () => {
  const s = mem()
  const at = new Date(T0); at.setHours(22, 0, 0, 0)
  addRoutine('a', { id: 'r1', name: '论坛', instruction: '逛论坛', time: '22:00', days: [] }, s)
  setCheckpoint('a', { wakeAt: T0 - MIN, reason: '检查点' }, T0 - 2 * MIN, s)
  const round = planDueAlarmRound('a', T0 + MIN, s)
  assert.equal(round.combined, true, '同到期合并一轮')
  settleDueAlarmRound('a', round, true, T0 + MIN, s)
  assert.equal(readLife('a', s).checkpoint, null)
  assert.equal(planDueAlarmRound('a', T0 + 2 * MIN, s).due, false, 'settle 后不再双回合')
})

test('P2 追问 decisions 成功投递不清零、seen 淘汰保墓碑、熔断账入口查', () => {
  const s = mem()
  const msgs = [
    { id: 'u1', role: 'user', content: '在吗', at: new Date(T0 - 5 * HOUR).toISOString() },
    { id: 'q1', role: 'assistant', content: '你吃了吗？', at: new Date(T0 - 4 * HOUR).toISOString() },
  ]
  for (let i = 0; i < 3; i++) recordFollowupDecision('a', 'q1', 'declined', T0 + i * MIN, s)
  recordFollowup('a', 'q1', T0 + 10 * MIN, s)
  assert.equal(readLife('a', s).followup.seen.q1.decisions, 3, '成功投递不清零 decisions')
  // 熔断账：backgroundFailure.followup.* 未到期时入口推迟 due
  s.setItem('ai-home.backgroundFailure.followup.a',
    JSON.stringify({ failures: 4, nextRetryAt: T0 + 2 * HOUR, circuitOpen: true }))
  const candidate = followupCandidate('a', msgs, T0 + HOUR, s)
  assert.equal(candidate.due, false)
  assert.equal(candidate.circuitRetryAt, T0 + 2 * HOUR)
  // seen 淘汰保墓碑：130 条含最旧墓碑，新增后墓碑仍在、总数有界
  const seen = { tomb: { count: 0, lastAt: 1, retryAt: 0, decidedAt: 1, failures: 0, decisions: 6 } }
  for (let i = 0; i < 130; i++) seen['m' + i] = { count: 0, lastAt: T0 + i, retryAt: 0, decidedAt: T0 + i, failures: 0, decisions: 1 }
  const life = readLife('b', s)
  life.followup.seen = seen
  s.setItem(LIFE_STORAGE_PREFIX + 'b', JSON.stringify(life))
  recordFollowupDecision('b', 'new-q', 'declined', T0 + HOUR, s)
  const after = readLife('b', s).followup.seen
  assert.ok(Object.keys(after).length <= 120)
  assert.equal(after.tomb?.decisions, 6, '墓碑不被淘汰重新烧判断')
})

test('P2 投递复查闸含 messagesAllowed，manual 不拦', () => {
  const s = mem()
  configurePulse('a', { enabled: true, allowMessages: false }, s)
  const gate = autonomyDeliveryGate('a', { now: T0, storage: s })
  assert.equal(gate.allowed, true)
  assert.equal(gate.ok, false, 'messagesAllowed 关投递不放行')
  assert.equal(gate.deliveryReason, 'messages-not-allowed')
  assert.equal(autonomyDeliveryGate('a', { now: T0, storage: s, manual: true }).ok, true)
  configurePulse('a', { allowMessages: true }, s)
  assert.equal(autonomyDeliveryGate('a', { now: T0, storage: s }).ok, true)
})
