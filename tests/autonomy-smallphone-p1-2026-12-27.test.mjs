// 2026-12-27 两模块查漏 P1 回归：自主 6 条 + 小手机 3 条。
// 假数据真代码；App/UI 接线用源码断言（同仓既有口径）。
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import {
  createLifeWorkflow, updateLifeWorkflow, deleteLifeWorkflow, setLifeWorkflowPaused,
  claimLifeWorkflow, finishLifeWorkflow, deferLifeWorkflowForGate, listLifeWorkflows,
  readLife, sanitizeLifeWorkflowToolArgs, followupDeliveryAllowed, setFollowupPrefs,
  settleCheckpointOutcome, peekCheckpoint, sentinelEvent, LIFE_STORAGE_PREFIX,
  ensureRandomWakeCard, GATE_DEFER_MAX, pulseOutcomeAfterToolCalls,
  pausedDuplicateWorkflowProblem, dueLifeWorkflows, listLifeExecutions, workflowPatchProblem,
} from '../src/autonomyLife.mjs'
import { createPulseRuntime, configurePulse, readPulse, PULSE_STORAGE_PREFIX } from '../src/autonomyPulse.mjs'
import { createAutonomousLockRuntime, AUTONOMOUS_LOCK_COOLDOWN_KEY } from '../src/autonomousAppLock.mjs'
import { emptyCabinet, unjarredCandies, cabinetWidgetView } from '../src/candyCabinet.mjs'
import { normalizeMiniPhone, ensureAppItems, applyMiniPhoneOperation, spaceForAssistant } from '../src/miniPhone.mjs'

const store = () => { const m = new Map(); return { getItem: k => m.get(k) ?? null, setItem: (k, v) => m.set(k, String(v)) } }
const MIN = 60_000
const T = Date.parse('2026-12-27T12:00:00+08:00')
const app = readFileSync(new URL('../src/App.tsx', import.meta.url), 'utf8')

function seedWorkflow(s, patch = {}) {
  return createLifeWorkflow('a', {
    name: '逛论坛', trigger: { type: 'once' }, nextWakeInMinutes: 1,
    steps: [{ kind: 'free', text: '去逛逛' }], ...patch,
  }, T, s)
}

test('P1-1 工具已执行回合失败：暂停待确认不重放；没执行工具才退避', () => {
  const s = store()
  const w = seedWorkflow(s)
  const claimed = claimLifeWorkflow('a', w.id, T + MIN, s, { requireReceipt: true })
  const done = finishLifeWorkflow('a', w.id,
    { summary: '正文无效', failed: true, toolCalls: 3, claimToken: claimed.claimToken }, T + 2 * MIN, s)
  assert.equal(done.paused, true)
  assert.equal(done.pausedByFailure, true)
  assert.equal(done.nextWakeAt, 0, '不排重试重放已执行的工具')

  const s2 = store()
  const w2 = seedWorkflow(s2)
  const c2 = claimLifeWorkflow('a', w2.id, T + MIN, s2, { requireReceipt: true })
  const done2 = finishLifeWorkflow('a', w2.id,
    { summary: '模型没回', failed: true, toolCalls: 0, claimToken: c2.claimToken }, T + 2 * MIN, s2)
  assert.equal(done2.paused, false)
  assert.ok(done2.nextWakeAt > T + 2 * MIN, '确认没执行工具才退避重试')

  // App 接线：失败也回执 toolCalls，routine/随机同类不重放
  assert.match(app, /回合失败也回执已执行工具数/)
  assert.match(app, /工具已执行 '\+toolCalls\+' 次但回合未完成，今天不重放/)
  assert.match(app, /工具已执行 '\+toolCalls\+' 次但回合未完成，本次不重放/)
})

test('P1-2 暂停真停：工具前复查、追问投递复查开关、查岗别查复查', async () => {
  // 追问开关投递口径
  const s = store()
  assert.equal(followupDeliveryAllowed('a', s), true)
  setFollowupPrefs('a', { maxTimes: 0 }, s, { byUser: true })
  assert.equal(followupDeliveryAllowed('a', s), false)
  assert.match(app, /shouldContinue/)
  assert.match(app, /每个工具执行前复查暂停/)
  assert.match(app, /!followupDeliveryAllowed\(target\)/)

  // 查岗：判断中途说别查，不上锁不提醒
  const now = T, before = now - 121 * MIN
  const good = { enabled: true, assistantId: 'assistant-yanweixi', owners: ['assistant-yanweixi'],
    pkg: 'com.fixture.chosen', packages: ['com.fixture.chosen'], label: '测试应用',
    session: 'once', eligible: true, foregroundSince: now - 2 * MIN, lockedUntil: 0,
    hasPin: true, accessibility: true }
  let stopped = false, applied = 0, published = 0
  const runtime = createAutonomousLockRuntime({
    clock: () => now, storage: () => store(), readState: async () => good,
    lastUserAt: () => before, sentinelStopped: () => stopped,
    sentinelWatching: () => 'assistant-yanweixi',
    requestDecision: async () => { stopped = true; return '{"action":"lock","minutes":10,"message":"睡了"}' },
    apply: async () => { applied++; return true },
    publish: async () => { published++ },
  })
  await runtime.tick()
  assert.equal(applied, 0, '判断中说别查不上锁')
  assert.equal(published, 0)
  assert.match(app, /sentinelStopped:\(target:string\)=>readLife\(target\)\.sentinel\.stoppedByUser/)
})

