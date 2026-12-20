// 滚动中期记忆（221 G1，清单 22 扩围）：按助手存、不按窗口，私聊与群聊
// 共用同一份。分层：近 24 小时详细事件摘要（detail）+ 最近 3 天每日重点
// （highlights）固定注入动态尾，7 天事件索引（events）供召回检索。
// 摘要带来源日期/消息 ID 可看原文；顾惟手动纠正的字段标记 manual，
// 整理轮更新时不覆盖。数据小（7 天封顶），同步存 localStorage 供注入直读。
export const MID_TERM_KEY = 'ai-home.midTermMemory.'
export const MID_TERM_DAYS = 7
export const MID_TERM_BUDGET_TOKENS = 900

const DAY = 86400000
const clip = (text, limit) => { const v = String(text || '').replace(/\s+/gu, ' ').trim(); return v.length > limit? v.slice(0, limit) + '…': v}
const isDateKey = value => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value)

// 与 chatTurnTokens.estimateTokenText 同口径：UTF-8 字节 / 4。
export const estimateMidTermTokens = text => Math.ceil(new TextEncoder().encode(String(text || '')).length / 4)

const dayFormatters = new Map()
export function midTermDayKey(at, timeZone) {
const date = new Date(at)
if (Number.isNaN(date.getTime())) return ''
try {
let formatter = dayFormatters.get(timeZone || '')
if (!formatter) {
formatter = new Intl.DateTimeFormat('en-CA', { timeZone: timeZone || undefined, year: 'numeric', month: '2-digit', day: '2-digit'})
dayFormatters.set(timeZone || '', formatter)
}
const parts = formatter.formatToParts(date)
const get = type => parts.find(part => part.type === type)?.value || ''
return get('year') + '-' + get('month') + '-' + get('day')
} catch { return date.toISOString().slice(0, 10)}
}

export function shiftDayKey(dayKey, delta) {
const at = Date.parse(dayKey + 'T12:00:00Z')
return Number.isFinite(at)? new Date(at + delta * DAY).toISOString().slice(0, 10): ''
}

function defaultStorage() { try { return globalThis.localStorage} catch { return null}}
const storageKey = person => MID_TERM_KEY + encodeURIComponent(String(person || ''))

const cleanRefs = refs => (Array.isArray(refs)? refs: [])
.filter(ref => ref && typeof ref.sessionId === 'string' && ref.sessionId && typeof ref.messageId === 'string' && ref.messageId)
.map(ref => ({ sessionId: ref.sessionId.slice(0, 300), messageId: ref.messageId.slice(0, 300),
...(isDateKey(ref.date)? { date: ref.date}: {}),
...(ref.role === 'user' || ref.role === 'assistant'? { role: ref.role}: {})}))
.filter((ref, index, list) => list.findIndex(other => other.sessionId === ref.sessionId && other.messageId === ref.messageId) === index)
.slice(0, 40)

export function normalizeMidTermDay(raw, date) {
if (!raw || typeof raw!== 'object' ||!isDateKey(date)) return null
const highlights = (Array.isArray(raw.highlights)? raw.highlights: [])
.map(item => clip(item, 160)).filter(Boolean).slice(0, 6)
const events = (Array.isArray(raw.events)? raw.events: [])
.filter(item => item && clip(item.text, 200))
.map(item => ({ text: clip(item.text, 200),
...(typeof item.at === 'string' && Number.isFinite(Date.parse(item.at))? { at: item.at}: {}),
sourceRefs: cleanRefs(item.sourceRefs)}))
.slice(0, 12)
return {
date,
detail: clip(raw.detail, 1600),
highlights,
events,
sourceRefs: cleanRefs(raw.sourceRefs),
manual: { detail: raw.manual?.detail === true, highlights: raw.manual?.highlights === true},
...(Number.isFinite(raw.manualEditedAt)? { manualEditedAt: raw.manualEditedAt}: {}),
updatedAt: Number.isFinite(raw.updatedAt)? raw.updatedAt: 0,
}
}

