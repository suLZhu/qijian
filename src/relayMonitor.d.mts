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
  id: string; at: string; kind: 'chat' | 'image'; assistantId: string
  vendorId: string; vendorName: string; site: string; model: string
  ok: boolean; status: number; latencyMs: number
  cost: number | null; costSource: 'estimate' | 'unknown'
  currency: string; balanceAfter: number | null; balanceChange: number | null
}
export declare const BALANCE_PRESETS: { id: string; label: string; path: string; field: string; usedField: string; divisor: number; currency: string }[]
export declare function balancePreset(id: string): { id: string; label: string; path: string; field: string; usedField: string; divisor: number; currency: string }
export type BalanceResult = {
  ok: boolean; remaining: number | null; currency: string; status?: number
  source?: 'account' | 'token' | 'billing'
  reason?: 'disabled' | 'no-key' | 'bad-url' | 'http' | 'parse' | 'unlimited-token' | 'network'
}
export declare function normalizeBalanceConfig(raw: unknown, defaultEnabled?: boolean): BalanceConfig
export declare function isLoopbackEndpoint(endpoint: unknown): boolean
export declare function isMimoBalanceEndpoint(endpoint: unknown): boolean
export declare function vendorBalanceConfig(vendor: Partial<Vendor> | null | undefined): BalanceConfig
export declare function balanceRequestUrl(vendor: Partial<Vendor> | null | undefined, config?: BalanceConfig): string
export declare function parseBalanceValue(json: unknown, config: BalanceConfig): number | null
export declare function balanceFailureText(result: Partial<BalanceResult> | null | undefined): string
export declare function fetchVendorBalance(options: { vendor: Vendor; key: string; fetchImpl: typeof fetch; timeoutMs?: number; probe?: boolean; force?: boolean }): Promise<BalanceResult>
export declare function normalizeRelayRecord(raw: unknown): RelayRecord | null