test('P1-3 助手绕不过暂停：byUser 伪造剥掉、他暂停卡删不掉、连败只能他恢复', () => {
  const clean = sanitizeLifeWorkflowToolArgs(
    { id: 'x', name: 'n', byUser: true, source: 'user', sourceId: 'pulse:random-wake',
      pausedByUser: false, claimToken: 't', trigger: { type: 'once', evil: 1 } }, { update: true })
  assert.deepEqual(Object.keys(clean).sort(), ['id', 'name', 'trigger'])
  assert.deepEqual(clean.trigger, { type: 'once' })

  const s = store()
  const w = seedWorkflow(s)
  setLifeWorkflowPaused('a', w.id, true, T, s)
  // 模拟模型伪造 byUser:true 恢复 + 删卡
  const upd = updateLifeWorkflow('a', w.id, { paused: false, byUser: true }, T + MIN, s)
  assert.equal(upd.paused, true, '伪造 byUser 解不开他暂停')
  assert.equal(upd.pausedByUserBlocked, true)
  assert.equal(deleteLifeWorkflow('a', w.id, s), false, '他暂停的卡助手删不掉')
  assert.equal(listLifeWorkflows('a', s).length, 1)
  assert.equal(deleteLifeWorkflow('a', w.id, s, { byUser: true }), true, '他本人能删')

  // 连败暂停：助手恢复/删除都挡，他恢复才行
  const s2 = store()
  const w2 = seedWorkflow(s2)
  const c = claimLifeWorkflow('a', w2.id, T + MIN, s2, { requireReceipt: true })
  finishLifeWorkflow('a', w2.id, { summary: '败', failed: true, toolCalls: 1, claimToken: c.claimToken }, T + 2 * MIN, s2)
  const upd2 = updateLifeWorkflow('a', w2.id, { paused: false }, T + 3 * MIN, s2)
  assert.equal(upd2.paused, true)
  assert.equal(upd2.pausedByFailureBlocked, true)
  assert.equal(deleteLifeWorkflow('a', w2.id, s2), false)
  assert.equal(setLifeWorkflowPaused('a', w2.id, false, T + 4 * MIN, s2), true)
  assert.equal(listLifeWorkflows('a', s2)[0].paused, false)
  assert.match(app, /连败自动暂停的，只能他本人恢复/)
})

test('P1-4 查岗上锁失败/决策抛错进同一失败账退避，成功清零', async () => {
  const bag = new Map()
  const storage = { getItem: k => bag.get(k) ?? null, setItem: (k, v) => bag.set(k, String(v)) }
  let time = T, mode = 'apply-fail', requests = 0
  const good = { enabled: true, assistantId: 'assistant-yanweixi', owners: ['assistant-yanweixi'],
    pkg: 'com.fixture.chosen', packages: ['com.fixture.chosen'], label: '测试应用',
    session: 'once', eligible: true, foregroundSince: T - 2 * MIN, lockedUntil: 0,
    hasPin: true, accessibility: true }
  const mk = () => createAutonomousLockRuntime({
    clock: () => time, storage: () => storage, readState: async () => good,
    lastUserAt: () => T - 121 * MIN, sentinelWatching: () => 'assistant-yanweixi',
    requestDecision: async () => {
      requests++
      if (mode === 'throw') throw Error('模型炸了')
      return '{"action":"lock","minutes":10,"message":"睡了"}'
    },
    apply: async () => mode === 'ok',
    publish: async () => {},
  })
  await mk().tick()
  assert.equal(requests, 1)
  let ledger = JSON.parse(bag.get(AUTONOMOUS_LOCK_COOLDOWN_KEY))
  let row = Object.values(ledger)[0]
  assert.equal(row.failureStreak, 1, '上锁失败记账')
  assert.ok(row.failureRetryAt > time, '退避到未来')
  assert.match(row.lastFailure, /上锁失败/)
  // 45 秒后（旧行为会再打模型）仍在退避，不打
  time += 44_000
  await mk().tick()
  assert.equal(requests, 1, '退避期内不每 45 秒打模型')
  // 退避过后决策抛错：同一本账 streak 递增、退避翻倍
  time = row.failureRetryAt + 1000
  mode = 'throw'
  await mk().tick()
  assert.equal(requests, 2)
  ledger = JSON.parse(bag.get(AUTONOMOUS_LOCK_COOLDOWN_KEY))
  row = Object.values(ledger)[0]
  assert.equal(row.failureStreak, 2)
  assert.ok(row.failureRetryAt - time >= 90_000, '指数退避')
  // 成功清零
  time = row.failureRetryAt + 1000
  mode = 'ok'
  await mk().tick()
  ledger = JSON.parse(bag.get(AUTONOMOUS_LOCK_COOLDOWN_KEY))
  row = Object.values(ledger)[0]
  assert.equal(row.failureStreak, 0, '成功清零')
})

