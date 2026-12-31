export type ChatSearchHit = {
  kind: 'private' | 'group' | 'favorite'
  assistantId: string
  assistantName: string
  conversationId: string
  conversationTitle: string
  messageId: string
  authorName: string
  at: string
  snippet: string
  favoriteId?: string
  favoriteKind?: string
  source?: 'group'
}
export function searchChatHistory(input: {
  conversationsByAssistant?: Record<string, Array<{ id: string; title?: string; messages: any[] }>>
  assistants?: Array<{ id: string; name: string }>
  groupMessages?: any[]
  groupConversationId?: string
  favorites?: any[]
  query?: string
  limit?: number
}): { hits: ChatSearchHit[]; total: number; truncated: boolean }