export function normalizeMidTermState(raw) {
const value = raw && typeof raw === 'object'? raw: {}
const days = {}
if (value.days && typeof value.days === 'object') {
for (const [date, day] of Object.entries(value.days)) {
const normalized = normalizeMidTermDay(day, date)
if (normalized && (normalized.detail || normalized.highlights.length || normalized.events.length)) days[date] = normalized
}
}
return {
version: 1,
cursor: Number.isFinite(value.cursor)? value.cursor: 0,
bootstrapped: value.bootstrapped === true,
lastRunAt: Number.isFinite(value.lastRunAt)? value.lastRunAt: 0,
nextAttemptAt: Number.isFinite(value.nextAttemptAt)? value.nextAttemptAt: 0,
lastCheckAt: Number.isFinite(value.lastCheckAt)? value.lastCheckAt: 0,
emptyStreak: Number.isFinite(value.emptyStreak)? Math.max(0, Math.trunc(value.emptyStreak)): 0,
lastStatus: typeof value.lastStatus === 'string'? value.lastStatus.slice(0, 40): '',
lastError: typeof value.lastError === 'string'? value.lastError.slice(0, 200): '',
lastSuccessAt: Number.isFinite(value.lastSuccessAt)? value.lastSuccessAt: 0,
days,
}
}

export function readMidTermState(person, storage = defaultStorage()) {
try {
const raw = storage?.getItem(storageKey(person))
return normalizeMidTermState(raw? JSON.parse(raw): null)
} catch { return normalizeMidTermState(null)}
}

export function writeMidTermState(person, state, storage = defaultStorage()) {
const normalized = normalizeMidTermState(state)
try { storage?.setItem(storageKey(person), JSON.stringify(normalized))} catch { /* 写不进时下轮重试，不丢旧摘要由调用方保证 */}
return normalized
}

// 只保留最近 7 天（含今天）；更早的滚动出窗，不再注入/索引。
export function pruneMidTermDays(state, now = Date.now(), timeZone) {
const today = midTermDayKey(now, timeZone)
const floor = shiftDayKey(today, -(MID_TERM_DAYS - 1))
const days = {}
for (const [date, day] of Object.entries(state.days || {})) if (date >= floor && date <= today) days[date] = day
return {...state, days}
}

// 整理轮产出的单日更新落盘：manual 字段不被覆盖，events/sourceRefs 合并去重。
export function applyMidTermDayUpdate(state, update, now = Date.now()) {
const incoming = normalizeMidTermDay(update, update?.date)
if (!incoming) return state
const existing = state.days?.[incoming.date]
const merged = {
...incoming,
detail: existing?.manual.detail? existing.detail: (incoming.detail || existing?.detail || ''),
highlights: existing?.manual.highlights? existing.highlights
: (incoming.highlights.length? incoming.highlights: existing?.highlights || []),
events: incoming.events.length? incoming.events: existing?.events || [],
sourceRefs: cleanRefs([...(existing?.sourceRefs || []),...incoming.sourceRefs]),
manual: existing?.manual || incoming.manual,
...(existing?.manualEditedAt? { manualEditedAt: existing.manualEditedAt}: {}),
updatedAt: now,
}
return {...state, days: {...(state.days || {}), [incoming.date]: merged}}
}

// 顾惟纠正：改了哪个字段哪个字段标 manual，之后整理轮不再覆盖它。
export function correctMidTermDay(person, date, patch, { now = Date.now(), storage} = {}) {
if (!person ||!isDateKey(date)) return null
const state = readMidTermState(person, storage)
const existing = state.days[date] || normalizeMidTermDay({}, date)
const next = {...existing, manual: {...existing.manual}, manualEditedAt: now, updatedAt: now}
if (typeof patch?.detail === 'string') { next.detail = clip(patch.detail, 1600); next.manual.detail = true}
if (Array.isArray(patch?.highlights)) {
next.highlights = patch.highlights.map(item => clip(item, 160)).filter(Boolean).slice(0, 6)
next.manual.highlights = true
}
if (patch?.restoreAuto === true) { next.manual = { detail: false, highlights: false}; delete next.manualEditedAt}
const saved = writeMidTermState(person, {...state, days: {...state.days, [date]: next}}, storage)
return saved.days[date] || null
}

export function listMidTermDays(person, { now = Date.now(), timeZone, storage, days = MID_TERM_DAYS} = {}) {
const state = pruneMidTermDays(readMidTermState(person, storage), now, timeZone)
const today = midTermDayKey(now, timeZone)
const floor = shiftDayKey(today, -(days - 1))
return Object.values(state.days).filter(day => day.date >= floor).sort((a, b) => a.date.localeCompare(b.date))
}