test('P1-5 一次性闹钟没发不被 ack：outcome 枚举 + 结算口径', async () => {
  const s = store()
  const seedCheckpoint = () => {
    s.setItem(LIFE_STORAGE_PREFIX + 'a', JSON.stringify({ ...readLife('a', s),
      checkpoint: { goal: '查天气', state: '', stopCondition: '', wakeAt: T, reason: '闹钟', setAt: T - MIN, pausedMs: 0, failures: 0 } }))
    return peekCheckpoint('a', T, s)
  }
  let cp = seedCheckpoint()
  assert.equal(settleCheckpointOutcome('a', cp, 'deferred', T, s), 'deferred')
  assert.ok(readLife('a', s).checkpoint, '闸关顺延不消费')
  cp = peekCheckpoint('a', readLife('a', s).checkpoint.wakeAt, s)
  assert.equal(settleCheckpointOutcome('a', cp, 'aborted', T, s), 'deferred')
  assert.ok(readLife('a', s).checkpoint, '中止不消费')
  cp = peekCheckpoint('a', readLife('a', s).checkpoint.wakeAt, s)
  assert.equal(settleCheckpointOutcome('a', cp, 'silent', T, s), 'acked')
  assert.equal(readLife('a', s).checkpoint, null, '明确 silent 才 ack')
  cp = seedCheckpoint()
  assert.equal(settleCheckpointOutcome('a', cp, 'failed', T, s), 'retry')
  assert.ok(readLife('a', s).checkpoint, '失败退避保留')

  // runtime：apply 被闸挡（返回 false）→ outcome=deferred；明确 silent → silent
  const noon = Date.parse('2026-12-27T04:00:00Z')
  for (const [decide, apply, want] of [
    [() => ({ actions: [{ type: 'message', text: 'hi' }] }), () => false, 'deferred'],
    [() => ({ actions: [] }), () => true, 'silent'],
    [() => ({ actions: [{ type: 'message', text: 'hi' }] }), () => true, 'delivered'],
  ]) {
    const st = store()
    configurePulse('A', { enabled: true }, st)
    ensureRandomWakeCard('A', { now: noon - MIN, storage: st, legacyNextAt: noon, legacyEnabled: true, random: () => 0 })
    let settled = null
    const r = createPulseRuntime({ storage: st, now: () => noon, random: () => 0,
      decide, apply, settled: x => { settled = x } })
    await r.tick('A', { timeZone: 'UTC' }, { force: true, pulseDue: true })
    assert.equal(settled?.outcome, want)
    r.stop()
  }
  assert.match(app, /settleCheckpointOutcome\(target,round\.checkpointRow,settledOutcome\)/)
})

test('P1-6 正常暂缓不计熔断：8 次以上不暂停，他回复清零闸账', () => {
  const s = store()
  const w = seedWorkflow(s)
  let now = T + MIN
  for (let i = 0; i < GATE_DEFER_MAX + 4; i++) {
    const r = deferLifeWorkflowForGate('a', w.id, '他正聊天', now, s, { kind: 'normal' })
    assert.ok(r && !r.paused, '正常暂缓第 ' + (i + 1) + ' 次不暂停')
    now = r.retryAt
  }
  const card = listLifeWorkflows('a', s)[0]
  assert.equal(card.paused, false)
  assert.equal(card.gateDeferStreak, 0)
  // 真闸暂缓仍计数到上限暂停（旧口径保留）
  const s2 = store()
  const w2 = seedWorkflow(s2)
  let now2 = T + MIN, last = null
  for (let i = 0; i < GATE_DEFER_MAX; i++) {
    last = deferLifeWorkflowForGate('a', w2.id, '闸关', now2, s2)
    if (last?.retryAt) now2 = last.retryAt + 11 * MIN
  }
  assert.equal(listLifeWorkflows('a', s2)[0].paused, true, '真闸异常仍熔断')
  // 他回复清零
  sentinelEvent('a', { type: 'user-return' }, now2, s2)
  assert.equal(listLifeWorkflows('a', s2)[0].gateDeferStreak, 0)
})

test('P1-7 无罐糖看得见：unjarred 口径与计数对账', () => {
  const cabinet = emptyCabinet()
  const candy = (id, jarId, trashedAt = null) => ({ id, jarId, flavor: '蜂蜜', shape: 'heart',
    wrapper: { color: '#e8b4b8', pattern: 'dot' }, position: 0, trashedAt,
    snapshot: { text: '原话' }, note: '', notes: [], createdAt: '2026-12-27T00:00:00.000Z' })
  cabinet.candies = [candy('c1', null), candy('c2', 'gone-jar'), candy('c3', null, '2026-12-27T01:00:00.000Z')]
  assert.deepEqual(unjarredCandies(cabinet).map(c => c.id), ['c1', 'c2'])
  const view = cabinetWidgetView(cabinet)
  assert.equal(view.jars.length, 0)
  assert.equal(view.totalCandies, 2)
  assert.equal(view.unjarredCount, 2, '0 罐有糖计数对得上')
  const tsx = readFileSync(new URL('../src/CandyCabinet.tsx', import.meta.url), 'utf8')
  assert.match(tsx, /还没进罐的糖/)
  assert.match(tsx, /liveJars\.length===0&&liveCandies\.length===0/)
})

