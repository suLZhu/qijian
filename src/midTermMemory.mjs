// 滚动中期记忆（221 G1，清单 22 扩围）：按助手存、不按窗口，私聊与群聊
// 共用同一份。分层：近 24 小时详细事件摘要（detail）+ 最近 3 天每日重点
// （highlights）固定注入动态尾，7 天事件索引（events）供召回检索。
// 摘要带来源日期/消息 ID 可看原文；顾惟手动纠正的字段标记 manual，
// 整理轮更新时不覆盖。数据小（7 天封顶），同步存 localStorage 供注入直读。
import { sanitizeBackgroundItem, sanitizeBackgroundText } from './backgroundOutput.mjs'
import { injectionEvidenceCooling, recallQueryTerms, asksExplicitRecall, isGenericTimeAsk } from './explicitRecall.mjs'
import { parseStoredJson, preserveCorruptRaw } from './corruptBackup.mjs'
import { assertNoLeftoverRestoreJournal } from './restoreWriteGate.mjs'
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
// A timestamp alone cannot represent multiple chat messages at a batch boundary.
cursorKeys: [...new Set((Array.isArray(value.cursorKeys)?value.cursorKeys:[]).filter(key=>typeof key==='string'))],
bootstrapped: value.bootstrapped === true,
lastRunAt: Number.isFinite(value.lastRunAt)? value.lastRunAt: 0,
nextAttemptAt: Number.isFinite(value.nextAttemptAt)? value.nextAttemptAt: 0,
lastCheckAt: Number.isFinite(value.lastCheckAt)? value.lastCheckAt: 0,
emptyStreak: Number.isFinite(value.emptyStreak)? Math.max(0, Math.trunc(value.emptyStreak)): 0,
incompleteStreak: Number.isFinite(value.incompleteStreak)? Math.max(0, Math.trunc(value.incompleteStreak)): 0,
backlog: value.backlog === true,
missingDates: (Array.isArray(value.missingDates)? value.missingDates: []).filter(isDateKey).slice(0, 7),
lastStatus: typeof value.lastStatus === 'string'? value.lastStatus.slice(0, 40): '',
lastError: typeof value.lastError === 'string'? value.lastError.slice(0, 200): '',
lastSuccessAt: Number.isFinite(value.lastSuccessAt)? value.lastSuccessAt: 0,
days,
}
}

export function readMidTermState(person, storage = defaultStorage()) {
const key = storageKey(person)
let raw = null
try { raw = storage?.getItem(key) } catch { raw = null }
const parsed = parseStoredJson(raw, v => v && typeof v === 'object' && !Array.isArray(v))
if (parsed.status === 'corrupt') {
  // 状态损坏不当空覆盖：原文隔离保留，corrupt 标记供面板明示；
  // writeMidTermState 写新状态前原文仍在 .corrupt-backup 可人工恢复。
  preserveCorruptRaw(storage, key, raw)
  return { ...normalizeMidTermState(null), corrupt: true }
}
return normalizeMidTermState(parsed.value)
}

