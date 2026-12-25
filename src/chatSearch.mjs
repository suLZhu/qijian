// 界面搜历史：顾惟自己翻旧话。私聊全量（所有助手所有窗口）+ 群聊 +
// 糖罐里他的收藏，一次扫完不静默少搜；结果带 conversationId+messageId
// 锚点跳回原处。纯函数，调用方喂内存里已有的全量数据（与历史索引
// 同一全量假设），大库形状下线性扫描、命中即截断返回上限并明示总数。

const MAX_HITS = 100

function snippet(text, terms) {
  const flat = String(text || '').replace(/\s+/g, ' ').trim()
  const lower = flat.toLowerCase()
  let at = -1
  for (const term of terms) {
    const index = lower.indexOf(term)
    if (index >= 0 && (at < 0 || index < at)) at = index
  }
  if (at < 0) return flat.slice(0, 90)
  const start = Math.max(0, at - 28)
  return (start > 0 ? '…' : '') + flat.slice(start, start + 96) +
    (start + 96 < flat.length ? '…' : '')
}

export function searchChatHistory({
  conversationsByAssistant = {},
  assistants = [],
  groupMessages = [],
  groupConversationId = '',
  favorites = [],
  query = '',
  limit = MAX_HITS,
} = {}) {
  const terms = String(query || '').trim().toLowerCase().split(/\s+/).filter(Boolean)
  if (!terms.length) return { hits: [], total: 0, truncated: false }
  const cap = Math.max(1, Math.min(MAX_HITS, Number(limit) || MAX_HITS))
  const hits = []
  let total = 0
  const matches = text => {
    const lower = String(text || '').toLowerCase()
    return terms.every(term => lower.includes(term))
  }
  const push = hit => {
    total++
    if (hits.length < cap) hits.push(hit)
  }
  const nameOf = id => assistants.find(row => row?.id === id)?.name || id

  for (const [assistantId, conversations] of Object.entries(conversationsByAssistant || {})) {
    if (!Array.isArray(conversations)) continue
    for (const conversation of conversations) {
      if (!conversation || !Array.isArray(conversation.messages)) continue
      for (const message of conversation.messages) {
        if (!message?.id || typeof message.content !== 'string') continue
        const text = message.quote?.text && matches(message.content + ' ' + message.quote.text)
          ? message.content : message.content
        if (!matches(text) && !(message.quote?.text && matches(message.quote.text))) continue
        push({
          kind: 'private',
          assistantId,
          assistantName: nameOf(assistantId),
          conversationId: conversation.id,
          conversationTitle: conversation.title || '未命名对话',
          messageId: message.id,
          authorName: message.role === 'user' ? '我' : nameOf(assistantId),
          at: message.at || '',
          snippet: snippet(matches(message.content) ? message.content : message.quote.text, terms),
        })
      }
    }
  }
  for (const row of Array.isArray(groupMessages) ? groupMessages : []) {
    if (!row?.id || typeof row.text !== 'string') continue
    if (!matches(row.text) && !(row.quote?.text && matches(row.quote.text))) continue
    push({
      kind: 'group',
      assistantId: row.authorId || '',
      assistantName: row.authorName || '',
      conversationId: groupConversationId,
      conversationTitle: '三人群聊',
      messageId: row.id,
      authorName: row.authorId === null ? '我' : (row.authorName || '助手'),
      at: row.at || '',
      snippet: snippet(matches(row.text) ? row.text : row.quote.text, terms),
    })
  }
  for (const card of Array.isArray(favorites) ? favorites : []) {
    if (!card?.id || typeof card.source !== 'string') continue
    if (!matches(card.source) && !matches(card.title || '')) continue
    push({
      kind: 'favorite',
      favoriteId: card.id,
      favoriteKind: card.kind,
      assistantId: card.anchor?.assistantId || '',
      assistantName: card.authorName || '',
      conversationId: card.anchor?.conversationId || '',
      conversationTitle: card.anchor?.source === 'group' ? '三人群聊' : '收藏',
      messageId: card.anchor?.messageId || '',
      source: card.anchor?.source,
      authorName: card.authorName || '收藏',
      at: card.savedAt ? new Date(card.savedAt).toISOString() : '',
      snippet: snippet(matches(card.source) ? card.source : card.title, terms),
    })
  }
  hits.sort((a, b) => String(b.at).localeCompare(String(a.at)))
  return { hits, total, truncated: total > hits.length }
}