test('P1-8 公共日历读坏：迷你日历露读不到，点开可重试', () => {
  const tsx = readFileSync(new URL('../src/CompanionCircle.tsx', import.meta.url), 'utf8')
  assert.match(tsx, /日历读不到，点开重试/)
  assert.match(tsx, /<MiniCalendar todos=\{todos\} error=\{error\}/)
  assert.match(tsx, /重试读取/)
  assert.doesNotMatch(tsx, /error\?'日历读不到[^']*':'今日待办 · 暂无'/)
})

test('P1-9 摘入口后更新不长回来，create/move_item(refId) 才挂', () => {
  const people = [{ id: 'yan' }, { id: 'shuo' }]
  const state = normalizeMiniPhone(null, people)
  const widgets = [{ id: 'app1', title: '账本' }]
  assert.equal(ensureAppItems(state, 'yan', widgets), true, 'create 挂入口')
  const space = spaceForAssistant(state, 'yan')
  assert.ok(space.items.some(i => i.id === 'app-app1'))
  // 他摘掉入口
  const removed = applyMiniPhoneOperation(state, 'yan',
    { operation: 'remove_item', id: 'app-app1' }, { widgets })
  const state2 = removed.state
  assert.ok(!spaceForAssistant(state2, 'yan').items.some(i => i.id === 'app-app1'))
  // 更新应用（sync-only）不长回来
  ensureAppItems(state2, 'yan', [{ id: 'app1', title: '账本新名' }], { createMissing: false })
  assert.ok(!spaceForAssistant(state2, 'yan').items.some(i => i.id === 'app-app1'), 'update 不新建入口')
  // move_item(refId) 显式挂回
  const moved = applyMiniPhoneOperation(state2, 'yan',
    { operation: 'move_item', refId: 'app1', folderId: 'top' }, { widgets })
  assert.ok(spaceForAssistant(moved.state, 'yan').items.some(i => i.id === 'app-app1'), 'move_item 挂回')
  const desktop = readFileSync(new URL('../src/PhoneDesktop.tsx', import.meta.url), 'utf8')
  assert.match(desktop, /request\.operation==='create'/)
})


test('残留P1-A pulse settled按toolCalls分流：已执行工具消费不重放，没执行才顺延/退避', () => {
  // apply 被挡 deferred / 中止 aborted / 抛错 failed，工具已执行一律 silent 消费
  for (const outcome of ['deferred', 'aborted', 'failed', 'silent'])
    assert.equal(pulseOutcomeAfterToolCalls(outcome, 2), 'silent', outcome + ' 已执行工具不顺延重跑')
  assert.equal(pulseOutcomeAfterToolCalls('delivered', 2), 'delivered')
  // 没执行工具保持原口径：deferred 顺延、failed 退避
  assert.equal(pulseOutcomeAfterToolCalls('deferred', 0), 'deferred')
  assert.equal(pulseOutcomeAfterToolCalls('failed', 0), 'failed')
  assert.equal(pulseOutcomeAfterToolCalls('aborted', 0), 'aborted')

  // 闹钟：已执行工具被挡 → silent ack 消费，不 defer/fail 重跑
  const s = store()
  s.setItem(LIFE_STORAGE_PREFIX + 'a', JSON.stringify({ ...readLife('a', s),
    checkpoint: { goal: '查天气', state: '', stopCondition: '', wakeAt: T, reason: '闹钟', setAt: T - MIN, pausedMs: 0, failures: 0 } }))
  const cp = peekCheckpoint('a', T, s)
  assert.equal(settleCheckpointOutcome('a', cp, pulseOutcomeAfterToolCalls('deferred', 3), T, s), 'acked')
  assert.equal(readLife('a', s).checkpoint, null, '工具已执行闹钟消费，不顺延重放')

  // 随机卡：已执行工具 apply 抛错 → silent 静默重排，不暂停不退避重跑
  const s2 = store()
  ensureRandomWakeCard('a', { now: T, storage: s2, legacyNextAt: T + MIN, legacyEnabled: true, random: () => 0 })
  const card = listLifeWorkflows('a', s2)[0]
  const claimed = claimLifeWorkflow('a', card.id, T + MIN, s2, { requireReceipt: true })
  const done = finishLifeWorkflow('a', card.id,
    { summary: '工具已执行 2 次但投递未完成，本次不重放', toolCalls: 2, status: 'silent',
      failed: pulseOutcomeAfterToolCalls('failed', 2) === 'failed', claimToken: claimed.claimToken },
    T + 2 * MIN, s2)
  assert.equal(done.paused, false, '静默重排不暂停')
  assert.ok(done.nextWakeAt >= T + 2 * MIN + 35 * MIN, '按随机间隔排下一次，不立即重跑')
  assert.match(done.runs.at(-1).summary, /不重放/)

  // App 接线：settled 先分流再结算随机卡与闹钟
  assert.match(app, /const settledOutcome=pulseOutcomeAfterToolCalls\(rawOutcome,round\.toolCalls\)/)
  assert.match(app, /工具已执行 '\+round\.toolCalls\+' 次但投递未完成，本次不重放/)
  assert.match(app, /settleCheckpointOutcome\(target,round\.checkpointRow,settledOutcome\)/)
})

