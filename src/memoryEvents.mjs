// 221 G3：事件关联进展追踪（消费侧）。
//
// 数据模型：记忆/摘要记录可挂事件——record.event = {id, title,
// status:'open'|'done', node:{at, text, kind:'start'|'progress'|'done'}}；
// 只有归属没有节点的记录用 record.eventId 挂到同一事件（摘要挂事件）。
// 线程由记录派生，不单独建表：同 event.id 的节点按时间排成时间线，
// 最新节点即最新进展；任一节点 kind:'done' 或 status:'done' 且为最新
// 显式状态时事件为已完成，否则进行中。
import { canRecallMemory} from './memoryPrivacy.mjs'
import { eligibleForRecall } from './memoryActivity.mjs'
import { isSensitiveMemory } from './memoryFactKind.mjs'
import { asksExplicitRecall } from './explicitRecall.mjs'

const trim = x => typeof x === 'string'? x.trim(): ''
const validTime = x => { const t = Date.parse(x || ''); return Number.isFinite(t)? t: 0}

export function deriveEventThreads(rows, { person} = {}) {
const threads = new Map()
for (const row of Array.isArray(rows)? rows: []) {
// supersede 只退役事实本身，事件节点是时间线证据，保留不丢；
// 删除/撤回/虚构仍排除。
if (!row || row.deletedAt || row.nonFactual || row.factState === 'retracted') continue
if (person && row.person!== person) continue
const event = row.event && typeof row.event === 'object'? row.event: null
const id = trim(event?.id) || trim(row.eventId)
if (!id) continue
let thread = threads.get(id)
if (!thread) {
thread = { id, title: trim(event?.title) || trim(row.title) || id, status: 'open', nodes: [], recordIds: []}
threads.set(id, thread)
}
if (trim(event?.title)) thread.title = trim(event.title)
thread.recordIds.push(row.id)
const nodeRows = Array.isArray(event?.nodes) && event.nodes.length ? event.nodes
: event?.node && typeof event.node === 'object' ? [event.node] : []
for (const node of nodeRows) {
if (!node || !trim(node.text)) continue
thread.nodes.push({
at: validTime(node.at)? new Date(validTime(node.at)).toISOString()
: (row.occurredAt || row.createdAt || ''),
text: trim(node.text), kind: trim(node.kind) || 'progress',
status: node.status === 'done' || node.kind === 'done' ? 'done'
: node.status === 'open' ? 'open' : event.status === 'done'? 'done': 'open', recordId: row.id,
...(row.supersededBy || row.factState === 'superseded' ? { superseded: true } : {}),
})
}
}
const out = [...threads.values()].filter(thread => thread.nodes.length)
for (const thread of out) {
thread.nodes.sort((a, b) => validTime(a.at) - validTime(b.at) || Number(!!a.superseded) - Number(!!b.superseded))
// superseded 节点保留在时间线，但状态/最新进展以未退役节点为准。
thread.latest = [...thread.nodes].reverse().find(node => !node.superseded) || thread.nodes.at(-1)
thread.startedAt = thread.nodes[0].at
thread.updatedAt = thread.latest.at
thread.status = thread.latest.kind === 'done' || thread.latest.status === 'done'? 'done': 'open'
}
// 进行中的在前，各自按最新进展倒序。
return out.sort((a, b) => (a.status === b.status
? validTime(b.updatedAt) - validTime(a.updatedAt)
: a.status === 'open'? -1: 1))
}

const HISTORY_ASK = /(?:过程|时间线|之前|后来|进展到|怎么发展|回顾|一路|从头)/u
function queryTerms(query) {
const text = String(query || '').toLowerCase()
const words = text.match(/[\p{L}\p{N}]+/gu) || []
return [...new Set(words.flatMap(word => {
if (word.length < 2) return []
if (!/[\u3400-\u9fff]/u.test(word) || word.length <= 3) return [word]
return Array.from({ length: Math.min(32, word.length - 1)}, (_, i) => word.slice(i, i + 2))
}))]
}

