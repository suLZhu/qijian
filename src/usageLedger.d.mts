import type { RouteRequestParams } from './modelRoutes.mjs'
type Source = { model: string; vendorId: string; vendor: string; site?: string; subscription: boolean }
type VendorName = { id: string; name: string }
export type LedgerRound = Source & { promptTokens?: number; completionTokens?: number; cachedTokens?: number; cacheReadTokens?: number }
export declare function usageSite(endpoint: unknown): string
export declare function requestUsageSource(headers: Headers, options: { routed: boolean; routes?: RouteRequestParams[]; direct: { model: string; vendorId?: string; vendor?: string; endpoint?: string; subscription: boolean }; vendors?: VendorName[] }): Source
export declare function usageBaseId(usage: unknown, fallback: string): string
export declare function usageAltIds(usage: unknown): string[]
export declare const USAGE_KIND_LABEL: Record<string, string>
export type UsageCallRow = {
  id: string; at: string; kind: string; trigger: string; trial: boolean; failed: boolean
  source: string; assistantId: string; vendorId: string; vendorName: string; site: string
  model: string; responseModel: string | null
  promptTokens: number | null; completionTokens: number | null; cacheTokens: number | null
  estimatedTokens: number | null; subscription: boolean; sourceType: string
  ok: boolean | null; status: number | null; latencyMs: number | null
  cost: number | null; costSource: 'estimate' | 'unknown'; currency: string
  balanceAfter: number | null; balanceChange: number | null
}
export declare function ledgerCallRows(sources?: {
  conversationsByAssistant?: Record<string, unknown[]>
  mediaByAssistant?: Record<string, unknown[]>
  agentByAssistant?: Record<string, Array<{ usage?: unknown; runId?: string }>>
  legacyRecords?: unknown[]
  vendors?: VendorName[]
}): UsageCallRow[]
export declare function usageCallRows(mediaByAssistant: Record<string, unknown[]>, vendors?: VendorName[]): UsageCallRow[]
export declare const LEGACY_RELAY_MONITOR_KEY: string
export declare function readLegacyRelayRecords(storage: Storage): { rows: unknown[]; corrupt: boolean; corruptBackupKey?: string }
export declare const MEDIA_USAGE_CHANGED: string
export declare const MEDIA_USAGE_MAX: number
export declare function readMediaUsage(storage: Storage, person: string): unknown[]
export declare function recordMediaUsage(storage: Storage, person: string, usage: unknown): boolean
export declare function mediaUsageKey(person: string): string
export declare function readMediaUsageState(storage: Storage, person: string): { rows: unknown[]; corrupt: boolean; corruptBackupKey?: string }
export declare function mediaRowContentKey(row: unknown): string
export declare function legacyMediaLedgerId(row: unknown, occurrence?: number): string
export declare function mediaRowLedgerIds(assistantId: string, row: unknown, index: number, occurrence?: number): { baseId: string; altIds: string[] }
export declare function mergeMediaUsageRows(currentRows: unknown[], incomingRows: unknown[]): unknown[]
export declare function recordVoiceAttempt(storage: Storage, person: string, attempt: { model?: string; vendorId?: string; vendor?: string; endpoint?: string; site?: string; sourceType?: string }, options: { ok: boolean; trial?: boolean; status?: number; at?: string }): boolean
export declare function httpStatusFromError(error: unknown): number | undefined
export declare function failedChatUsage(input: { rounds?: LedgerRound[]; attempted?: LedgerRound | null; attemptSent?: boolean; agentId?: string; at?: string; ledgerId?: string }): (Record<string, unknown> & { rounds: LedgerRound[]; failed: boolean }) | undefined