test('残留P1-B 运行中他暂停工具已执行：落账待确认，恢复不整条重跑（随机卡同型）', () => {
  const s = store()
  const w = seedWorkflow(s)
  const claimed = claimLifeWorkflow('a', w.id, T + MIN, s, { requireReceipt: true })
  setLifeWorkflowPaused('a', w.id, true, T + 2 * MIN, s)
  const done = finishLifeWorkflow('a', w.id,
    { summary: '正文无效', failed: true, toolCalls: 2, claimToken: claimed.claimToken }, T + 3 * MIN, s)
  assert.ok(done, '暂停清认领后 finish 单独落账，不再 return null')
  assert.equal(done.paused, true)
  assert.ok(done.pendingToolConfirmation, '留已执行待确认标记')
  assert.equal(done.pendingToolConfirmation.toolCalls, 2)
  assert.equal(done.nextWakeAt, 0)
  assert.match(done.runs.at(-1).summary, /工具已执行 2 次.*待确认.*恢复不会整条重跑/)
  assert.equal(deleteLifeWorkflow('a', w.id, s), false, '待确认卡助手删不掉')
  const updPending = updateLifeWorkflow('a', w.id, { paused: false }, T + 3 * MIN, s)
  assert.equal(updPending.paused, true, '待确认卡助手解不开')
  assert.ok(updPending.pausedByUserBlocked || updPending.pendingToolConfirmationBlocked)
  assert.ok(listLifeExecutions('a', s).some(e => /待确认/.test(e.summary)), '执行账明示')
  // 恢复：本次消费不重跑（once 不自动续），待确认清除并留记录
  assert.equal(setLifeWorkflowPaused('a', w.id, false, T + 4 * MIN, s), true)
  const resumed = listLifeWorkflows('a', s)[0]
  assert.equal(resumed.pendingToolConfirmation, null)
  assert.equal(resumed.nextWakeAt, 0, '恢复不整条重跑')
  assert.deepEqual(dueLifeWorkflows('a', T + 60 * MIN, s), [])
  assert.match(resumed.runs.at(-1).summary, /本次不重跑/)

  // 没执行工具被暂停：finish 不消费，恢复照常重跑本次
  const s0 = store()
  const w0 = seedWorkflow(s0)
  const c0 = claimLifeWorkflow('a', w0.id, T + MIN, s0, { requireReceipt: true })
  setLifeWorkflowPaused('a', w0.id, true, T + 2 * MIN, s0)
  assert.equal(finishLifeWorkflow('a', w0.id,
    { summary: '迟到', toolCalls: 0, claimToken: c0.claimToken }, T + 3 * MIN, s0), null)
  setLifeWorkflowPaused('a', w0.id, false, T + 4 * MIN, s0)
  assert.equal(dueLifeWorkflows('a', T + 5 * MIN, s0).length, 1, '没执行工具恢复重跑')

  // 随机卡同型：暂停后 silent 结算落账待确认，恢复排下一次随机不立即重跑
  const s2 = store()
  ensureRandomWakeCard('a', { now: T, storage: s2, legacyNextAt: T + MIN, legacyEnabled: true, random: () => 0 })
  const card = listLifeWorkflows('a', s2)[0]
  const c2 = claimLifeWorkflow('a', card.id, T + MIN, s2, { requireReceipt: true })
  setLifeWorkflowPaused('a', card.id, true, T + 2 * MIN, s2)
  const done2 = finishLifeWorkflow('a', card.id,
    { summary: '工具已执行 1 次但投递未完成，本次不重放', toolCalls: 1, status: 'silent', claimToken: c2.claimToken },
    T + 3 * MIN, s2)
  assert.ok(done2.pendingToolConfirmation, '随机卡暂停中断也待确认')
  setLifeWorkflowPaused('a', card.id, false, T + 4 * MIN, s2)
  const resumed2 = listLifeWorkflows('a', s2)[0]
  assert.equal(resumed2.pendingToolConfirmation, null)
  assert.ok(resumed2.nextWakeAt >= T + 4 * MIN + 35 * MIN, '恢复排下一次随机，不整条重跑')
  assert.deepEqual(dueLifeWorkflows('a', T + 5 * MIN, s2), [])

  // 先恢复后迟到失败结算：暂停待他处理，不与已排重跑双跑
  const s3 = store()
  const w3 = seedWorkflow(s3)
  const c3 = claimLifeWorkflow('a', w3.id, T + MIN, s3, { requireReceipt: true })
  setLifeWorkflowPaused('a', w3.id, true, T + 2 * MIN, s3)
  setLifeWorkflowPaused('a', w3.id, false, T + 3 * MIN, s3)
  assert.deepEqual(dueLifeWorkflows('a', T + 4 * MIN, s3), [], '中断回合未结算前不双跑')
  const done3 = finishLifeWorkflow('a', w3.id,
    { summary: '败', failed: true, toolCalls: 1, claimToken: c3.claimToken }, T + 5 * MIN, s3)
  assert.equal(done3.paused, true)
  assert.ok(done3.pendingToolConfirmation)
  assert.deepEqual(dueLifeWorkflows('a', T + 60 * MIN, s3), [])
})

