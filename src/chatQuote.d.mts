export type ChatQuote = {
  conversationId: string
  messageId: string
  authorName: string
  text: string
  partial?: boolean
  source?: 'group'
  assistantId?: string
  private?: boolean
}
export function normalizeQuote(raw: unknown): ChatQuote | null
export function makeQuote(input: {
  conversationId?: string; messageId?: string; authorName?: string
  text?: string; selectedText?: string; source?: 'group'; assistantId?: string; private?: boolean
}): ChatQuote | null
export function quoteContextText(quote: unknown, options?: { current?: boolean }): string
export function withQuoteContext(content: string, quote: unknown, options?: { current?: boolean }): string
export function extractCodeBlocks(text: string): Array<{ language: string; code: string; kind: 'code' | 'html' }>
export function planFavoriteCards(input: {
  plain?: string; selectedText?: string; authorName?: string
  anchor?: { conversationId: string; messageId: string; source?: 'group'; assistantId?: string }
  private?: boolean
}): { cards: Array<{ kind: 'text' | 'code' | 'html'; source: string; language?: string; authorName?: string; partial?: boolean; private?: boolean; anchor?: { conversationId: string; messageId: string; source?: 'group'; assistantId?: string } }>; notice: string }
