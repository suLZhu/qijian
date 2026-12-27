import type { Vendor } from './vendors.mjs'

export type LedgerMethod = 'key' | 'panel' | 'manual'
export type LedgerBalanceSource = 'account' | 'token' | 'billing' | 'manual'
export type LedgerFailureReason =
  | 'http' | 'network' | 'parse' | 'no-panel' | 'unlimited-token' | 'no-key' | 'disabled' | 'bad-url'

export type LedgerKey = {
  keyId: string; vendorId: string; label: string; role: 'primary' | 'backup'
  maskedKey: string; tail: string
  /** 只供当场查询用：不渲染、不落盘、不进日志。 */
  keyForQuery: string
}
export type LedgerSiteVendor = {
  vendorId: string; vendorName: string; endpoint: string; host: string; builtin: boolean
  currency: string; divisor: number; preset: string; balanceEnabled: boolean; keys: LedgerKey[]
}
export type LedgerSite = {
  id: string; origin: string; host: string; name: string
  kind: 'relay' | 'subscription'; recordOnly: boolean
  vendorIds: string[]; vendors: LedgerSiteVendor[]; keys: LedgerKey[]
  recordCount: number; lastRecordAt: string; currencies: string[]; recordIds: string[]
}

export type LedgerLastSuccess = { remaining: number; currency: string; source: LedgerBalanceSource; at: string }
export type LedgerLastError = { reason: string; status: number | null; at: string }
export type LedgerSiteConfig = {
  method: LedgerMethod
  panelToken: string; panelUserId: string
  manualBalance: number | null; manualCurrency: string
  lowThreshold: number | null; mergeConfirmed: boolean
  lastSuccess: LedgerLastSuccess | null; lastError: LedgerLastError | null
}
export type RelayLedger = { version: 1; sites: Record<string, LedgerSiteConfig> }
export type RelayLedgerRead = RelayLedger & { corrupt: boolean; backupKey?: string }
export type RelayLedgerExport = {
  version: 1
  sites: Record<string, Omit<LedgerSiteConfig, 'panelToken'> & { hasPanelToken: boolean }>
}

export type PanelAccountResult =
  | {
      ok: true; remaining: number; currency: string; source: 'account'
      accountId: string | number | null; username: string | null; status: number
    }
  | { ok: false; reason: 'http' | 'network' | 'parse' | 'no-panel'; status?: number }

export type SiteLogRow = {
  id: string | number | null; at: string | null
  model: string | null; responseModel: string | null
  promptTokens: number | null; completionTokens: number | null; cacheTokens: number | null
  cost: number | null; amount: number | null; currency: string; ok: boolean | null; kind: number | null
  category: 'topup' | 'consume' | 'manage' | 'system' | 'error' | 'refund' | 'unknown'
}
export type SiteLogsResult =
  | { ok: true; rows: SiteLogRow[]; total: number; page: number; pageSize: number; pages: number; currency: string; status: number }
  | { ok: false; reason: 'http' | 'network' | 'parse' | 'no-panel'; status?: number }

export type LedgerBalanceInput = {
  ok: boolean; remaining?: number | null; currency?: string
  source?: LedgerBalanceSource; accountId?: string | number | null; username?: string | null
  vendorId?: string; keyId?: string; at?: string
  reason?: string; status?: number | null
}
export type LedgerBalanceEntry = {
  vendorId?: string; keyId?: string
  remaining: number; currency: string; source: LedgerBalanceSource
  accountId: string | number | null; username?: string; at?: string
}
export type MergedSiteBalances = {
  merged: boolean; total: number | null; remaining: number | null; currency: string | null
  balances: LedgerBalanceEntry[]; separate: LedgerBalanceEntry[]; tokenQuotas: LedgerBalanceEntry[]
  unlimitedTokenCount: number
  failures: { vendorId?: string; keyId?: string; reason: string; status: number | null }[]
}

