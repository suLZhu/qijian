import { buildTimeContext } from './timeContext.mjs'

// Pure decisions shared by the server and the future local scheduler. The caller
// provides persisted events, reported usage, and a live busy check.
export function isQuietHour(config, now = new Date(), timeZone) {
  const hour = buildTimeContext(now, timeZone).hour
  return config.quiet_start === config.quiet_end ? false
    : config.quiet_start < config.quiet_end
      ? hour >= config.quiet_start && hour < config.quiet_end
      : hour >= config.quiet_start || hour < config.quiet_end
}

// Ember 式心跳节流：用户离开越久，唤醒间隔越长，封顶 72h——
// 「你不理她的时间越长，她更新状态的时间间隔也越长」，控制无人时的 token 成本。
export const HEARTBEAT_MAX_INTERVAL_HOURS = 72
export function adaptiveCooldownHours(baseHours, idleHours = null) {
  const base = Math.max(1, Number(baseHours) || 1)
  if (!Number.isFinite(idleHours) || idleHours == null || idleHours < 0) return base
  // ≤1 天按基础节奏；1–3 天 ×2；3–7 天 ×4；更久 ×6，封顶 72h。
  const scale = idleHours <= 24 ? 1 : idleHours <= 72 ? 2 : idleHours <= 168 ? 4 : 6
  return Math.min(base * scale, HEARTBEAT_MAX_INTERVAL_HOURS)
}

// 从「运行记录 + 主动事件」推算互动信号：最近一次用户真实互动的时间，
// 以及其后连续未获回应的主动消息条数。服务端（agent_runs/proactive_events 表）
// 与本地模式（localStorage 的 agentRuns/proactiveEvents）共用同一份计算，
// 保证自适应节流与未回复上限在两条运行线上行为一致。
// runs: [{createdAt|created_at, source}]，events: [{created_at}]，均可乱序。
export function interactionSignal(runs = [], events = []) {
  const toMs = value => { const t = new Date(value ?? '').getTime(); return Number.isFinite(t) ? t : 0 }
  let lastInteraction = 0
  for (const run of Array.isArray(runs) ? runs : []) {
    if (run?.source === 'proactive' || run?.source === 'memory') continue
    lastInteraction = Math.max(lastInteraction, toMs(run.createdAt ?? run.created_at))
  }
  const eventTimes = (Array.isArray(events) ? events : [])
    .map(event => toMs(event?.created_at)).filter(Boolean).sort((a, b) => b - a)
  let unanswered = 0
  for (const time of eventTimes) {
    // 从未互动时 lastInteraction=0，所有事件都算"未回应"——对着空气说话最该停下。
    if (time > lastInteraction) unanswered++
    else break
  }
  return { lastInteractionAt: lastInteraction ? new Date(lastInteraction).toISOString() : null, unanswered }
}

// 唤醒事件 reason 的唯一出处：服务端与本地共用，避免文案分叉。
export function proactiveWakeReason({ manual = false, greeting = null, unanswered = 0 } = {}) {
  const base = '定时心跳：检查是否有真实进展、值得分享的发现或待办事项'
  if (manual) return '用户手动测试唤醒'
  if (greeting === 'morning') return '早安问候：新的一天刚开始，可以自然地打个招呼或关心一句'
  if (greeting === 'night') return '晚安问候：一天将尽，可以道个晚安或聊聊今天'
  if (unanswered > 0) return base + '（注意：已连续 ' + unanswered + ' 次主动消息未获回应，这次语气放轻、更简短，若没有真正值得说的内容可以简短自然些）'
  return base
}

export function decideProactiveWake({ config, now = new Date(), timeZone, manual = false, events = [], usage = { tokens: 0, unknown: 0 }, isBusy = () => false, lastInteractionAt = null, unanswered = 0 }) {
  if (!config.enabled) return { queued: false, reason: 'disabled' }
  if (!config.allow_chat) return { queued: false, reason: 'chat_not_allowed' }
  if (isQuietHour(config, now, timeZone)) return { queued: false, reason: 'quiet_hours' }
  const today = buildTimeContext(now, timeZone).date
  const used = events.filter(event => buildTimeContext(new Date(event.created_at), timeZone).date === today).length
  if (used >= config.daily_wake_limit) return { queued: false, reason: 'daily_limit', used, limit: config.daily_wake_limit }
  if (usage.unknown) return { queued: false, reason: 'usage_unavailable' }
  if (usage.tokens >= config.daily_token_limit) return { queued: false, reason: 'token_limit', used: usage.tokens, limit: config.daily_token_limit }
  if (!manual && isBusy()) return { queued: false, reason: 'assistant_busy' }
  if (events.some(event => event.status === 'pending')) return { queued: false, reason: 'pending_exists' }
  // 未回复上限（astrbot 式）：连续 N 条主动消息都没得到回应就先停下，
  // 等用户开口再恢复；0 = 不限制。放在问候之前——被忽略时先安静。
  const maxUnanswered = Number(config.max_unanswered_times ?? 4)
  if (!manual && Number.isFinite(maxUnanswered) && maxUnanswered > 0 && unanswered >= maxUnanswered) {
    return { queued: false, reason: 'unanswered_limit', unanswered }
  }
  const last = events.reduce((latest, event) => Math.max(latest, new Date(event.created_at).getTime() || 0), 0)
  const hour = buildTimeContext(now, timeZone).hour
  // 生活节律问候（绕过冷却，但仍受静音时段/每日限额/忙碌/待办约束）：
  // 早安 = 免打扰结束后的第一个小时，且今天还没主动说过话；
  // 晚安 = 入睡前最后一个小时（quiet_start 的前一小时），且最近 12 小时没有主动过。
  if (!manual && used === 0 && config.quiet_start !== config.quiet_end && hour === config.quiet_end) {
    return { queued: true, greeting: 'morning' }
  }
  const nightHour = (config.quiet_start + 23) % 24
  const lastAgeHours = last ? (now.getTime() - last) / 3600000 : Infinity
  if (!manual && config.quiet_start !== config.quiet_end && hour === nightHour && lastAgeHours >= 12) {
    return { queued: true, greeting: 'night' }
  }
  const minHours = config.mode === 'quiet' ? Math.max(24, config.interval_hours)
    : config.mode === 'lively' ? Math.max(2, Math.floor(config.interval_hours / 2)) : config.interval_hours
  const idleHours = lastInteractionAt ? (now.getTime() - new Date(lastInteractionAt).getTime()) / 3600000 : null
  const effectiveHours = adaptiveCooldownHours(minHours, idleHours)
  if (!manual && last && now.getTime() - last < effectiveHours * 3600000) return { queued: false, reason: 'cooldown', interval: effectiveHours }
  return { queued: true }
}
