import { inMemoryPartition, MEMORY_PARTITION } from './memorySchema.mjs'
export function memorySourceWindow(record, person, conversations, before = 1, after = 1, limit = 6) {
  const sessionId = record.source?.sessionId || record.sourceConversationId
  if ((record.assistantId ?? record.person) !== person || !sessionId) return null
  const partition=Object.fromEntries(Object.entries(MEMORY_PARTITION).map(([key,value])=>[key,record[key] ?? value]))
  const conversation = conversations.find(item => item.id === sessionId && inMemoryPartition(item,partition))
  const ids = new Set([record.source?.startMessageId,record.source?.endMessageId,...(record.sourceMessageIds || [])].filter(Boolean))
  if (!conversation || !ids.size) return null
  const messages = conversation.messages.filter(message=>!message.nonFactual)
  const first = messages.findIndex(message => ids.has(message.id))
  if (first < 0) return null
  let last = first
  for (let i = first + 1; i < messages.length; i++) if (ids.has(messages[i].id)) last = i
  const start = Math.max(0, first - before)
  const end = Math.min(messages.length, last + after + 1)
  const window = messages.slice(start, end)
  const headSize = Math.ceil(limit / 2)
  const excerpts = window.length > limit
    ? [...window.slice(0, headSize), ...window.slice(-(limit - headSize))]
    : window
  return {
    messages: excerpts,
    at: messages[first].at || record.occurredAt,
    moreBefore: start > 0,
    moreAfter: end < messages.length,
    omitted: window.length - excerpts.length,
  }
}

export function relativeMemoryTime(at, now = Date.now()) {
  const elapsed = now - Date.parse(at)
  if (!Number.isFinite(elapsed) || elapsed < 0) return ''
  const days = Math.floor(elapsed / 86400000)
  if (days > 0) return days + ' 天前'
  const hours = Math.floor(elapsed / 3600000)
  return hours > 0 ? hours + ' 小时前' : '一小时内'
}

export function memoryEvidenceMessage(conversations, ref) {
  return conversations.find(session => session.id === ref.sessionId && inMemoryPartition(session))
    ?.messages.find(message => message.id === ref.id && !message.nonFactual) ?? null
}