// 提起事件时注入：最新进展优先；明确问过程/时间线时再附时间线节点。
// 只注入标题与本轮话题命中的事件（至多 2 个），私密记录走 canRecallMemory。
// 资格与事实召回同口径：joke/hypothesis/candidate/rejected/sensitive/
// superseded/过期 mood 一律不以「最新进展」注入（deriveEventThreads
// 本身保留时间线给展示层，注入侧单独过滤）。
// 统一注入冷却：同一事件刚注入过且没明确问旧事时不连轮重复；
// 事件在注入后有新节点（updatedAt 晚于注入时刻）不挡。
export function eventProgressSelection(rows, person, query, { privacyContext, sessionId, maxThreads = 2, cooldownMap = null, now = Date.now(), cooldownWindowMs = 2 * 3600000 } = {}) {
const text = String(query || '')
if (text.length < 2) return { context: '', ids: [] }
const terms = queryTerms(text)
if (!terms.length) return { context: '', ids: [] }
const visible = (Array.isArray(rows)? rows: []).filter(row =>
canRecallMemory(row, person, privacyContext, sessionId) &&
eligibleForRecall(row, now) && !isSensitiveMemory(row))
const explicitAsk = asksExplicitRecall(text)
const cooling = thread => {
if (!cooldownMap || explicitAsk) return false
const at = Number(cooldownMap['event:' + thread.id]) || 0
if (!at || at > now || now - at >= cooldownWindowMs) return false
return !(validTime(thread.updatedAt) > at)
}
const matched = deriveEventThreads(visible, { person})
.map(thread => {
const title = thread.title.toLowerCase()
const hits = terms.filter(term => title.includes(term)).length
return { thread, hits}
})
.filter(item => item.hits > 0 && !cooling(item.thread))
.sort((a, b) => b.hits - a.hits || validTime(b.thread.updatedAt) - validTime(a.thread.updatedAt))
.slice(0, maxThreads)
if (!matched.length) return { context: '', ids: [] }
const wantTimeline = HISTORY_ASK.test(text)
const lines = matched.map(({ thread}) => {
const head = '· ' + thread.title + '（' + (thread.status === 'done'? '已完成': '进行中') +
'）最新进展（' + String(thread.latest.at).slice(0, 10) + '）：' + thread.latest.text.slice(0, 220)
if (!wantTimeline || thread.nodes.length < 2) return head
const timeline = thread.nodes.slice(-6)
.map(node => ' - ' + String(node.at).slice(0, 10) + ' ' + node.text.slice(0, 140)).join('\n')
return head + '\n 时间线：\n' + timeline
})
return { context: '\n' + lines.join('\n'), ids: matched.map(({ thread }) => 'event:' + thread.id) }
}
export function eventProgressContext(rows, person, query, options = {}) {
return eventProgressSelection(rows, person, query, options).context
}

// 221 整合：中期摘要 days.events 只读合并进事件列表（不写库、不重复）。
// 与已有节点正文相同/互含的跳过；标题命中已有事件的挂为该事件节点；
// 其余按事件文本自成一条（同文跨天只留最早一条）。
const foldEventText = text => trim(text).normalize('NFKC').toLowerCase().replace(/[。！？.!?\s]+$/u, '')
export function mergeMidTermEvents(threads, days) {
const out = (Array.isArray(threads) ? threads : []).map(thread => ({
...thread, nodes: [...thread.nodes], recordIds: [...thread.recordIds],
}))
const seen = new Set()
for (const thread of out) for (const node of thread.nodes) seen.add(foldEventText(node.text))
const sortedDays = [...(Array.isArray(days) ? days : [])].sort((a, b) => String(a?.date).localeCompare(String(b?.date)))
for (const day of sortedDays) {
for (const [index, event] of (Array.isArray(day?.events) ? day.events : []).entries()) {
const text = trim(event?.text)
const folded = foldEventText(text)
if (!folded || seen.has(folded)) continue
if ([...seen].some(prior => prior.length >= 6 && (prior.includes(folded) || folded.includes(prior)))) continue
seen.add(folded)
const at = validTime(event?.at) ? new Date(validTime(event.at)).toISOString() : (day.date ? day.date + 'T12:00:00+08:00' : '')
const node = { at, text, kind: 'progress', status: 'open', recordId: 'midterm:' + day.date + ':' + index, source: 'midterm' }
const host = out.find(thread => {
const title = foldEventText(thread.title)
return title.length >= 2 && (folded.includes(title) || title.includes(folded))
})
// 中期摘要是回顾材料：挂到已完成事件上只算回顾，不新增 progress 节点把
// 事件重开；真有新同类事项应另建事件（新 event.id），不复活旧线程。
if (host && host.status === 'done') continue
if (host) { host.nodes.push(node); host.recordIds.push(node.recordId) }
else out.push({ id: 'midterm:' + folded, title: text.slice(0, 60), status: 'open', nodes: [node], recordIds: [node.recordId] })
}
}
for (const thread of out) {
thread.nodes.sort((a, b) => validTime(a.at) - validTime(b.at) || Number(!!a.superseded) - Number(!!b.superseded))
thread.latest = [...thread.nodes].reverse().find(node => !node.superseded) || thread.nodes.at(-1)
thread.startedAt = thread.nodes[0].at
thread.updatedAt = thread.latest.at
thread.status = thread.latest.kind === 'done' || thread.latest.status === 'done' ? 'done' : 'open'
}
return out.sort((a, b) => (a.status === b.status
? validTime(b.updatedAt) - validTime(a.updatedAt)
: a.status === 'open' ? -1 : 1))
}
