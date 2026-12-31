// 安静时段拆开模拟销账（2026-12-26 顾惟拍：安静只管随机醒，查岗照常）
// 假数据真跑：夜里 02:00 随机不醒、查岗能执法、晚安闸开、工作流到期能跑、
// 追问到期、总开关关全停、解锁不拦（解锁路径不查闸，接线断言）。
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import {
  autonomyGate, autonomyDeliveryGate, configurePulse, createPulseRuntime, pulseNextWakeAt,
} from '../src/autonomyPulse.mjs'
import {
  createLifeWorkflow, dueLifeWorkflows, ensureRandomWakeCard, followupCandidate, nextWakeAt,
} from '../src/autonomyLife.mjs'
import { createAutonomousLockRuntime } from '../src/autonomousAppLock.mjs'

const MIN = 60_000, HOUR = 60 * MIN
const store = () => {
  const entries = new Map()
  return { getItem: k => entries.get(k) ?? null, setItem: (k, v) => entries.set(k, String(v)), removeItem: k => entries.delete(k) }
}
const night = Date.parse('2026-12-26T02:00:00+08:00') // 安静时段 23:00–08:00 内
const TZ = 'Asia/Shanghai'

test('夜里：闸对查岗/晚安/工作流/追问开，只对随机醒关', () => {
  const storage = store()
  configurePulse('yan', { enabled: true }, storage) // 默认安静 23:00–08:00
  const gate = autonomyGate('yan', { now: night, timeZone: TZ, storage })
  assert.equal(gate.quiet, true)
  assert.equal(gate.allowed, true, '查岗晚安工作流追问夜里照常')
  assert.equal(gate.randomAllowed, false, '随机醒夜里不醒')
  assert.match(gate.message, /随机醒暂停，查岗、晚安、工作流、追问照常/)
  assert.equal(autonomyDeliveryGate('yan', { now: night, timeZone: TZ, storage }).ok, true, '工作流/晚安投递不被安静拦')
  // 早上补跑错开仍在
  ensureRandomWakeCard('yan', { now: night - HOUR, storage, legacyNextAt: night - MIN, legacyEnabled: true, random: () => 0 })
  const next = pulseNextWakeAt('yan', { now: night, timeZone: TZ, storage })
  const eight = Date.parse('2026-12-26T08:00:00+08:00')
  assert.ok(next >= eight && next < eight + 25 * MIN, '随机醒早上错开补跑')
  // 调度排除随机卡后夜里无到期时刻，不 15 秒空转
  assert.equal(nextWakeAt('yan', night, storage, TZ, { excludeRandomWake: gate.capReached || gate.quiet }), 0)
})

test('夜里随机醒不打模型；工作流到期 force 照常打', async () => {
  const storage = store()
  configurePulse('yan', { enabled: true }, storage)
  ensureRandomWakeCard('yan', { now: night - HOUR, storage, legacyNextAt: night - MIN, legacyEnabled: true, random: () => 0 })
  let decided = 0
  const rt = createPulseRuntime({
    storage, now: () => night, random: () => 0,
    decide: () => { decided++; return { actions: [] } }, apply: () => true,
  })
  assert.equal(await rt.tick('yan', { timeZone: TZ }, { background: true, pulseDue: true }), false)
  assert.equal(decided, 0, '夜里随机不醒，不烧模型')
  assert.equal(await rt.tick('yan', { timeZone: TZ }, { background: true, force: true }), false)
  assert.equal(decided, 1, '工作流/追问到期 force 夜里照常进回合')
  rt.stop()
})

test('夜里工作流到期在名单、追问到期', () => {
  const storage = store()
  configurePulse('yan', { enabled: true }, storage)
  const w = createLifeWorkflow('yan', { name: '夜里查天气', trigger: { type: 'once' }, nextWakeInMinutes: 30 }, night - HOUR, storage)
  assert.ok(dueLifeWorkflows('yan', night, storage).some(x => x.id === w.id), '工作流夜里到期能跑')
  const msgs = [
    { id: 'u1', role: 'user', content: '在干嘛', at: new Date(night - 6 * HOUR).toISOString() },
    { id: 'a1', role: 'assistant', content: '明天想吃火锅还是烧烤？', at: new Date(night - 5 * HOUR).toISOString() },
  ]
  assert.equal(followupCandidate('yan', msgs, night, storage)?.due, true, '追问夜里照常到期，不顺延到早上')
})

test('夜里查岗真执法：闸开着，模型决定 lock 就上锁', async () => {
  const storage = store()
  configurePulse('assistant-yanweixi', { enabled: true }, storage)
  const gate = autonomyGate('assistant-yanweixi', { now: night, timeZone: TZ, storage })
  assert.equal(gate.allowed, true)
  const good = {
    enabled: true, assistantId: 'assistant-yanweixi', owners: ['assistant-yanweixi'],
    pkg: 'com.fixture.chosen', packages: ['com.fixture.chosen'], label: '测试应用',
    session: 'once', eligible: true, foregroundSince: night - 2 * MIN, lockedUntil: 0,
    hasPin: true, accessibility: true,
  }
  const applied = []
  const runtime = createAutonomousLockRuntime({
    clock: () => night, storage: () => store(), readState: async () => good,
    lastUserAt: () => night - 121 * MIN,
    autonomyGate: () => gate,
    requestDecision: async () => '{"action":"lock","minutes":20,"message":"说了睡觉还刷？"}',
    apply: async spec => { applied.push(spec); return true },
    publish: async () => {},
  })
  await runtime.tick()
  assert.equal(applied.length, 1, '夜里查岗照常上锁')
})

test('总开关关全停；解锁不查闸', async () => {
  const storage = store()
  configurePulse('yan', { enabled: false }, storage)
  const gate = autonomyGate('yan', { now: night, timeZone: TZ, storage })
  assert.equal(gate.allowed, false); assert.equal(gate.reason, 'disabled')
  assert.equal(autonomyDeliveryGate('yan', { now: night, timeZone: TZ, storage }).ok, false)
  let decided = 0
  const rt = createPulseRuntime({
    storage, now: () => night, decide: () => { decided++; return { actions: [] } }, apply: () => true,
  })
  assert.equal(await rt.tick('yan', { timeZone: TZ }, { background: true, force: true }), false)
  assert.equal(decided, 0, '总开关关 force 也不跑')
  rt.stop()
  // 解锁路径不查自主生活闸（晚安解锁无条件、言朔解锁卡不被总开关拦）
  const app = readFileSync(new URL('../src/App.tsx', import.meta.url), 'utf8')
  assert.match(app, /解锁不拦：闸只决定晚安消息发不发，状态推进与解锁无条件/)
  assert.doesNotMatch(app, /quietUntil:pulseQuietUntil/, '追问不再被安静顺延')
  assert.match(app, /excludeRandomWake:true/, '调度夜里排除随机卡不空转')
  assert.match(app, /const randomDueNow=!!randomCardDue&&input\.pulseDue&&!gate\.quiet&&!gate\.capReached/, '夜里随机卡不认领')
  assert.match(app, /checkpointOnly=!!dueCheckpoint&&!randomDueNow/, '纯闹钟回合夜里照常投递不被安静误拦')
  const panel = readFileSync(new URL('../src/PulseControls.tsx', import.meta.url), 'utf8')
  assert.match(panel, /安静时段只管随机醒（默认夜里 23:00–08:00 随机不醒，查岗、晚安、工作流、追问夜里照常/)
  assert.doesNotMatch(panel, /免打扰时段内同样暂停/)
})
