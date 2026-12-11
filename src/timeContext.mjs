// 动态时间上下文（前后端共享的纯函数模块）。
// 需求要点：
//  - 只注入日期、星期、本地时间（HH:mm 24 小时制）与时区，不注入天气、
//    位置、IP、地址或任何地理推断；
//  - 由服务端在每次模型请求前用 new Date() 实时生成，绝不用启动时的旧值；
//  - 时段判断（早晨/上午/下午/晚上/深夜）只是参考，提示词里明确「用户自述
//    补觉、上夜班等情况以实际对话为准」。
// 无网络请求、无副作用，node --test 可直接验证。

export const DEFAULT_TIME_ZONE = 'Asia/Shanghai'


// 校验 IANA 时区名；非法或空值回退到默认时区（Asia/Shanghai UTC+8）。
export function normalizeTimeZone(tz) {
  const raw = String(tz == null ? '' : tz).trim()
  if (!raw) return DEFAULT_TIME_ZONE
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: raw })
    return raw
  } catch {
    return DEFAULT_TIME_ZONE
  }
}

// 时段边界（本地小时）：深夜 23:00–04:59，早晨 05:00–08:59，
// 上午 09:00–11:59，下午 12:00–17:59，晚上 18:00–22:59。
// 上午 9 点明确归为「上午」，不会被当成睡觉时间。
export function partOfDayOf(hour) {
  const h = Number(hour)
  if (!Number.isFinite(h) || h < 0 || h > 23) return '上午'
  if (h >= 23 || h < 5) return '深夜'
  if (h < 9) return '早晨'
  if (h < 12) return '上午'
  if (h < 18) return '下午'
  return '晚上'
}

function timeZoneOffsetMinutes(now, timeZone) {
  const dtf = new Intl.DateTimeFormat('en-US', {
    timeZone,
    year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit',
    hourCycle: 'h23',
  })
  const parts = {}
  for (const p of dtf.formatToParts(now)) parts[p.type] = p.value
  const asUTC = Date.UTC(Number(parts.year), Number(parts.month) - 1, Number(parts.day), Number(parts.hour), Number(parts.minute), Number(parts.second))
  // 与 now 的 UTC 墙钟对齐（忽略毫秒），避免夏令时切换时出现 59:59.9 的偏差。
  const nowUTC = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), now.getUTCHours(), now.getUTCMinutes(), now.getUTCSeconds())
  return Math.round((asUTC - nowUTC) / 60000)
}

function formatUtcOffset(minutes) {
  const sign = minutes < 0 ? '-' : '+'
  const abs = Math.abs(minutes)
  const hh = String(Math.floor(abs / 60)).padStart(2, '0')
  const mm = String(abs % 60).padStart(2, '0')
  return 'UTC' + sign + hh + ':' + mm
}