export type LedgerCostBucket = {
  calls: number; ok: number; failed: number
  balanceCost: number; settledCost: number; estimateCost: number
  balanceCalls: number; estimateCalls: number; unknownCalls: number; subscriptionCalls: number
  accountChange: number; accountChangeCalls: number
}
export type LedgerCurrencyCosts = {
  currency: string
  today: LedgerCostBucket; last7Days: LedgerCostBucket; month: LedgerCostBucket; total: LedgerCostBucket
}
export type LedgerCallRow = {
  id: string; at: string; kind: string; trigger: string; trial: boolean; failed: boolean
  source: string; sourceType: string; estimatedTokens: number | null; assistantId: string
  vendorId: string; vendorName: string; site: string; model: string; responseModel: string | null
  promptTokens: number | null; completionTokens: number | null; cacheTokens: number | null
  subscription: boolean; ok: boolean | null; status: number | null; latencyMs: number | null
  cost: number | null; costSource: 'estimate' | 'unknown'; currency: string
  balanceAfter: number | null; balanceChange: number | null
}

export declare const RELAY_LEDGER_KEY: string
export declare const LEDGER_METHODS: LedgerMethod[]
export declare function maskSecret(value: unknown): string
export declare function ledgerSiteOrigin(endpoint: unknown): string
export declare function groupLedgerSites(vendors: Vendor[], records?: unknown[]): LedgerSite[]
export declare function normalizeLedgerSiteConfig(raw: unknown): LedgerSiteConfig
export declare function normalizeRelayLedger(raw: unknown): RelayLedger
export declare function ledgerSiteConfig(ledger: RelayLedger | null | undefined, siteId: string): LedgerSiteConfig
export declare function withLedgerSiteConfig(ledger: RelayLedger | null | undefined, siteId: string, patch: Partial<LedgerSiteConfig>): RelayLedger
export declare function readRelayLedger(storage: Storage): RelayLedgerRead
export declare function writeRelayLedger(storage: Storage, ledger: RelayLedger, options?: { force?: boolean }): boolean
export declare function redactRelayLedgerForExport(ledger: RelayLedger | null | undefined): RelayLedgerExport
export declare function sanitizeRelayLedgerBackupValue(raw: unknown): unknown
export declare function normalizeLedgerCallRow(raw: unknown): LedgerCallRow | null
export declare function applyQueryResult(
  siteConfig: Partial<LedgerSiteConfig> | null | undefined,
  result: LedgerBalanceInput | null | undefined,
  at?: Date | string,
): LedgerSiteConfig
export declare function manualBalanceResult(
  siteConfig: Partial<LedgerSiteConfig> | null | undefined,
  at?: Date | string,
): { ok: true; remaining: number; currency: string; source: 'manual'; at: string } | null
export declare function isLowBalance(remainingOrResult: number | { remaining?: number | null } | null | undefined, lowThreshold: number | null | undefined): boolean
export declare function relayLedgerFailureText(result: { reason?: string; status?: number } | null | undefined): string
export declare function fetchPanelAccount(options: {
  vendor: Partial<Vendor> & { origin?: string }
  panelToken: string; panelUserId: string | number
  fetchImpl: typeof fetch; timeoutMs?: number
}): Promise<PanelAccountResult>
export declare function parseSiteLogRows(json: unknown, options?: { divisor?: number; currency?: string }): { rows: SiteLogRow[]; total: number } | null
export declare function fetchSiteLogs(options: {
  vendor: Partial<Vendor> & { origin?: string }
  panelToken: string; panelUserId: string | number
  fetchImpl: typeof fetch; timeoutMs?: number
  page?: number; pageSize?: number; startTs?: number; endTs?: number; model?: string
}): Promise<SiteLogsResult>
export declare function mergeSiteBalances(results: LedgerBalanceInput[], mergeConfirmed?: boolean): MergedSiteBalances
export declare function summarizeLedgerCosts(records: unknown[], now?: Date): { currencies: LedgerCurrencyCosts[]; totalCalls: number }
export declare function filterLedgerCalls(records: unknown[], filters?: {
  vendorIds?: string[] | string; recordIds?: string[]; assistantId?: string; model?: string
  from?: string | number; to?: string | number; page?: number; pageSize?: number
}): { rows: LedgerCallRow[]; total: number; page: number; pages: number; pageSize: number }
export declare function applyLedgerEstimates(records: unknown[], options?: { pricing?: Record<string, Record<string, unknown>>; vendors?: Vendor[] }): LedgerCallRow[]