export function writeMidTermState(person, state, storage = defaultStorage()) {
assertNoLeftoverRestoreJournal(storage, '中期记忆写入')
const normalized = normalizeMidTermState(state)
const key = storageKey(person)
try {
  // 现行值已损坏时先隔离原文再写，绝不静默吞掉损坏原件。
  const raw = storage?.getItem(key)
  if (parseStoredJson(raw, v => v && typeof v === 'object' && !Array.isArray(v)).status === 'corrupt')
    { const backupKey=preserveCorruptRaw(storage,key,raw); if(storage?.getItem(backupKey)==null)throw Error('损坏原文无法保留') }
  if(!storage)throw Error('记忆存储不可用')
  const encoded=JSON.stringify(normalized)
  storage.setItem(key,encoded)
  if(storage.getItem(key)!==encoded)throw Error('中期摘要回读校验失败')
} catch(error) { throw Error('中期摘要保存失败：'+String(error?.message||error)) }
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
// 错误摘要可更正：模型显式给空 detail/highlights/events 表示清空该字段
// （更正旧错），不再无条件保留旧值；字段缺失才保留。manual 纠正仍优先。
const merged = {
...incoming,
detail: existing?.manual.detail? existing.detail
: (update.detailProvided? incoming.detail: (incoming.detail || existing?.detail || '')),
highlights: existing?.manual.highlights? existing.highlights
: (update.highlightsProvided? incoming.highlights
: (incoming.highlights.length? incoming.highlights: existing?.highlights || [])),
events: update.eventsProvided? incoming.events
: (incoming.events.length? incoming.events: existing?.events || []),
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
// 旧值按句剔除 + 敏感句剔除：含被撤回短语的那一句删掉，同日其他事保留，
// 不再整天 detail 连带全删（改述旧值仍靠更正通道/召回新值，见整理指令）。
function cleanSummaryText(text, blocked) {
const sentences = String(text || '').match(/[^。！？；;\n]+[。！？；;]?/gu) || []
const kept = sentences.filter(sentence => !blocked.some(phrase => foldPhrase(sentence).includes(phrase)))
return sanitizeBackgroundText(kept.join('')).text
}
function fitLine(line, budgetTokens) {
if (estimateMidTermTokens(line) <= budgetTokens) return line
// 头尾保留：长日摘要关键句常在尾部（护照放进抽屉），只截头会把
// 显式问的那件事截没；头 60% + 尾 40%。
let lo = 0, hi = line.length
while (lo < hi) {
const mid = Math.ceil((lo + hi) / 2)
const head = Math.floor(mid * 0.6), tail = mid - head
if (estimateMidTermTokens(line.slice(0, head) + '…' + line.slice(line.length - tail)) <= budgetTokens) lo = mid
else hi = mid - 1
}
if (lo <= 8) return ''
const head = Math.floor(lo * 0.6), tail = lo - head
return line.slice(0, head) + '…' + line.slice(line.length - tail)
}
export function buildMidTermSelection(person, { now = Date.now(), timeZone, storage, budgetTokens: budgetArg = MID_TERM_BUDGET_TOKENS, blockedPhrases = [], cooldownMap = null, query = '', cooldownWindowMs = 2 * 3600000} = {}) {
// 明确问昨天/前天/最近聊了什么时扩预算：900 token 里昨天 detail 只
// 分到约四成详细份额、长日摘要被截得只剩开头，正是「昨天想不起来」
// 的一环；显式问是他主动要，预算给到 1500（群聊传 600 时同样扩）。
const explicitTimeAsk = asksExplicitRecall(query) || isGenericTimeAsk(query)
const budgetTokens = explicitTimeAsk ? Math.max(budgetArg, 1500) : budgetArg
const blocked = (Array.isArray(blockedPhrases)? blockedPhrases: []).map(foldPhrase).filter(phrase => phrase.length >= 5)
const days = listMidTermDays(person, { now, timeZone, storage})
if (!days.length) return { context: '', ids: [] }
const today = midTermDayKey(now, timeZone)
const yesterday = shiftDayKey(today, -1)
// 证据线冷却（P1-10 中期路）：昨天/前天摘要刚随口注入过、10 分钟后
// 他问「耳机找到了吗」话题真命中那天摘要时不能 2 小时硬挡——证据+
// 问句豁免，证据提及只挡紧邻一轮，无证据 ambient 才吃满窗口。
// 今天 detail 是当下上下文常驻，明确问昨天/最近豁免全部。
const GENERIC_TERMS = new Set(['今天','昨天','明天','什么','怎么','时候','真的','觉得','知道','东西','一下','我们','你们','这个','那个','没有','有没','聊了','说了','早上','晚上','最近','找到','事情','记得'])
// R5：与召回路同一滑窗 bigram 口径（recallQueryTerms）。旧的非重叠
// 二字切分把「问一下耳机找到了吗」切成 问一/下耳/机找/到了，无一
// 命中昨天摘要，判 ambient 被 2 小时硬挡——问法错位半格就漏。
const queryTerms = recallQueryTerms(query).filter(term => !GENERIC_TERMS.has(term))
const dayText = date => {
const day = days.find(row => row.date === date)
return day ? [day.detail, ...day.highlights, ...day.events.map(e => e.text)].join('\n').toLowerCase() : ''
}
const cooling = date => {
if (!cooldownMap || date === today) return false
const text = dayText(date)
const evidence = queryTerms.some(term => text.includes(term))
return injectionEvidenceCooling({ at: cooldownMap['midterm:' + person + ':' + date],
  now, query, evidence, ambientWindowMs: cooldownWindowMs })
}
const detailOf = date => {
const day = days.find(row => row.date === date)
return day? cleanSummaryText(day.detail, blocked): ''
}
const todayDetail = detailOf(today), yesterdayDetail = cooling(yesterday) ? '' : detailOf(yesterday)
const day2 = shiftDayKey(today, -2)
const day2Detail = (/前天/u.test(String(query || '')) || isGenericTimeAsk(query)) && !cooling(day2)
  ? detailOf(day2) : ''
const highlightFloor = shiftDayKey(today, -2)
const highlightDays = days.filter(day => day.date >= highlightFloor && !cooling(day.date))
.map(day => ({ date: day.date, items: day.highlights
.map(item => blocked.some(phrase => foldPhrase(item).includes(phrase))? '': sanitizeBackgroundItem(item))
.filter(Boolean)}))
.filter(day => day.items.length)
// 七天事件索引接通：三天重点窗外（4-7 天前）的事件，话题命中才注入
// 相关条目（不再是生产零调用的死索引）；无关不塞、敏感/旧值同过滤。
// 泛 bigram（今天/什么/找到…）不算话题命中，按命中词数+新近排序，
// 不再取最旧 3 条（P1-13）。
const indexHits = queryTerms.length ? days
  // 前天（highlightFloor 当天）highlights 为空时事件也要补位——旧版
  // 只看三天窗外的事件，前天只剩 detail（不注入）+空 highlights，
  // 前天的事在中期层整段消失（2026-12-23 实验复现）。
  .filter(day => (day.date < highlightFloor ||
    (day.date === highlightFloor && !day.highlights.length)) && !cooling(day.date))
  .flatMap(day => day.events.map(event => ({ date: day.date, text: sanitizeBackgroundItem(event.text) })))
  .filter(row => row.text && !blocked.some(phrase => foldPhrase(row.text).includes(phrase)))
  .map(row => ({ ...row, score: queryTerms.filter(term => row.text.toLowerCase().includes(term)).length }))
  .filter(row => row.score > 0)
  .sort((a, b) => b.score - a.score || b.date.localeCompare(a.date))
  .slice(0, 3) : []
if (!todayDetail && !yesterdayDetail && !day2Detail && !highlightDays.length && !indexHits.length) return { context: '', ids: [] }

const header = '【中期记忆：最近几天的滚动摘要，背景参考；他当下说的话优先，摘要可能滞后于刚聊的内容；他明确问起昨天/最近的事时可以依据摘要回答，没问到不要主动复述】'
// 段标签（最近三天重点/近24小时详细）也吃预算，一并扣除——否则
// 总量超支时 fitLines 从尾部截，正好把预留的索引行截掉。
const budget = Math.max(120, budgetTokens) - estimateMidTermTokens(header) -
  estimateMidTermTokens('最近三天重点：近24小时详细：') - 12
// 七天索引预算预留（P1-13）：话题命中的索引行先留份额（至多四成），
// 重点+详细只能花剩下的，不再拼在最后被 fitLines 截掉却照记冷却。
const indexLabel = '七天事件索引（话题相关）：'
const indexLines = []
if (indexHits.length) {
const reserve = Math.min(Math.floor(budget * 0.4),
  estimateMidTermTokens(indexLabel) + 1 +
  indexHits.reduce((n, row) => n + estimateMidTermTokens(row.date + '：' + row.text) + 1, 0))
let room = reserve - estimateMidTermTokens(indexLabel) - 1
for (const row of indexHits) {
if (room < 8) break
const line = fitLine(row.date + '：' + row.text, room)
if (line) { indexLines.push({ date: row.date, line }); room -= estimateMidTermTokens(line) + 1 }
}
}
const indexReserve = indexLines.length
  ? estimateMidTermTokens(indexLabel) + 1 + indexLines.reduce((n, row) => n + estimateMidTermTokens(row.line) + 1, 0)
  : 0
const detailBudget = Math.floor((budget - indexReserve) * 0.55)
// 昨天保底：今天 detail 再长也给昨天留至少四成详细预算（截断昨天原文
// 而不是整段丢弃），昨天是「记不住最近」的主战场。
const detailLines = []
const day2Line = day2Detail
  ? fitLine('前天（' + day2 + '）：' + day2Detail, Math.max(60, Math.floor(detailBudget * 0.34))) : ''
const detailRoom = detailBudget - (day2Line ? estimateMidTermTokens(day2Line) + 1 : 0)
if (todayDetail && yesterdayDetail) {
const yesterdayLine = fitLine('昨天（' + yesterday + '）：' + yesterdayDetail, Math.max(40, Math.floor(detailRoom * 0.45)))
const todayLine = fitLine('今天（' + today + '）：' + todayDetail, Math.max(40, detailRoom - estimateMidTermTokens(yesterdayLine)))
if (yesterdayLine) detailLines.push(yesterdayLine)
if (todayLine) detailLines.push(todayLine)
} else if (yesterdayDetail) {
const line = fitLine('昨天（' + yesterday + '）：' + yesterdayDetail, detailRoom)
if (line) detailLines.push(line)
} else if (todayDetail) {
const line = fitLine('今天（' + today + '）：' + todayDetail, detailRoom)
if (line) detailLines.push(line)
}
if (day2Line) detailLines.unshift(day2Line)
// 重点同样保昨天：先装昨天行，再装今天/前天，展示按日期升序。
const highlightBudget = budget - indexReserve - detailBudget
const highlightLines = new Map()
let highlightUsed = 0
const order = [yesterday, today, shiftDayKey(today, -2)]
for (const date of order) {
const day = highlightDays.find(row => row.date === date)
if (!day) continue
const room = highlightBudget - highlightUsed
if (room < 24) break
const line = fitLine(day.date + '：' + day.items.join('；'), date === yesterday? Math.max(32, Math.floor(highlightBudget * 0.45)): room)
if (line) { highlightLines.set(date, line); highlightUsed += estimateMidTermTokens(line) + 1 }
}
const keptHighlights = [...highlightLines.entries()].sort((a, b) => a[0].localeCompare(b[0])).map(([, line]) => line)

const parts = [header]
if (keptHighlights.length) parts.push('最近三天重点：\n' + keptHighlights.join('\n'))
if (detailLines.length) parts.push('近24小时详细：\n' + detailLines.join('\n'))
if (indexLines.length) parts.push(indexLabel + '\n' + indexLines.map(row => row.line).join('\n'))
const text = parts.join('\n')
const context = estimateMidTermTokens(text) <= budgetTokens? text: fitLines(text.split('\n'), budgetTokens).join('\n')
// ids 只记最终文本里真出现的日期（P1-13）：被预算截掉的行不记账
// 冷却，面板也不会显「已注入」而模型没看见。
const includedDates = new Set([
...[...highlightLines.entries()].filter(([, line]) => context.includes(line)).map(([date]) => date),
...indexLines.filter(row => context.includes(row.line)).map(row => row.date),
...(detailLines.some(line => line.startsWith('今天') && context.includes(line)) ? [today] : []),
...(detailLines.some(line => line.startsWith('昨天') && context.includes(line)) ? [yesterday] : []),
...(detailLines.some(line => line.startsWith('前天') && context.includes(line)) ? [day2] : []),
])
return { context, ids: [...includedDates].map(date => 'midterm:' + person + ':' + date) }
}
export function buildMidTermContext(person, options = {}) {
return buildMidTermSelection(person, options).context
}
