import assert from 'node:assert/strict'
import test from 'node:test'
import { readFileSync } from 'node:fs'
import * as C from '../src/memoryCore.mjs'
import {
  autonomyGate, configurePulse, createPulseRuntime, pulseDeliveryCapBlocked,
  readPulse, PULSE_STORAGE_PREFIX,
} from '../src/autonomyPulse.mjs'
import { ensureRandomWakeCard } from '../src/autonomyLife.mjs'

const MIN = 60_000
const store = () => {
  const entries = new Map()
  return { getItem: k => entries.get(k) ?? null, setItem: (k, v) => entries.set(k, String(v)) }
}
const seed = (storage, id, patch) =>
  storage.setItem(PULSE_STORAGE_PREFIX + encodeURIComponent(id), JSON.stringify({ ...readPulse(id, storage), ...patch }))
const noon = Date.parse('2026-12-26T12:00:00+08:00')

// 模拟 App apply 投递闸：runtime 预占后按 pulseDeliveryCapBlocked 复检
async function runRandom({ cap, used }) {
  const storage = store()
  configurePulse('A', { enabled: true, quietStart: '00:00', quietEnd: '00:00', dailyMessageCap: cap }, storage)
  ensureRandomWakeCard('A', { now: noon - MIN, storage, legacyNextAt: noon, legacyEnabled: true, random: () => 0 })
  seed(storage, 'A', { day: '2026-12-26', counts: { status: 0, game: 0, message: used, call: 0 } })
  let delivered = 0
  const rt = createPulseRuntime({
    storage, now: () => noon, random: () => 0,
    decide: () => ({ actions: [{ type: 'message', text: '想你了' }] }),
    apply: action => {
      const gate = autonomyGate('A', { now: noon, timeZone: 'Asia/Shanghai', storage })
      if (!gate.allowed || gate.quiet || pulseDeliveryCapBlocked(gate, action.type)) return false
      delivered++; return true
    },
  })
  const ok = await rt.tick('A', { timeZone: 'Asia/Shanghai' }, { background: true, pulseDue: true })
  rt.stop()
  return { ok, delivered, counts: readPulse('A', storage).counts.message, storage }
}

test('咪咪销账1 每日上限差一：上限1发得出、上限2第二条发得出、真超发仍拦', async () => {
  const one = await runRandom({ cap: 1, used: 0 })
  assert.equal(one.delivered, 1, '上限1第一条发得出')
  assert.equal(one.counts, 1, '只记一份')
  const second = await runRandom({ cap: 2, used: 1 })
  assert.equal(second.delivered, 1, '上限2已发1，第二条（预占后恰达上限）发得出')
  assert.equal(second.counts, 2)
  // 已撞顶：随机醒不打模型、不投递，账不涨
  const capped = await runRandom({ cap: 2, used: 2 })
  assert.equal(capped.delivered, 0); assert.equal(capped.counts, 2)
  // 上限0：一条不发
  const zero = await runRandom({ cap: 0, used: 0 })
  assert.equal(zero.delivered, 0); assert.equal(zero.counts, 0)
  // 口径单测：message 认预占（==cap 放行、>cap 拦），其余动作没预占按 capReached
  const gate = (usedToday, cap) => ({ usedToday, cap, capReached: usedToday >= cap })
  assert.equal(pulseDeliveryCapBlocked(gate(2, 2), 'message'), false)
  assert.equal(pulseDeliveryCapBlocked(gate(3, 2), 'message'), true, '真超发拦')
  assert.equal(pulseDeliveryCapBlocked(gate(0, 0), 'message'), true)
  assert.equal(pulseDeliveryCapBlocked(gate(2, 2), 'call'), true, 'call 没预占 message 账不借道')
  assert.equal(pulseDeliveryCapBlocked(gate(2, 2), 'status'), true)
  assert.equal(pulseDeliveryCapBlocked(gate(1, 2), 'status'), false)
  // 撞顶后工作流/追问/查岗的闸仍开（allowed 只认总开关）
  const g = autonomyGate('A', { now: noon, timeZone: 'Asia/Shanghai', storage: capped.storage })
  assert.equal(g.allowed, true); assert.equal(g.capReached, true); assert.equal(g.randomAllowed, false)
  // 接线：apply 用认预占口径，群聊发送仍 capReached（没预占不超发）
  const app = readFileSync(new URL('../src/App.tsx', import.meta.url), 'utf8')
  assert.match(app, /pulseDeliveryCapBlocked\(applyGate,action\.type\)/)
  assert.match(app, /fromRandom&&\(gate\.capReached\|\|gate\.quiet\)/)
})