test('残留P1-C 助手新建同名同步骤绕不过他暂停/连败暂停，不同内容自由', () => {
  const input = { name: '逛论坛', trigger: { type: 'once' }, nextWakeInMinutes: 5,
    steps: [{ kind: 'free', text: '去逛逛' }] }
  const s = store()
  const w = createLifeWorkflow('a', input, T, s)
  setLifeWorkflowPaused('a', w.id, true, T + MIN, s)
  assert.equal(createLifeWorkflow('a', input, T + 2 * MIN, s), null, '同名同步骤新建拒绝')
  assert.match(pausedDuplicateWorkflowProblem(listLifeWorkflows('a', s), input), /他暂停.*同步骤.*绕过暂停/)
  assert.equal(listLifeWorkflows('a', s).length, 1)
  // 不同步骤 / 不同名字自由
  assert.ok(createLifeWorkflow('a', { ...input, steps: [{ kind: 'free', text: '去别处' }] }, T + 2 * MIN, s))
  assert.equal(createLifeWorkflow('a', { ...input, name: '逛花园' }, T + 2 * MIN, s), null, '仅改名不应绕过')
  // 另一位助手同名同步骤不受影响（同助手才查重）
  assert.ok(createLifeWorkflow('b', input, T + 2 * MIN, s))
  // 他本人在面板新建不受限
  assert.ok(createLifeWorkflow('a', input, T + 3 * MIN, s, { byUser: true }))

  // 连败暂停同型
  const s2 = store()
  const w2 = createLifeWorkflow('a', input, T, s2)
  const c = claimLifeWorkflow('a', w2.id, T + 5 * MIN, s2, { requireReceipt: true })
  finishLifeWorkflow('a', w2.id, { summary: '败', failed: true, toolCalls: 1, claimToken: c.claimToken }, T + 6 * MIN, s2)
  assert.equal(listLifeWorkflows('a', s2)[0].pausedByFailure, true)
  assert.equal(createLifeWorkflow('a', input, T + 7 * MIN, s2), null, '连败暂停同名同步骤拒绝')
  assert.match(pausedDuplicateWorkflowProblem(listLifeWorkflows('a', s2), input), /连败自动暂停.*同步骤/)
  assert.ok(createLifeWorkflow('a', { ...input, steps: [{ kind: 'free', text: '换个逛法' }] }, T + 7 * MIN, s2))

  // App 回执明说（create/set_alarm/来电三入口）
  assert.match(app, /pausedDuplicateWorkflowProblem\(listLifeWorkflows\(target\),cleanArgs\)/)
  assert.match(app, /pausedDuplicateWorkflowProblem\(listLifeWorkflows\(target\),alarmInput\)/)
  assert.match(app, /pausedDuplicateWorkflowProblem\(listLifeWorkflows\(target\),callInput\)/)
})

