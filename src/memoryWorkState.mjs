// Markers are opt-in data, not a model's inference from a memory's prose.
// All archive paths use this rule so a housekeeping run cannot close a task.
const OPEN = new Set([
  'unresolved','pending','open','in_progress','ongoing','follow_up','needs_follow_up','unfinished','unfinished_thread','todo',
  '未解决','未解决事项','待跟进','待跟进事项','进行中','待处理','待办','未完成','未完线头',
])
const CLOSED = new Set([
  'resolved','closed','done','complete','completed','finished','已解决','已完成','已结束','已关闭',
])
function label(value) {
  return typeof value === 'string' ? value.normalize('NFKC').trim().toLowerCase()
    .replace(/^[#\[]+|[\]#]+$/gu,'').trim().replace(/[\s-]+/gu,'_') : ''
}
const list=(value)=>Array.isArray(value) ? value : typeof value==='string' ? value.split(/[,，、;；|｜\n]+/u) : []
function markedStatus(value) {
  if (typeof value !== 'string') return []
  return [...value.normalize('NFKC').matchAll(/(?:^|\n)[ ]*(?:状态|进度|事项状态|task status|status)[ ]*:[ ]*([\p{L}_ -]{1,25})(?=\s*[:|·。.!?！？,，;；\n]|\s*$)/giu)]
    .map(m=>m[1])
}
function markedText(value) {
  if (typeof value !== 'string') return []
  const source = value.normalize('NFKC')
  const bracketed = [...source.matchAll(/[\[【]([^\]】\n]{1,36})[\]】]/gu)].map(m=>m[1])
  const prefixed = [...source.matchAll(/(?:^|\n)\s*(?:(?:状态|进度|事项状态|task status|status)\s*:\s*)?([\p{L}_ -]{1,25})\s*(?=[:｜|·\n]|$)/giu)].map(m=>m[1])
  return [...bracketed,...prefixed]
}

export function hasUnresolvedMemoryWork(record) {
  if (!record || typeof record !== 'object') return false
  if(record.ledgerWorkState==='open'||record.ledgerWorkState==='closed')return record.ledgerWorkState==='open'
  const current = record.currentState || {}
  // Canonical state transitions supersede stale categories or titles. A
  // conflicting pair of explicit status fields remains protected (fail closed).
  const states = [current.taskStatus,current.issueStatus,current.resolutionStatus,current.followUpStatus,current.threadStatus,current.status,
    record.taskStatus,record.issueStatus,record.resolutionStatus,record.followUpStatus,record.threadStatus,record.status,
    ...markedStatus(record.title),...markedStatus(record.content)].map(label)
  if (record.unresolved === true || current.unresolved === true || states.some(state=>OPEN.has(state))) return true
  if (states.some(state=>CLOSED.has(state))) return false
  const markers = [...list(record.keywords),...list(record.tags),
    ...markedText(record.title),...markedText(record.content),...markedText(record.summary)].map(label)
  // A contradictory collection of free-form tags is not enough to close an
  // explicitly open task. A sole completion tag can close a legacy category.
  if (markers.some(marker=>OPEN.has(marker))) return true
  if (markers.some(marker=>CLOSED.has(marker))) return false
  return OPEN.has(label(record.category))
}
