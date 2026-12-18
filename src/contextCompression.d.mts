export const CONTEXT_LIMITS: { maxMessages: number; keepMessages: number; maxChars: number }
export function planCompaction(history: unknown[], limits?: { maxMessages?: number; keepMessages?: number; maxChars?: number }): { needed: boolean; cut: number }
export function buildSummaryPrompt(previousSummary: string, messages: unknown[], options?: { maxChars?: number }): { role: string; content: string }[]
export function buildSummarySystemMessage(summary: string, coveredMessages: number): string
export function searchMessageList(messages: unknown[], query: string, limit?: number): { index: number; id: string; role: string; at: string; content: string; score: number }[]
export function searchHistory(conversations: Record<string, any[]>, person: string, query: string, limit?: number): { id: string; conversationId: string; title: string; role: string; at: string; content: string; score: number }[]
export function conversationExcerpt(messages: unknown[]): string

export function asksForCurrentDetail(text:unknown):boolean
export function asksForOlderChat(text:unknown):boolean
export function leanHistoryStart(history:unknown[]):number
export function clipLeanHistoryContent<T>(content:T):T

export function searchCurrentConversation(input:{person:string;sessionId:string;history:unknown[];query:string;limit?:number}):ReturnType<typeof searchHistory>
