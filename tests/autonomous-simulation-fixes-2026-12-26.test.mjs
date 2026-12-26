import assert from 'node:assert/strict'
import test from 'node:test'
import { readFileSync } from 'node:fs'
import * as C from '../src/memoryCore.mjs'
import {
  autonomyGate, configurePulse, createPulseRuntime, pulseNextWakeAt,
  quietRetryStaggerMs, readPulse, PULSE_STORAGE_PREFIX,
} from '../src/autonomyPulse.mjs'
import { ensureRandomWakeCard, followupCandidate, nextWakeAt } from '../src/autonomyLife.mjs'

const MIN = 60_000, HOUR = 60 * MIN
const store = () => {
  const entries = new Map()
  return { getItem: k => entries.get(k) ?? null, setItem: (k, v) => entries.set(k, String(v)) }
}
const seed = (storage, id, patch) =>
  storage.setItem(PULSE_STORAGE_PREFIX + encodeURIComponent(id), JSON.stringify({ ...readPulse(id, storage), ...patch }))

test('模拟销账1 自主回合短段查旧事：没记未解决也想得起，无关不塞、L3不外漏', () => {
  let s = C.blankMemoryState()
  const old = Date.now() - 3 * 24 * HOUR
  s = C.appendRecord(s, { text: '周五交材料给王老师，还差最后一页盖章', at: old }).state
  s = C.appendRecord(s, { text: '哈尔滨冰雕很好看', at: old }).state
  s = C.appendRecord(s, { text: '材料盖章的私密安排不要外传', at: old, level: 'L3' }).state
  // 长提示词整段查（旧病）：分数稀释，浮现不了
  const longPrompt = '你自己的生活工作流「提醒盖章」到点了。你的步骤：1. 提醒他周五材料盖章。' +
    '自由活动不规定你逛什么、玩什么、回几个字，只记得调用工具；结束前决定需不需要下一次主动唤醒。'.repeat(6)
  assert.equal(C.surfaceRecords(s, { query: longPrompt }).surfaced.length, 0, '旧病复现：长提示词查不到')
  // 短段分别查：工作流名/理由/步骤各一段
  const r = C.surfaceRecords(s, { queries: ['提醒盖章', '周五材料盖章', '提醒他交材料'] })
  assert.ok(r.surfaced.some(h => h.text.includes('王老师')), '自主醒来想得起材料盖章')
  assert.equal(r.surfaced.some(h => h.text.includes('冰雕')), false, '无关旧事不乱塞')
  assert.equal(r.surfaced.some(h => h.level === 'L3'), false, 'L3不外漏')
  // 冷却只记一次：紧接着再查不重复浮现
  assert.equal(C.surfaceRecords(r.state, { queries: ['周五材料盖章'] }).surfaced.length, 0)
  // 接线：三个入口都传 surfaceQueries
  const app = readFileSync(new URL('../src/App.tsx', import.meta.url), 'utf8')
  assert.match(app, /surfaceQueries:\[wf\.name,wf\.nextWakeReason/)
  assert.match(app, /surfaceQueries:routines\.flatMap/)
  assert.match(app, /surfaceQueries:dueCheckpoint/)
})

test('模拟销账2 安静时段默认夜里开，早上补跑两人错开', () => {
  const storage = store()
  const night = Date.parse('2026-12-26T02:00:00+08:00')
  configurePulse('yan', { enabled: true }, storage)
  configurePulse('shuo', { enabled: true }, storage)
  const g1 = autonomyGate('yan', { now: night, timeZone: 'Asia/Shanghai', storage })
  const g2 = autonomyGate('shuo', { now: night, timeZone: 'Asia/Shanghai', storage })
  assert.equal(g1.quiet, true, '没设过夜里也安静'); assert.equal(g1.allowed, true, '安静只管随机醒，查岗照常')
  assert.notEqual(g1.quietRetryAt, g2.quietRetryAt, '两人不在同一分钟一起醒')
  const eight = Date.parse('2026-12-26T08:00:00+08:00')
  for (const g of [g1, g2]) assert.ok(g.quietRetryAt >= eight && g.quietRetryAt < eight + 25 * MIN)
  // 确定性：同一天反复算不变（不反复重排原生闹钟）
  assert.equal(autonomyGate('yan', { now: night, timeZone: 'Asia/Shanghai', storage }).quietRetryAt, g1.quietRetryAt)
  assert.ok(quietRetryStaggerMs('yan', eight) < 25 * MIN)
  // 明确关过的不强开
  configurePulse('yan', { quietStart: '00:00', quietEnd: '00:00' }, storage)
  assert.equal(autonomyGate('yan', { now: night, timeZone: 'Asia/Shanghai', storage }).allowed, true)
  // 文案与实际对齐（面板按真实安静时段拼，不无条件写夜里不醒）
  const panel = readFileSync(new URL('../src/WorkflowPanel.tsx', import.meta.url), 'utf8')
  assert.match(panel, /安静时段：已关，夜里照常醒/)
  assert.doesNotMatch(panel, /夜里安静时段：不醒/)
})

test('模拟销账3 每日账只记一份，撞顶只停随机消息', async () => {
  const storage = store()
  const noon = Date.parse('2026-12-26T12:00:00+08:00')
  configurePulse('A', { enabled: true, quietStart: '00:00', quietEnd: '00:00', dailyMessageCap: 2 }, storage)
  ensureRandomWakeCard('A', { now: noon - MIN, storage, legacyNextAt: noon, legacyEnabled: true, random: () => 0 })
  seed(storage, 'A', { day: '2026-12-26', counts: { status: 0, game: 0, message: 0, call: 0 } })
  let applied = 0
  const rt = createPulseRuntime({
    storage, now: () => noon, random: () => 0,
    decide: () => ({ actions: [{ type: 'message', text: '想你了' }] }),
    apply: () => { applied++; return true },
  })
  assert.equal(await rt.tick('A', { timeZone: 'Asia/Shanghai' }, { background: true, pulseDue: true }), true)
  assert.equal(applied, 1)
  assert.equal(readPulse('A', storage).counts.message, 1, '发1条只记1份')
  // 撞顶：随机醒不打模型，闸对工作流/追问/查岗仍开
  seed(storage, 'A', { day: '2026-12-26', counts: { status: 0, game: 0, message: 2, call: 0 } })
  const gate = autonomyGate('A', { now: noon, timeZone: 'Asia/Shanghai', storage })
  assert.equal(gate.allowed, true, '撞顶不连带停工作流追问查岗')
  assert.equal(gate.capReached, true); assert.equal(gate.randomAllowed, false)
  let decided = 0
  const rt2 = createPulseRuntime({
    storage, now: () => noon, random: () => 0,
    decide: () => { decided++; return { actions: [] } }, apply: () => true,
  })
  assert.equal(await rt2.tick('A', { timeZone: 'Asia/Shanghai' }, { background: true, pulseDue: true }), false)
  assert.equal(decided, 0, '撞顶随机醒不打模型白烧')
  // 随机醒排到明天，不占今天
  const next = pulseNextWakeAt('A', { now: noon, timeZone: 'Asia/Shanghai', storage })
  assert.ok(next >= Date.parse('2026-12-27T00:00:00+08:00'))
  rt.stop(); rt2.stop()
  // 投递后不记第二份（接线）
  const app = readFileSync(new URL('../src/App.tsx', import.meta.url), 'utf8')
  assert.match(app, /recordAutonomySent\(target,\{countDaily:false\}\)/)
})

test('模拟销账4 追问问句上下文只出现一遍', () => {
  const storage = store(), now = Date.now()
  const msgs = [
    { id: 'u1', role: 'user', content: '在干嘛', at: new Date(now - 6 * HOUR).toISOString() },
    { id: 'a1', role: 'assistant', content: '今晚想吃火锅还是烧烤？', at: new Date(now - 5 * HOUR).toISOString() },
  ]
  const c = followupCandidate('a', msgs, now, storage)
  assert.ok(c?.due)
  const payload = JSON.stringify({ question: c.question, context: c.context })
  assert.equal(payload.split('今晚想吃火锅还是烧烤？').length - 1, 1, '问句只出现一遍')
  assert.ok(c.context.some(m => m.content === '在干嘛'), '上下文其余还在')
})

test('复扫P1 撞顶调度不空转、随机回合群聊不绕上限', () => {
  const storage = store()
  const noon = Date.parse('2026-12-26T12:00:00+08:00')
  configurePulse('A', { enabled: true, quietStart: '00:00', quietEnd: '00:00', dailyMessageCap: 0 }, storage)
  ensureRandomWakeCard('A', { now: noon - MIN, storage, legacyNextAt: noon - 1000, legacyEnabled: true, random: () => 0 })
  assert.ok(nextWakeAt('A', noon, storage, 'Asia/Shanghai') <= noon, '随机卡时刻在过去')
  assert.equal(nextWakeAt('A', noon, storage, 'Asia/Shanghai', { excludeRandomWake: true }), 0, '撞顶排除随机卡后无到期，不空转')
  const app = readFileSync(new URL('../src/App.tsx', import.meta.url), 'utf8')
  assert.match(app, /excludeRandomWake:gate0\.capReached\|\|gate0\.quiet/)
  assert.match(app, /excludeRandomWake:gate\.capReached\|\|gate\.quiet/)
  assert.match(app, /fromRandom&&\(gate\.capReached\|\|gate\.quiet\)/)
})
