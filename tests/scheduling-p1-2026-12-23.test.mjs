// 调度类 P1 回归（2026-12-23）：追问暂缓不整轮烧量、查岗 watching 不整夜
// 整轮、主动开关管住三条线、routine/checkpoint 重试有界、原生错过唤醒
// 补跑/时区升级重排、WakeLock 带超时。
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import {
  ALARM_MAX_FAILURES, dueRoutines, failCheckpoint, failRoutines,
  followupCandidate, followupEffectiveNextAt, listLifeExecutions,
  markRoutinesFired, peekCheckpoint, proactiveGate, readLife,
  recordFollowupDecision, recordProactiveSent,
} from '../src/autonomyLife.mjs'
import {
  autonomyGate, configurePulse, createPulseRuntime, readPulse,
} from '../src/autonomyPulse.mjs'

const mem = () => {
  const m = new Map()
  return { getItem: k => m.get(k) ?? null, setItem: (k, v) => m.set(k, v), removeItem: k => m.delete(k) }
}
const MIN = 60_000, HOUR = 60 * MIN

// 存量种子直写（旧写入口已整删，测试只造存量形态）。
const seedLife=(s,id,patch)=>s.setItem('qijian.autonomyLife.v1.'+id,JSON.stringify({...readLife(id,s),...patch}))
const addRoutine=(id,r,s)=>seedLife(s,id,{routines:[...readLife(id,s).routines,
  {id:r.id,name:r.name||'',instruction:r.instruction,time:r.time,days:r.days||[],lastFiredDay:'',retryAt:0,failures:0,sourceWorkflowId:r.sourceWorkflowId||'',paused:false,resumeAfter:0}]})
const setCheckpoint=(id,c,now,s)=>seedLife(s,id,{checkpoint:{goal:c.goal||'',state:'',stopCondition:'',
  wakeAt:c.wakeAt||now+(c.wakeInMinutes||0)*60000,reason:c.reason||'',setAt:now,pausedMs:0,failures:0}})
const read = p => readFileSync(new URL(p, import.meta.url), 'utf8')

test('追问失败连败落盘保留：退避逐档拉长，不每 15 分钟无限重试', () => {
  const s = mem(), t0 = Date.parse('2026-12-23T12:00:00+08:00')
  const first = recordFollowupDecision('a', 'm1', 'failed', t0, s)
  assert.equal(first.retryAt - t0, 15 * MIN)
  // 读回后 failures 不清零（旧 normalized 把它丢了，退避永远第一档）
  assert.equal(readLife('a', s).followup.seen.m1.failures, 1)
  const second = recordFollowupDecision('a', 'm1', 'failed', t0 + 15 * MIN, s)
  assert.equal(second.retryAt - (t0 + 15 * MIN), 30 * MIN)
  const third = recordFollowupDecision('a', 'm1', 'failed', t0 + 45 * MIN, s)
  assert.equal(third.retryAt - (t0 + 45 * MIN), 60 * MIN)
})

test('追问暂缓：有效调度时刻取暂缓解除，不 15 秒空转', () => {
  const s = mem(), t0 = Date.parse('2026-12-23T12:00:00+08:00')
  const messages = [
    { id: 'u1', role: 'user', content: '在吗', at: new Date(t0 - 4 * HOUR).toISOString() },
    { id: 'q1', role: 'assistant', content: '你今天吃饭了吗？', at: new Date(t0 - 4 * HOUR).toISOString() },
  ]
  const candidate = followupCandidate('a', messages, t0, s)
  assert.equal(candidate.due, true)
  assert.equal(followupEffectiveNextAt(candidate, proactiveGate('a', t0, s), t0), candidate.nextAt)
  for (let i = 0; i < 5; i++) recordProactiveSent('a', t0, s) // 连发未回暂停 2 小时
  const gate = proactiveGate('a', t0, s)
  assert.equal(gate.allowed, false)
  assert.equal(followupEffectiveNextAt(candidate, gate, t0), gate.retryAt)
  assert.ok(gate.retryAt >= t0 + 2 * HOUR - MIN)
  assert.equal(followupEffectiveNextAt(null, gate, t0), 0)
})

