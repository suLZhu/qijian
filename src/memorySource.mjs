export function memorySourceWindow(record, person, conversations, before = 1, after = 1, limit = 6) {
  if (record.person !== person || !record.sourceConversationId) return null
  const conversation = conversations.find(item => item.id === record.sourceConversationId)
  const ids = new Set(record.sourceMessageIds || [])
  if (!conversation || !ids.size) return null
  const messages = conversation.messages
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