// 7 天事件索引：供召回（G2/G3）按关键词取事件与来源，不整段注入。
export function midTermEventIndex(person, options = {}) {
return listMidTermDays(person, options).flatMap(day =>
day.events.map(event => ({ date: day.date, text: event.text,...(event.at? { at: event.at}: {}), sourceRefs: event.sourceRefs})))
}

export function searchMidTermIndex(person, query, { limit = 6,...options} = {}) {
const terms = String(query || '').toLowerCase().split(/[\s，。！？、；：,.!?;:]+/u).filter(term => term.length >= 2)
if (!terms.length) return []
return midTermEventIndex(person, options)
.map(event => ({ event, score: terms.reduce((sum, term) => sum + (event.text.toLowerCase().includes(term)? term.length: 0), 0)}))
.filter(row => row.score > 0)
.sort((a, b) => b.score - a.score || b.event.date.localeCompare(a.event.date))
.slice(0, Math.max(1, limit))
.map(row => row.event)
}

function fitLines(lines, budgetTokens) {
const kept = []
let used = 0
for (const line of lines) {
const cost = estimateMidTermTokens(line) + 1
if (used + cost > budgetTokens) {
// 单行超预算时截断该行而不是整段丢弃，保住最新重点的开头。
const room = budgetTokens - used
if (room > 40 &&!kept.length) kept.push(line.slice(0, Math.max(40, room)) + '…')
break
}
kept.push(line); used += cost
}
return kept
}

// 固定注入文本（动态尾）：近 24 小时详细 + 最近 3 天每日重点。
// 内容只随整理轮更新而变、按天稳定；总 token 不超 budgetTokens。
const foldPhrase = text => String(text || '').normalize('NFKC').toLowerCase().replace(/[。！？.!?\s]+$/u, '').trim()
export function buildMidTermContext(person, { now = Date.now(), timeZone, storage, budgetTokens = MID_TERM_BUDGET_TOKENS, blockedPhrases = []} = {}) {
const blocked = (Array.isArray(blockedPhrases)? blockedPhrases: []).map(foldPhrase).filter(phrase => phrase.length >= 5)
const cleanLine = line => !blocked.some(phrase => foldPhrase(line).includes(phrase))
const days = listMidTermDays(person, { now, timeZone, storage})
if (!days.length) return ''
const today = midTermDayKey(now, timeZone)
const yesterday = shiftDayKey(today, -1)
const detailDays = days.filter(day => day.date === today || day.date === yesterday)
const highlightFloor = shiftDayKey(today, -2)
const highlightDays = days.filter(day => day.date >= highlightFloor && day.highlights.length)
if (!detailDays.some(day => day.detail && cleanLine(day.detail)) &&!highlightDays.some(day => day.highlights.some(cleanLine))) return ''

const header = '【中期记忆：最近几天的滚动摘要，背景参考；他当下说的话优先，摘要可能滞后于刚聊的内容；只是背景，不要主动复述摘要里的事，除非与当前话题相关】'
const budget = Math.max(120, budgetTokens) - estimateMidTermTokens(header) - 8
const detailBudget = Math.floor(budget * 0.55)
const detailLines = detailDays.filter(day => day.detail && cleanLine(day.detail))
.map(day => (day.date === today? '今天': '昨天') + '（' + day.date + '）：' + day.detail)
// 详细段优先保今天：从新到旧装预算，展示仍按日期升序。
const keptDetail = fitLines([...detailLines].reverse(), detailBudget).reverse()
const highlightLines = highlightDays.map(day => ({date: day.date, items: day.highlights.filter(cleanLine)}))
.filter(day => day.items.length).map(day => day.date + '：' + day.items.join('；'))
const keptHighlights = fitLines([...highlightLines].reverse(), budget - detailBudget).reverse()

const parts = [header]
if (keptHighlights.length) parts.push('最近三天重点：\n' + keptHighlights.join('\n'))
if (keptDetail.length) parts.push('近24小时详细：\n' + keptDetail.join('\n'))
const text = parts.join('\n')
return estimateMidTermTokens(text) <= budgetTokens? text: fitLines(text.split('\n'), budgetTokens).join('\n')
}