test('checkpoint 重试有界：指数退避，连败到上限停并留可见记录', () => {
  const s = mem(), t0 = 1_000_000_000
  setCheckpoint('a', { wakeInMinutes: 1, reason: '查天气' }, t0, s)
  let now = t0 + MIN, due = peekCheckpoint('a', now, s)
  const gaps = []
  for (let i = 0; i < ALARM_MAX_FAILURES; i++) {
    const retried = failCheckpoint('a', due, now, s)
    if (!retried) break
    gaps.push(retried.wakeAt - now)
    now = retried.wakeAt
    due = peekCheckpoint('a', now, s)
    assert.ok(due, '退避到期后仍可重试')
  }
  assert.deepEqual(gaps, [5 * MIN, 10 * MIN, 20 * MIN, 40 * MIN])
  assert.equal(peekCheckpoint('a', now + 24 * HOUR, s), null, '到上限后不再无限重试')
  assert.equal(readLife('a', s).checkpoint, null)
  const failed = listLifeExecutions('a', s).filter(e => e.source === 'checkpoint' && e.status === 'failed')
  assert.equal(failed.length, 1)
  assert.match(failed[0].summary, /停止重试/)
})

test('routine 重试有界：连败到上限今天停、明天照常、成功清零', () => {
  const s = mem()
  const day1 = new Date(2026, 11, 23, 9, 0, 0).getTime() // 本地 09:00，08:00 日常已到期
  addRoutine('a', { id: 'r1', name: '逛论坛', instruction: '去论坛看看', time: '08:00' }, s)
  assert.equal(dueRoutines('a', day1, s).length, 1)
  let now = day1
  const gaps = []
  for (let i = 0; i < ALARM_MAX_FAILURES; i++) {
    failRoutines('a', ['r1'], now, s)
    const r = readLife('a', s).routines[0]
    if (r.retryAt > now) { gaps.push(r.retryAt - now); now = r.retryAt }
  }
  assert.deepEqual(gaps, [5 * MIN, 10 * MIN, 20 * MIN, 40 * MIN])
  const stopped = readLife('a', s).routines[0]
  assert.equal(stopped.retryAt, 0)
  assert.equal(stopped.failures, 0, '停掉后连败清零，明天新预算')
  assert.equal(dueRoutines('a', now + HOUR, s).length, 0, '今天不再重试')
  const day2 = new Date(2026, 11, 24, 9, 0, 0).getTime()
  assert.equal(dueRoutines('a', day2, s).length, 1, '明天按日常排程照常到期')
  const failed = listLifeExecutions('a', s).filter(e => e.source === 'routine' && e.status === 'failed')
  assert.equal(failed.length, 1)
  assert.match(failed[0].summary, /今天停止重试/)
  // 成功清连败
  failRoutines('a', ['r1'], day2, s)
  assert.equal(readLife('a', s).routines[0].failures, 1)
  markRoutinesFired('a', ['r1'], day2 + 5 * MIN, s)
  assert.equal(readLife('a', s).routines[0].failures, 0)
})

test('force 唤醒不等于随机卡到期：pulseDue 交给 decide，卡不被推后', async () => {
  const { ensureRandomWakeCard, randomWakeCard } = await import('../src/autonomyLife.mjs')
  const s = mem(), noon = Date.parse('2026-12-23T12:00:00+08:00')
  configurePulse('a', { enabled: true, quietStart: '00:00', quietEnd: '00:00' }, s)
  // 随机卡排在 1 小时后；查岗/追问到期 force tick
  ensureRandomWakeCard('a', { now: noon, storage: s, legacyNextAt: noon + HOUR, legacyEnabled: true, random: () => 0 })
  const seen = []
  const rt = createPulseRuntime({
    storage: s, now: () => noon, random: () => 0,
    decide: input => { seen.push(input.pulseDue); return { actions: [] } },
    apply: () => true,
  })
  await rt.tick('a', { timeZone: 'Asia/Shanghai' }, { force: true, background: true })
  assert.deepEqual(seen, [false], '查岗/追问 force 时随机卡未到期')
  assert.equal(randomWakeCard('a', s).nextWakeAt, noon + HOUR, '随机卡不被 force tick 推后')
  // 卡真到期时 pulseDue=true（下一次由卡 finish 重排，不在 pulse 里）
  const life = JSON.parse(s.getItem('qijian.autonomyLife.v1.a'))
  life.workflows.find(w => w.id === 'random-wake').nextWakeAt = noon - MIN
  s.setItem('qijian.autonomyLife.v1.a', JSON.stringify(life))
  const raw2 = JSON.parse(s.getItem('qijian.autonomyPulse.v1.a'))
  raw2.runId = ''; raw2.leaseUntil = 0
  s.setItem('qijian.autonomyPulse.v1.a', JSON.stringify(raw2))
  await rt.tick('a', { timeZone: 'Asia/Shanghai' }, { force: true, background: true })
  assert.deepEqual(seen, [false, true])
  rt.stop()
})

