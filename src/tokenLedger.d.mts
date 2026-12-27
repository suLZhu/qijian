export type TokenLedgerRow = {
  assistantId: string; channelKey: string; channel: string; model: string
  subscription: boolean; identified: boolean; sites: string[]
  calls: number; promptTokens: number; completionTokens: number
  cachedTokens: number; reasoningTokens: number; totalTokens: number; lastAt: string
  unknownCalls?: number; cacheUnknownCalls?: number; estimatedTokens?: number; estimatedCalls?: number
}
export type TokenLedger = { version: 1; migratedAt: string; rows: Record<string, TokenLedgerRow>; seen: string[]; seenCutoffDay?: number; corrupt?: boolean; corruptBackupKey?: string }
export type TokenLedgerEntry = {
  id: string; assistantId: string; channelKey: string; channel: string; site: string
  subscription: boolean; identified: boolean; model: string
  promptTokens: number|null; completionTokens: number|null; cachedTokens: number|null; reasoningTokens: number; at: string
  estimatedTokens?: number
}
type VendorName = { id: string; name: string }
export declare const TOKEN_LEDGER_KEY: string
export declare const TOKEN_LEDGER_CHANGED: string
export declare function ledgerRecordHash(id: string): string
export declare function ledgerEntriesFromUsage(assistantId: string, usage: unknown, baseId: string, vendors?: VendorName[]): TokenLedgerEntry[]
export declare function usageBaseId(usage: unknown, fallback: string): string
export declare function ledgerEntriesFromConversations(assistantId: string, conversations: unknown[], vendors?: VendorName[]): TokenLedgerEntry[]
export declare function ledgerEntriesFromMedia(assistantId: string, rows: unknown[], vendors?: VendorName[]): TokenLedgerEntry[]
export declare function emptyTokenLedger(): TokenLedger
export declare function loadTokenLedger(storage: Storage): TokenLedger
export declare function saveTokenLedger(storage: Storage, ledger: TokenLedger): void
export declare function ingestTokenEntries(ledger: TokenLedger, entries: TokenLedgerEntry[]): number
export declare function recordTokenLedgerUsage(storage: Storage, assistantId: string, usage: unknown, fallbackId?: string): number
export declare function foldTokenLedgerStock(storage: Storage, sources: {
  conversationsByAssistant?: Record<string, unknown[]>
  mediaByAssistant?: Record<string, unknown[]>
  agentMessagesByAssistant?: Record<string, Array<{ usage?: unknown; runId?: string }>>
  vendors?: VendorName[]
  notify?: boolean
}): { ledger: TokenLedger; added: number; corrupt?: boolean }
export declare function tokenLedgerRows(ledger: TokenLedger, assistantId?: string): TokenLedgerRow[]
export declare function flushTokenLedger(storage: Storage): boolean
export declare function foldTokenLedgerStockAsync(storage: Storage, sources?: {
  conversationsByAssistant?: Record<string, unknown[]>
  mediaByAssistant?: Record<string, unknown[]>
  agentMessagesByAssistant?: Record<string, Array<{ usage?: unknown; runId?: string }>>
  vendors?: VendorName[]
  notify?: boolean
}, yieldFn?: () => Promise<void>): Promise<{ ledger: TokenLedger; added: number; corrupt?: boolean }>
export const TOKEN_LEDGER_SEEN_MAX:number
export function pruneTokenLedgerSeen(ledger:TokenLedger,max?:number):number
export declare function normalizeLedgerRows(rows: unknown): Record<string, TokenLedgerRow>
export declare function mergeTokenLedgerValues(currentRaw: string | null, incomingRaw: string | null): string
