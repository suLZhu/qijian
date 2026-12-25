// 夜梦规则：排程/重试/梦境查询/梦记形状。画像 trait 逻辑已随旧管线删除。
export const DREAM_RETRY_MS = 15 * 60000
export const DREAM_MAX_DAILY_ATTEMPTS=48
export function normalizeDreamSchedule(raw) {
  return {
    dreamEnabled:raw?.dreamEnabled!==false,
    dreamTime:typeof raw?.dreamTime==='string'&&/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(raw.dreamTime)?raw.dreamTime:'03:00',
  }
}

/** The user's device clock sets the threshold; do not backfill missed days. */
export function dreamScheduledDay(config, now=Date.now()) {
  const {dreamEnabled,dreamTime}=normalizeDreamSchedule(config)
  if(!dreamEnabled||!Number.isFinite(now))return null
  const d=new Date(now), [hour,minute]=dreamTime.split(':').map(Number)
  if(d.getHours()*60+d.getMinutes()<hour*60+minute)return null
  const pad=n=>String(n).padStart(2,'0')
  return [d.getFullYear(),pad(d.getMonth()+1),pad(d.getDate())].join('-')
}

export function isDreamQuery(text) {
  return /(?:你|助手).{0,8}(?:做梦|梦见|梦到|梦境)|(?:回顾|查看|看看|翻看|说说|讲讲|读一下).{0,10}(?:梦境|梦里|梦到|梦记|梦见)|(?:梦境|做梦|梦里).{0,6}(?:回顾|小记|是什么|有什么|梦到了什么)/u.test(text)
}

export function parseDreamModel(payload) {
  const value = payload?.choices?.[0]?.message?.content ?? payload?.output_text ?? payload?.content ?? payload
  if (Array.isArray(value)) return parseDreamModel(value.map(part=>part?.text || '').join(''))
  if (value && typeof value === 'object') return value
  const text = String(value || '').slice(0,30000)
  const start = text.indexOf('{'), end = text.lastIndexOf('}')
  if (start < 0 || end < start) return null
  try { return JSON.parse(text.slice(start,end+1)) } catch { return null }
}

export function literaryNote(value) {
  // 真做梦后梦记像日记：长度由助手自定，不再截成三句文艺短句。
  // 旧梦（短句版）仍能通过校验、照常保留。
  if (!value || typeof value.monologue !== 'string') return null
  const monologue = value.monologue.trim().slice(0,12000)
  if (monologue.length < 2) return null
  const summary = (typeof value.summary === 'string' && value.summary.trim()
    ? value.summary.trim()
    : (monologue.match(/[^。！？!?\n]+[。！？!?]?/u)?.[0] || monologue).trim()).slice(0,160)
  if (!summary) return null
  const title = typeof value.title === 'string' ? value.title.trim().slice(0,40) : ''
  return {monologue,summary,...(title?{title}:{}),nonFactual:true}
}
