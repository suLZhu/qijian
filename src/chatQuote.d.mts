export type ChatQuote = {
  conversationId: string
  messageId: string
  authorName: string
  text: string
  partial?: boolean
  source?: 'group'
  assistantId?: string
}
export function normalizeQuote(raw: unknown): ChatQuote | null
export function makeQuote(input: {
  conversationId?: string; messageId?: string; authorName?: string
  text?: string; selectedText?: string; source?: 'group'; assistantId?: string
}): ChatQuote | null
export function quoteContextText(quote: unknown): string
export function withQuoteContext(content: string, quote: unknown): string
export function extractCodeBlocks(text: string): Array<{ language: string; code: string; kind: 'code' | 'html' }>