test('咪咪销账2 检索归一化缓存：重复查快、改行失效、数字/L3/无关不回归', () => {
  const old = Date.now() - 3 * 24 * 60 * MIN
  const records = Array.from({ length: 6000 }, (_, i) => ({
    id: 'r' + i, text: `第${i}条记忆 材料盖章 订单号${40000 + i} 今天聊了天气和晚饭安排`,
    summary: '摘要' + i, level: 'L1', state: 'current', hits: 0, createdAtMs: old,
  }))
  records.push({ id: 'num', text: '订单号48291 已确认', level: 'L1', state: 'current', hits: 0, createdAtMs: old })
  records.push({ id: 'near', text: '订单号1482910 和 48292', level: 'L1', state: 'current', hits: 0, createdAtMs: old })
  records.push({ id: 'full', text: '验证码７３１８８', level: 'L1', state: 'current', hits: 0, createdAtMs: old })
  records.push({ id: 'sec', text: '[私密] 紫水晶钥匙藏在抽屉', level: 'L1', state: 'current', hits: 0, createdAtMs: old })
  const state = { records, unresolved: [], threads: [], notes: [], tombstones: [], surfaced: {}, rejected: [] }

  const t0 = performance.now(); C.searchRecords(state, { query: '材料盖章' }); const cold = performance.now() - t0
  const t1 = performance.now(); C.searchRecords(state, { query: '材料盖章' }); const warm = performance.now() - t1
  assert.ok(warm < cold / 2, `热缓存明显快于冷查 cold=${cold.toFixed(1)}ms warm=${warm.toFixed(1)}ms`)
  assert.ok(warm < 100, `6000条单段热查 <100ms，实际 ${warm.toFixed(1)}ms`)

  // 数字精确/全角/L3/无关
  assert.deepEqual(C.searchRecords(state, { query: '48291' }).map(x => x.id), ['num'])
  assert.deepEqual(C.searchRecords(state, { query: '73188' }).map(x => x.id), ['full'])
  assert.equal(C.searchRecords(state, { query: '紫水晶钥匙' }).some(x => x.id === 'sec'), false, 'L3 不外漏')
  assert.equal(C.searchRecords(state, { query: '火星基地种土豆' }).length, 0, '无关不乱塞')

  // 改行失效：同一行对象改成私密标记，下一次归一化立刻升 L3 并剥标记
  records[0].text = '[私密] 改过的紫水晶秘密'
  const after = C.normalizeMemoryState(state)
  assert.equal(after.records[0].level, 'L3'); assert.equal(after.records[0].text, '改过的紫水晶秘密')
  assert.equal(C.searchRecords(state, { query: '紫水晶秘密' }).some(x => x.id === 'r0'), false)
  // 改回普通也失效重算，不粘 L3
  records[0].text = '普通的一条材料记录'
  assert.equal(C.normalizeMemoryState(state).records[0].level, 'L1')

  // 副本隔离：调用方改返回行不污染缓存
  const a = C.normalizeMemoryState(state)
  a.records[1].hits = 99; a.records[1].level = 'L3'; a.records[1].text = '被改掉'
  const b = C.normalizeMemoryState(state)
  assert.equal(b.records[1].hits, 0); assert.equal(b.records[1].level, 'L1')
  assert.match(b.records[1].text, /材料盖章/)

  // 异形旧行（未知字段带私密等级）不走缓存、每次深扫仍升 L3
  const legacy = { records: [{ id: 'x', text: '旧形状一条', visibility: 'private' }], unresolved: [], threads: [], notes: [], tombstones: [], surfaced: {}, rejected: [] }
  assert.equal(C.normalizeMemoryState(legacy).records[0].level, 'L3')
  assert.equal(C.normalizeMemoryState(legacy).records[0].level, 'L3')
})
