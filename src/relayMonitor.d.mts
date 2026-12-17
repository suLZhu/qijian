import type { Vendor } from './vendors.mjs'

export type BalanceConfig = {
  enabled: boolean
  preset: string
  path: string
  field: string
  usedField: string
  divisor: number
  currency: string
  estimatePerCall: number
}
export type RelayRecord = {
  id: string; at: string; kind: 'chat' | 'image'
  vendorId: string; vendorName: string; site: string; model: string
  ok: boolean; status: number; latencyMs: number
  cost: number | null; costSource: 'balance' | 'estimate' | 'unknown'
  currency: string; balanceAfter: number | null
}
export type RelayBucket = { cost: number; calls: number; ok: number; balanceCalls: number; estimateCalls: number }
export type RelayVendorSummary = {
  vendorId: string; vendorName: string; site: string; currency: string
  today: RelayBucket; month: RelayBucket; total: RelayBucket
  lastBalance: number | null; lastBalanceAt: string
  avgLatencyMs: number; lastAt: string; lastModel: string
  successRate: number | null; todayRate: number | null; monthRate: number | null
}
export declare const RELAY_MONITOR_KEY: string
export declare const RELAY_MONITOR_CHANGED: string
export declare const MAX_RELAY_RECORDS: number
export declare const BALANCE_PRESETS: { id: string; label: string; path: string; field: string; usedField: string; divisor: number; currency: string }[]
export declare function balancePreset(id: string): { id: string; label: string; path: string; field: string; usedField: string; divisor: number; currency: string }
export declare function normalizeBalanceConfig(raw: unknown, defaultEnabled?: boolean): BalanceConfig
export declare function isLoopbackEndpoint(endpoint: unknown): boolean
export declare function vendorBalanceConfig(vendor: Partial<Vendor> | null | undefined): BalanceConfig
export declare function balanceRequestUrl(vendor: Partial<Vendor> | null | undefined, config?: BalanceConfig): string
export declare function parseBalanceValue(json: unknown, config: BalanceConfig): number | null
export declare function fetchVendorBalance(options: { vendor: Vendor; key: string; fetchImpl: typeof fetch; timeoutMs?: number }): Promise<{ ok: boolean; remaining: number | null; currency: string; status?: number }>
export declare function snapshotBalances(entries: { vendor: Vendor; key: string }[], fetchImpl: typeof fetch, timeoutMs?: number): Promise<Map<string, { ok: boolean; remaining: number | null; currency: string }>>
export declare function relayBalanceEntries(routes: unknown, vendors: Vendor[]): { vendor: Vendor; key: string }[]
export declare function buildRelayRecords(options: {
  attempts?: { vendorId: string; vendorName?: string; endpoint?: string; model?: string; ok?: boolean; status?: number; latencyMs?: number }[]
  before?: Map<string, { ok: boolean; remaining: number | null }>
  after?: Map<string, { ok: boolean; remaining: number | null }>
  vendors?: Vendor[]; kind?: string; at?: string
}): RelayRecord[]
export declare function normalizeRelayRecord(raw: unknown): RelayRecord | null
export declare function readRelayCalls(storage: Storage): RelayRecord[]
export declare function recordRelayCalls(storage: Storage, records: RelayRecord[]): RelayRecord[]
export declare function summarizeRelayCalls(records: RelayRecord[], now?: Date): {
  vendors: RelayVendorSummary[]
  days: { date: string; cost: number; calls: number }[]
  recent: RelayRecord[]
  totalCalls: number
}