test('一个总开关：gate 的 messagesAllowed 与 enabled 同值，App 三条线都查它', () => {
  const s = mem(), noon = Date.parse('2026-12-23T12:00:00+08:00')
  configurePulse('a', { enabled: false, quietStart: '00:00', quietEnd: '00:00' }, s)
  const off = autonomyGate('a', { now: noon, timeZone: 'Asia/Shanghai', storage: s })
  assert.equal(off.allowed, false, '总开关关全停')
  assert.equal(off.messagesAllowed, false)
  configurePulse('a', { enabled: true }, s)
  const on = autonomyGate('a', { now: noon, timeZone: 'Asia/Shanghai', storage: s })
  assert.equal(on.allowed, true)
  assert.equal(on.messagesAllowed, true, '不再有第二个主动消息开关')
  const app = read('../src/App.tsx')
  assert.ok(app.includes('const messagesAllowed=gate.messagesAllowed'))
  assert.ok(app.includes('dueWorkflows.length&&!pulseBusy(target)&&messagesAllowed'), '工作流查总开关')
  assert.ok(app.includes('messagesAllowed&&proactiveGate(target).allowed'), '追问查总开关')
  assert.ok(app.includes('routines.length&&!pulseBusy(target)&&!userChattingNow()&&messagesAllowed'), '每日闹钟查总开关+正聊不冒')
  assert.ok(app.includes('messagesAllowed?peekCheckpoint(target):null'), '检查点查总开关')
})

test('整轮守卫：查岗/暂缓追问不跌落整轮，忙不消费检查点预算', () => {
  const app = read('../src/App.tsx')
  assert.ok(app.includes('if(!input.pulseDue&&!dueCheckpoint)return {actions:[]}'),
    '随机卡未到期且无检查点到期时不跑整轮 own-time')
  const busyBranch = app.slice(app.indexOf("summary:'本轮没有可用会话或助手正在聊天'") - 400,
    app.indexOf("summary:'本轮没有可用会话或助手正在聊天'") + 200)
  assert.ok(!busyBranch.includes('failCheckpoint'), '忙/无会话是暂缓，不消费重试预算')
  assert.ok(app.includes('followupEffectiveNextAt(followCandidateFor(id,fc.messages),proactiveGate(id),now)'),
    '调度 arm 用追问有效时刻')
  assert.ok(app.includes('earliest<=now?15000:15000'), '逾期 arm 15 秒内补跑，不干等 5 分钟')
  assert.ok(app.includes('earliestDue<=now?now+300000:now+1000'), '原生闹钟逾期暂缓不 60 秒循环')
})

test('原生：错过唤醒补跑、时区/升级/授权变化重排、过期条目清理', () => {
  const manifest = read('../android/app/src/main/AndroidManifest.xml')
  for (const action of ['TIMEZONE_CHANGED', 'TIME_SET', 'MY_PACKAGE_REPLACED',
    'SCHEDULE_EXACT_ALARM_PERMISSION_STATE_CHANGED', 'BOOT_COMPLETED'])
    assert.ok(manifest.includes(action), action)
  const receiver = read('../android/app/src/main/java/com/sulzhu/aihome/AutonomyWakeReceiver.java')
  assert.ok(receiver.includes('ACTION_TIMEZONE_CHANGED'))
  assert.ok(receiver.includes('ACTION_MY_PACKAGE_REPLACED'))
  assert.ok(receiver.includes('consumeMissedWake'), '重排事件先查错过唤醒补跑')
  const store = read('../android/app/src/main/java/com/sulzhu/aihome/AutonomyWakeStore.java')
  assert.ok(store.includes('CATCH_UP_WINDOW_MS'), '补跑有窗口，不过期诈尸')
  assert.ok(store.includes('consumeMissedWake'))
  assert.ok(store.includes('kept.put(e)'), '过期条目清理，只留未来条目')
  const worker = read('../android/app/src/main/java/com/sulzhu/aihome/AutonomyWakeWorker.java')
  assert.ok(worker.includes('consumeMissedWake'), 'WorkManager 查漏补跑，不只重排')
  assert.ok(worker.includes('postFallbackNotification'), '补跑起不来服务留通知')
})

test('WakeLock 带超时获取/续期，无裸 acquire()', () => {
  const gen = read('../android/app/src/main/java/com/sulzhu/aihome/GenerationService.java')
  assert.ok(gen.includes('WAKE_LOCK_TIMEOUT_MS'))
  assert.ok(gen.includes('wakeLock.acquire(WAKE_LOCK_TIMEOUT_MS)'))
  assert.ok(!/wakeLock\.acquire\(\s*\)/.test(gen), '不许无超时 acquire')
  const call = read('../android/app/src/main/java/com/sulzhu/aihome/PhoneCallService.java')
  assert.ok(!/wake\.acquire\(\s*\)/.test(call), '通话 WakeLock 同样带超时')
})