test('残留P1-D 助手编辑口绕不过暂停/待确认/中断：改名克隆、预排、pending 查重全堵', () => {
  const input = { name: '逛论坛', trigger: { type: 'once' }, nextWakeInMinutes: 5,
    steps: [{ kind: 'free', text: '去逛逛' }] }

  // 1) 他暂停卡：助手改名改步骤再新建原卡——改本身就拒绝，原卡不变
  const s = store()
  const w = createLifeWorkflow('a', input, T, s)
  setLifeWorkflowPaused('a', w.id, true, T + MIN, s)
  const renamePatch = { name: '别的名字', steps: [{ kind: 'free', text: '去别处' }] }
  assert.equal(updateLifeWorkflow('a', w.id, renamePatch, T + 2 * MIN, s), null, '暂停卡改名改步骤拒绝')
  assert.match(workflowPatchProblem(listLifeWorkflows('a', s)[0], renamePatch,
    { workflows: listLifeWorkflows('a', s) }), /他暂停.*name.*steps/)
  assert.equal(updateLifeWorkflow('a', w.id, { nextWakeInMinutes: 1 }, T + 2 * MIN, s), null,
    '暂停卡预排 nextWake 拒绝')
  assert.equal(updateLifeWorkflow('a', w.id, { trigger: { type: 'interval', intervalMinutes: 5 } },
    T + 2 * MIN, s), null, '暂停卡改触发方式（恢复按新触发排程）拒绝')
  const still = listLifeWorkflows('a', s)[0]
  assert.equal(still.name, '逛论坛'); assert.deepEqual(still.steps, input.steps)
  assert.equal(still.nextWakeAt, w.nextWakeAt)
  assert.equal(createLifeWorkflow('a', input, T + 2 * MIN, s), null, '原卡仍查重，新建克隆拒绝')
  // 同值/描述等其他修改照常（排除自身查重），暂停不解
  const desc = updateLifeWorkflow('a', w.id, { name: '逛论坛', description: '备注' }, T + 2 * MIN, s)
  assert.ok(desc && desc.paused && desc.description === '备注', '同名同值+描述可改，仍暂停')
  // 他本人面板编辑不受限：改名改步骤改下一次都行
  const byUser = updateLifeWorkflow('a', w.id,
    { name: '他改的名字', steps: [{ kind: 'free', text: '他定的步骤' }], nextWakeInMinutes: 30 },
    T + 3 * MIN, s, { byUser: true })
  assert.ok(byUser && byUser.name === '他改的名字' && byUser.nextWakeAt === T + 33 * MIN,
    '他本人面板编辑暂停卡不受限')

  // 2) 未暂停卡改成与暂停卡同名同步骤+nextWake 克隆 due——拒绝且原卡不变
  const s2 = store()
  const pausedCard = createLifeWorkflow('a', input, T, s2)
  setLifeWorkflowPaused('a', pausedCard.id, true, T + MIN, s2)
  const other = createLifeWorkflow('a', { name: '逛花园', trigger: { type: 'once' },
    nextWakeInMinutes: 60, steps: [{ kind: 'free', text: '看花' }] }, T, s2)
  const clonePatch = { name: '逛论坛', steps: input.steps, nextWakeInMinutes: 1 }
  assert.equal(updateLifeWorkflow('a', other.id, clonePatch, T + 2 * MIN, s2), null,
    '改成暂停卡克隆拒绝')
  assert.match(workflowPatchProblem(listLifeWorkflows('a', s2).find(x => x.id === other.id),
    clonePatch, { workflows: listLifeWorkflows('a', s2) }), /他暂停.*同步骤.*绕过暂停/)
  const otherStill = listLifeWorkflows('a', s2).find(x => x.id === other.id)
  assert.equal(otherStill.name, '逛花园'); assert.equal(otherStill.nextWakeAt, T + 60 * MIN)
  // 不同内容自由：同名不同步骤、不同名同步骤、改名改步骤改时间都行
  assert.ok(updateLifeWorkflow('a', other.id, { name: '逛论坛' }, T + 2 * MIN, s2),
    '同名不同步骤自由')
  assert.equal(updateLifeWorkflow('a', other.id, { steps: input.steps }, T + 2 * MIN, s2), null,
    '再把步骤改成克隆拒绝')
  assert.ok(updateLifeWorkflow('a', other.id,
    { name: '逛花园', steps: [{ kind: 'free', text: '看花' }], nextWakeInMinutes: 90 },
    T + 2 * MIN, s2), '不同内容改名改步骤改时间自由')
  // 他本人把另一张改成同名同步骤不受限；之后助手对克隆卡的任何
  // update 结果仍与暂停卡同名同步骤，拒绝（排除自身只排除目标卡）
  assert.ok(updateLifeWorkflow('a', other.id, clonePatch, T + 3 * MIN, s2, { byUser: true }),
    '他本人面板改成同名同步骤不受限')
  assert.equal(updateLifeWorkflow('a', other.id, { nextWakeInMinutes: 1 }, T + 4 * MIN, s2), null,
    '克隆卡助手再定 nextWake 拒绝')

  // 连败暂停卡同型：改名/预排拒绝，回执明说连败
  const sF = store()
  const wf = createLifeWorkflow('a', input, T, sF)
  const cf = claimLifeWorkflow('a', wf.id, T + 5 * MIN, sF, { requireReceipt: true })
  finishLifeWorkflow('a', wf.id, { summary: '败', failed: true, toolCalls: 1, claimToken: cf.claimToken },
    T + 6 * MIN, sF)
  assert.equal(listLifeWorkflows('a', sF)[0].pausedByFailure, true)
  assert.equal(updateLifeWorkflow('a', wf.id, { name: '换名' }, T + 7 * MIN, sF), null)
  assert.equal(updateLifeWorkflow('a', wf.id, { nextWakeInMinutes: 1 }, T + 7 * MIN, sF), null)
  assert.match(workflowPatchProblem(listLifeWorkflows('a', sF)[0], { name: '换名' },
    { workflows: listLifeWorkflows('a', sF) }), /连败自动暂停.*name/)

  // 4) pending-only（无 pausedByUser/pausedByFailure）：查重认待确认
  const s4 = store()
  const w4 = createLifeWorkflow('a', input, T, s4)
  const life4 = readLife('a', s4)
  Object.assign(life4.workflows[0], { paused: true, pausedByUser: false, pausedByFailure: false,
    nextWakeAt: 0, pendingToolConfirmation: { at: T + MIN, toolCalls: 1, summary: '工具已执行',
      claimedWakeAt: T + 5 * MIN, nextWakeAt: 0 } })
  s4.setItem(LIFE_STORAGE_PREFIX + 'a', JSON.stringify(life4))
  const pendingCard = listLifeWorkflows('a', s4)[0]
  assert.ok(pendingCard.pendingToolConfirmation && !pendingCard.pausedByUser && !pendingCard.pausedByFailure,
    'pending-only 形态成立')
  assert.match(pausedDuplicateWorkflowProblem(listLifeWorkflows('a', s4), input),
    /工具已执行待他确认.*同步骤.*绕过待确认/)
  assert.equal(createLifeWorkflow('a', input, T + 2 * MIN, s4), null, 'pending-only 同名同步骤新建拒绝')
  assert.ok(createLifeWorkflow('a', { ...input, steps: [{ kind: 'free', text: '换个逛法' }] },
    T + 2 * MIN, s4), '不同步骤新建自由')
  assert.equal(updateLifeWorkflow('a', w4.id, { name: '换名' }, T + 2 * MIN, s4), null,
    '待确认卡改名拒绝')
  assert.equal(updateLifeWorkflow('a', w4.id, { nextWakeInMinutes: 1 }, T + 2 * MIN, s4), null,
    '待确认卡预排拒绝')
  assert.match(workflowPatchProblem(pendingCard, { nextWakeInMinutes: 1 },
    { workflows: listLifeWorkflows('a', s4) }), /工具已执行待他确认.*nextWake/)
  const other4 = listLifeWorkflows('a', s4).find(x => x.id !== w4.id)
  assert.equal(updateLifeWorkflow('a', other4.id, clonePatch, T + 2 * MIN, s4), null,
    '改成待确认卡克隆拒绝')
  assert.ok(updateLifeWorkflow('a', w4.id, { name: '他改的', nextWakeInMinutes: 30 },
    T + 3 * MIN, s4, { byUser: true }), '他本人编辑待确认卡不受限')

  // 3) 中断未结算（他已恢复、旧回合未结算）：预排 nextWake/改名拒绝，
  // 结算落待确认后他恢复不整条重跑（预排没植入）
  const s3 = store()
  const w3 = createLifeWorkflow('a', { ...input, nextWakeInMinutes: 1 }, T, s3)
  const c3 = claimLifeWorkflow('a', w3.id, T + MIN, s3, { requireReceipt: true })
  setLifeWorkflowPaused('a', w3.id, true, T + 2 * MIN, s3)
  setLifeWorkflowPaused('a', w3.id, false, T + 3 * MIN, s3)
  const interrupted = listLifeWorkflows('a', s3)[0]
  assert.ok(interrupted.interruptedClaimToken && !interrupted.paused, '中断未结算且已恢复')
  assert.equal(updateLifeWorkflow('a', w3.id, { nextWakeInMinutes: 120 }, T + 3 * MIN, s3), null,
    '中断未结算预排 nextWake 拒绝')
  assert.equal(updateLifeWorkflow('a', w3.id, renamePatch, T + 3 * MIN, s3), null,
    '中断未结算改名改步骤拒绝')
  assert.match(workflowPatchProblem(interrupted, { nextWakeInMinutes: 120 },
    { workflows: listLifeWorkflows('a', s3) }), /中断回合未结算.*nextWake/)
  assert.equal(listLifeWorkflows('a', s3)[0].nextWakeAt, interrupted.nextWakeAt, '预排未植入')
  const done3 = finishLifeWorkflow('a', w3.id,
    { summary: '败', failed: true, toolCalls: 1, claimToken: c3.claimToken }, T + 3 * MIN, s3)
  assert.ok(done3.pendingToolConfirmation)
  assert.notEqual(done3.pendingToolConfirmation.nextWakeAt, T + 123 * MIN, '待确认不带助手预排')
  setLifeWorkflowPaused('a', w3.id, false, T + 5 * MIN, s3)
  assert.equal(listLifeWorkflows('a', s3)[0].nextWakeAt, 0, '恢复不整条重跑')
  assert.deepEqual(dueLifeWorkflows('a', T + 200 * MIN, s3), [])
  // 他本人编辑中断卡不受限（另一份数据）
  const s3b = store()
  const w3b = createLifeWorkflow('a', { ...input, nextWakeInMinutes: 1 }, T, s3b)
  claimLifeWorkflow('a', w3b.id, T + MIN, s3b, { requireReceipt: true })
  setLifeWorkflowPaused('a', w3b.id, true, T + 2 * MIN, s3b)
  setLifeWorkflowPaused('a', w3b.id, false, T + 3 * MIN, s3b)
  assert.ok(updateLifeWorkflow('a', w3b.id, { name: '他改的', nextWakeInMinutes: 30 },
    T + 3 * MIN, s3b, { byUser: true }), '他本人编辑中断卡不受限')

  // App 回执接线：update 失败带全表查克隆/保护原因明说，不报找不到
  assert.match(app, /workflowPatchProblem\(listLifeWorkflows\(target\)\.find\(\(x:any\)=>x\.id===String\(args\.id\|\|''\)\),cleanArgs,\{workflows:listLifeWorkflows\(target\)\}\)/)
})
