// 界面搜历史：顾惟自己翻旧话。私聊全量（所有助手所有窗口）+ 群聊 +
// 糖罐里他的收藏，一次扫完不静默少搜；结果带 conversationId+messageId
// 锚点跳回原处。纯函数，调用方喂内存里已有的全量数据（与历史索引
// 同一全量假设），大库形状下线性扫描、命中即截断返回上限并明示总数。
// L3/私密口径与收藏/引用一致：私密消息、私密会话、私密收藏不进
// 普通搜索结果，引用快照标了 private 也不拿来命中。
import { isPrivateMemory } from './memoryPrivacy.mjs'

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
  // 界面明示「先显示最近 N 条」：命中再多也只留最近 cap 条，
  // 不是先扫到的 cap 条（旧实现大库里最新命中会被截断挤掉）。
  const push = hit => {
    total++
    if (hits.length < cap) { hits.push(hit); return }
    let oldest = 0
    for (let i = 1; i < hits.length; i++)
      if (String(hits[i].at) < String(hits[oldest].at)) oldest = i
    if (String(hit.at) > String(hits[oldest].at)) hits[oldest] = hit
  }
  const nameOf = id => assistants.find(row => row?.id === id)?.name || id

  for (const [assistantId, conversations] of Object.entries(conversationsByAssistant || {})) {
    if (!Array.isArray(conversations)) continue
    for (const conversation of conversations) {
      if (!conversation || !Array.isArray(conversation.messages)) continue
      if (isPrivateMemory(conversation)) continue
      for (const message of conversation.messages) {
        if (!message?.id || typeof message.content !== 'string') continue
        if (isPrivateMemory(message)) continue
        // 多词可分落在正文与引用快照里，合并判定，不要求同处一字段；
        // 私密引用快照不参与命中。
        const quoteText = message.quote?.private ? '' : (message.quote?.text || '')
        if (!matches(message.content + ' ' + quoteText)) continue
        push({
          kind: 'private',
          assistantId,
          assistantName: nameOf(assistantId),
          conversationId: conversation.id,
          conversationTitle: conversation.title || '未命名对话',
          messageId: message.id,
          authorName: message.role === 'user' ? '我' : nameOf(assistantId),
          at: message.at || '',
          snippet: snippet(terms.some(term => message.content.toLowerCase().includes(term)) ? message.content : quoteText, terms),
        })
      }
    }
  }
  for (const row of Array.isArray(groupMessages) ? groupMessages : []) {
    if (!row?.id || typeof row.text !== 'string') continue
    if (isPrivateMemory(row)) continue
    const quoteText = row.quote?.private ? '' : (row.quote?.text || '')
    if (!matches(row.text + ' ' + quoteText)) continue
    push({
      kind: 'group',
      assistantId: row.authorId || '',
      assistantName: row.authorName || '',
      conversationId: groupConversationId,
      conversationTitle: '三人群聊',
      messageId: row.id,
      authorName: row.authorId === null ? '我' : (row.authorName || '助手'),
      at: row.at || '',
      snippet: snippet(terms.some(term => row.text.toLowerCase().includes(term)) ? row.text : quoteText, terms),
    })
  }
  for (const card of Array.isArray(favorites) ? favorites : []) {
    if (!card?.id || typeof card.source !== 'string') continue
    if (card.private) continue
    if (!matches((card.title || '') + ' ' + card.source)) continue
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
      snippet: snippet(terms.some(term => card.source.toLowerCase().includes(term)) ? card.source : card.title, terms),
    })
  }
  hits.sort((a, b) => String(b.at).localeCompare(String(a.at)))
  return { hits, total, truncated: total > hits.length }
}