// 生成结构化时间上下文。now 可注入以便测试固定时刻。
export function buildTimeContext(now, timeZone) {
  const instant = now instanceof Date ? now : new Date(now)
  const tz = normalizeTimeZone(timeZone)
  const dateFmt = new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' })
  const weekdayFmt = new Intl.DateTimeFormat('zh-CN', { timeZone: tz, weekday: 'long' })
  const timeFmt = new Intl.DateTimeFormat('en-US', { timeZone: tz, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
  const date = dateFmt.format(instant) // en-CA 直接给出 YYYY-MM-DD
  const weekday = weekdayFmt.format(instant) // 星期一 … 星期日
  const time = timeFmt.format(instant) // HH:mm
  const hour = Number(time.slice(0, 2))
  return {
    date,
    weekday,
    time,
    hour,
    partOfDay: partOfDayOf(hour),
    timeZone: tz,
    utcOffset: formatUtcOffset(timeZoneOffsetMinutes(instant, tz)),
  }
}

// 独立的时间 system 消息文本。明确：仅供参考、不含位置信息、
// 用户自述作息（补觉/上夜班等）优先于时段推断。
export function timeContextText(ctx) {
  return [
    '【当前时间上下文】当前时间：' + ctx.date + ' ' + ctx.weekday + ' ' + ctx.time + '（' + ctx.partOfDay + '，' + ctx.timeZone + ' ' + ctx.utcOffset + '）',
    '这是本轮请求实时生成的当前时刻基准（24 小时制）。',
    '使用说明：',
    '1. 以上日期与时间就是本轮对话的“现在”，属于当前时刻基准。不要说“我无法知道当前时间”，也不要使用训练数据中的旧日期代替它。',
    '2. 涉及“刚才、过一会儿、今天、明天、昨晚、几点了、上午/下午/晚上”等表达时，必须以上述当前时刻为基准理解和推理；必要时先计算日期跨越与时间先后，再回答。',
    '3. 时间不相关时无需机械报时；但涉及作息、吃饭、上班、睡觉、提醒等时间敏感建议时，应让措辞与当前时段一致。例如上午 9 点通常是活动时间，不应仅因模板习惯催用户睡觉。',
    '4. 若用户在对话中明确说自己在补觉、上夜班或作息与常规时段不符，一律以用户所说的为准，不要机械套用常规作息。',
    '5. 本上下文不包含天气、位置、地址或任何地理推断信息；不要据此虚构天气或地点。',
  ].join('\n')
}

// 把时间上下文作为【独立】的 system 消息放在稳定 system/developer 前缀之后。
// 角色卡 / 系统设定 / 摘要等稳定前缀保持在请求最前方，便于上游 Prompt Cache
// 复用；每分钟变化的时间不能放第 1 条，否则会让整段前缀缓存失效。
// 不修改传入数组，也不替换/覆盖已有 system 消息。
export function injectTimeContext(messages, now, timeZone) {
  const list = Array.isArray(messages) ? messages.slice() : []
  const ctx = buildTimeContext(now, timeZone)
  const dynamic = { role: 'system', content: timeContextText(ctx) }
  let prefixEnd = 0
  while (prefixEnd < list.length && (list[prefixEnd]?.role === 'system' || list[prefixEnd]?.role === 'developer')) prefixEnd += 1
  return [...list.slice(0, prefixEnd), dynamic, ...list.slice(prefixEnd)]
}

// ---------- 历史消息的时间锚点 ----------
// 「现在」由 injectTimeContext 提供；「过去」靠这里：历史消息只发 {role, content}，
// 模型不知道每条旧话是哪天说的，会把三天前的话当成"刚才"。按天在日期变化处
// 插入轻量 system 锚（每锚 ~20 token），全部历史都在今天则零锚、零开销。

function epochDay(dateStr) {
  const [y, m, d] = String(dateStr).split('-').map(Number)
  if (!y || !m || !d) return NaN
  return Math.round(Date.UTC(y, m - 1, d) / 86400000)
}

// 「12月8日（3 天前）」双格式，模型不用自己倒推；跨年自动带年份。
export function humanDayLabel(dateStr, todayStr) {
  const day = epochDay(dateStr)
  const today = epochDay(todayStr)
  if (!Number.isFinite(day) || !Number.isFinite(today)) return ''
  const [y, m, d] = String(dateStr).split('-').map(Number)
  const md = m + '月' + d + '日'
  const label = String(todayStr).slice(0, 4) === String(dateStr).slice(0, 4) ? md : y + '年' + md
  const diff = Math.round(today - day)
  if (diff <= 0) return label
  if (diff === 1) return label + '（昨天）'
  if (diff === 2) return label + '（前天）'
  return label + '（' + diff + ' 天前）'
}

// 按天在日期变化处插入锚。entries: [{ at?: string|Date|number, message }]，
// 返回新数组（不修改入参）；message 原样保留，锚为 {role:'system', content}。
// 无有效 at 的条目跳过（不触发锚）；今天不做锚（当前时间上下文已覆盖"现在"）。
export function insertHistoryDayAnchors(entries, timeZone, now = new Date()) {
  const list = Array.isArray(entries) ? entries : []
  if (!list.length) return []
  const today = buildTimeContext(now, timeZone).date
  const out = []
  let lastDay = ''
  for (const entry of list) {
    const day = entry?.at ? buildTimeContext(entry.at, timeZone).date : ''
    if (day && day !== lastDay) {
      lastDay = day
      const label = humanDayLabel(day, today)
      if (label && day !== today) out.push({ role: 'system', content: '〔以下是 ' + label + ' 的对话〕' })
    }
    out.push(entry.message)
  }
  return out
}
