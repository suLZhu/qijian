import test from 'node:test'
import assert from 'node:assert/strict'
import { decideProactiveWake } from '../src/proactiveRules.mjs'

const config = { enabled: 1, allow_chat: 1, quiet_start: 23, quiet_end: 8, interval_hours: 72, daily_wake_limit: 3, daily_token_limit: 1000, mode: 'natural' }
const now = new Date('2026-11-28T02:00:00Z')
const decide = extra => decideProactiveWake({ config, now, timeZone: 'Asia/Shanghai', ...extra })

test('跨夜免打扰按指定时区判断，手动唤醒也遵守', () => {
  assert.equal(decide({ now: new Date('2026-11-28T16:00:00Z'), manual: true }).reason, 'quiet_hours')
  assert.equal(decide({ timeZone: 'America/Los_Angeles', manual: true }).queued, true)
  assert.equal(decide({ manual: true }).queued, true)
})

test('每日数量、未知用量、额度和助手忙碌均阻止自动唤醒', () => {
  const events = Array.from({ length: 3 }, () => ({ created_at: now.toISOString(), status: 'done' }))
  assert.equal(decide({ events }).reason, 'daily_limit')
  assert.equal(decide({ usage: { tokens: 0, unknown: 1 } }).reason, 'usage_unavailable')
  assert.equal(decide({ usage: { tokens: 1000, unknown: 0 } }).reason, 'token_limit')
  assert.equal(decide({ isBusy: () => true }).reason, 'assistant_busy')
})

test('历史待处理事件和超过两天的冷却期不能遗漏', () => {
  const old = new Date(now.getTime() - 60 * 3600000).toISOString()
  assert.equal(decide({ events: [{ created_at: old, status: 'pending' }] }).reason, 'pending_exists')
  assert.equal(decide({ events: [{ created_at: old, status: 'done' }] }).reason, 'cooldown')
  assert.equal(decide({ events: [{ created_at: old, status: 'done' }], manual: true }).queued, true)
})

test('自主消息提示与沉默判断可由本地和服务端共用', async () => {
  const { proactivePrompt, isProactiveSilence } = await import('../src/proactivePrompt.mjs')
  assert.match(proactivePrompt('小晏', ''), /没有用户在和你说话/)
  assert.match(proactivePrompt('小晏', '读书'), /读书/)
  assert.equal(isProactiveSilence('沉默'), true)
  assert.equal(isProactiveSilence('[错误] 请求失败'), true)
  assert.equal(isProactiveSilence('你今天忙不忙？'), false)
})

// ---------- 自适应节流 / 未回复上限 / 生活节律问候 ----------
test('自适应节流：用户离开越久，唤醒间隔越长，封顶 72h', async () => {
  const { adaptiveCooldownHours } = await import('../src/proactiveRules.mjs')
  assert.equal(adaptiveCooldownHours(12, null), 12)
  assert.equal(adaptiveCooldownHours(12, 10), 12)
  assert.equal(adaptiveCooldownHours(12, 48), 24)
  assert.equal(adaptiveCooldownHours(12, 100), 48)
  assert.equal(adaptiveCooldownHours(12, 300), 72)
  assert.equal(adaptiveCooldownHours(80, 300), 72)
})

test('互动越少冷却越长：60h 前互动过时不再触发，从未互动按基础节奏', () => {
  const base = { config: { ...config, interval_hours: 24 }, now, timeZone: 'Asia/Shanghai' }
  // 60 小时没互动 → scale 2 → 冷却 48h < 60h，可以唤醒
  assert.equal(decideProactiveWake({ ...base, lastInteractionAt: new Date(now.getTime() - 60 * 3600000).toISOString() }).queued, true)
  // 20 小时前刚互动过（且有对应主动事件）→ 冷却 24h > 20h，等待
  const twentyHoursAgo = new Date(now.getTime() - 20 * 3600000).toISOString()
  assert.equal(decideProactiveWake({ ...base, lastInteractionAt: twentyHoursAgo, events: [{ created_at: twentyHoursAgo, status: 'done' }] }).reason, 'cooldown')
  // 不知道上次互动时间 → 按基础冷却 24h，事件在 60h 前 → 可唤醒
  assert.equal(decideProactiveWake({ ...base }).queued, true)
})

test('未回复上限：连续 N 条主动消息未获回应就先安静，用户回话后恢复', () => {
  const base = { config: { ...config, interval_hours: 2 }, now, timeZone: 'Asia/Shanghai', events: [{ created_at: new Date(now.getTime() - 10 * 3600000).toISOString(), status: 'done' }] }
  const cfg4 = { ...base, config: { ...base.config, max_unanswered_times: 4 } }
  assert.equal(decideProactiveWake({ ...cfg4, unanswered: 4 }).reason, 'unanswered_limit')
  assert.equal(decideProactiveWake({ ...cfg4, unanswered: 3 }).queued, true)
  // 0 = 不限制
  assert.equal(decideProactiveWake({ ...cfg4, config: { ...cfg4.config, max_unanswered_times: 0 }, unanswered: 9 }).queued, true)
  // 手动唤醒不受未回复上限约束
  assert.equal(decideProactiveWake({ ...cfg4, unanswered: 9, manual: true }).queued, true)
})

test('早安问候：免打扰结束后的第一个小时且今天没说过话，绕过冷却', () => {
  // quiet_end=8（上海 8 点 = 0 点 UTC）
  const morning = new Date('2026-11-27T23:30:00Z') // 上海 11-28 07:30？不对——用 00:10 UTC 对齐 8 点
  const at8 = new Date('2026-11-28T00:10:00Z') // 上海 8:10
  const stale = new Date(now.getTime() - 100 * 3600000).toISOString()
  const decision = decideProactiveWake({ config: { ...config, interval_hours: 72 }, now: at8, timeZone: 'Asia/Shanghai', events: [{ created_at: stale, status: 'done' }] })
  assert.equal(decision.queued, true)
  assert.equal(decision.greeting, 'morning')
  // 今天已经主动过 → 不再问候，走冷却
  const usedToday = [{ created_at: at8.toISOString(), status: 'done' }]
  const again = decideProactiveWake({ config: { ...config, interval_hours: 72 }, now: new Date('2026-11-28T00:40:00Z'), timeZone: 'Asia/Shanghai', events: usedToday })
  assert.equal(again.reason, 'cooldown')
  void morning
})

test('晚安问候：入睡前一小时且最近 12 小时没主动过', () => {
  // quiet_start=23 → 晚安窗口 22 点（上海 22 点 = 14 点 UTC）
  const at22 = new Date('2026-11-28T14:10:00Z')
  const stale = new Date(new Date(at22).getTime() - 100 * 3600000).toISOString()
  const decision = decideProactiveWake({ config: { ...config, interval_hours: 72 }, now: at22, timeZone: 'Asia/Shanghai', events: [{ created_at: stale, status: 'done' }] })
  assert.equal(decision.queued, true)
  assert.equal(decision.greeting, 'night')
  // 最近 12 小时内主动过 → 不晚安，走冷却
  const recent = new Date(new Date(at22).getTime() - 6 * 3600000).toISOString()
  const again = decideProactiveWake({ config: { ...config, interval_hours: 72 }, now: at22, timeZone: 'Asia/Shanghai', events: [{ created_at: recent, status: 'done' }] })
  assert.equal(again.reason, 'cooldown')
})
