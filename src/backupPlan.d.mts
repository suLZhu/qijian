export const BACKUP_CATEGORIES: { id: string; label: string; kinds: string[] }[]
export const LEGACY_BACKUP_CATEGORIES: { id: string; label: string; kinds: string[] }[]
export function categoryLabel(id: string): string
export const BACKUP_BUNDLE_FORMAT: string
export const BACKUP_PLAN_STATE_KEY: string
export const BACKUP_PLAN_INDEX_KEY: string
export const RETENTION: { dailyKeepDays: number; weeklyKeepWeeks: number; maxTotalBytes: number }
export function categoryOfLocalKey(key: string): string
export const SNAPSHOT_KEY: string
export function snapshotFieldCategory(field: string): string
export function parseSnapshotValue(raw: any): any
export function cropSnapshotToCategory(raw: string, categoryId: string): string
export function splitFullPayload(payload: any): Record<string, any>
export function mergeCategoryPayloads(payloads: any[]): any
export function categoryHash(categoryPayload: any): Promise<string>
export function gzipText(text: string): Promise<Uint8Array>
export function gunzipText(bytes: Uint8Array): Promise<string>
export function bytesToBase64(bytes: Uint8Array): string
export function base64ToBytes(b64: string): Uint8Array
export function hashText(text: string): Promise<string>
export function dailyIncrementPlan(h: Record<string, string>, last?: Record<string, string>): { id: string; label: string; changed: boolean }[]
export function backupDateKey(date?: Date): string
export function bundleFileName(mode: string, date?: Date): string
export function bundleModeFromName(name: string): string
export function isAutoBackupName(name: string): boolean
export function buildBundle(options: { mode: string; date?: Date; categories: Record<string, any>; slim?: boolean; onProgress?: any }): Promise<string>
export const BACKUP_BUNDLE_VERSION: number
export function migrateBundleVersion(bundle: any): any
export function parseBundle(text: string): any
export function isBundleText(text: string): boolean
export function decodeBundleCategory(bundle: any, categoryId: string): Promise<any>
export function decodeBundle(bundle: any, categoryIds?: string[]): Promise<any[]>
export function retentionPrunePlan(files: any[], opts?: any): string[]
export function formatBytes(n: number): string
export function backupTableRows(entries: any[]): any[]
export function bundleIndexEntry(name: string, bundle: any): any
export function readBundleIndex(storage: any): any[]
export function writeBundleIndex(storage: any, entries: any[]): boolean
export function readBackupPlanState(storage: any): any
export function saveVerifiedBackupFile(deps: { name: string; content: string; list: () => any[]; save: (name: string, content: string) => any; read: (name: string) => any; remove: (name: string) => any; validate?: (content: string) => any }): Promise<string>
export function requireBackupList(list: () => any): any[]
export function isCompleteBackupName(name: string): boolean
export function verifyCompleteBackupFile(name: string, read: (name: string) => any, pool?: any): Promise<string>
export const VERIFY_SCAN_LIMITS: { maxCandidates: number; maxTotalBytes: number }
export function verifiedCompleteBackups(files: any[], read: (name: string) => any, opts?: { maxCandidates?: number; maxTotalBytes?: number; pool?: any }): Promise<{ verified: string[]; unknown: string[]; unconfirmed: string[]; corrupt: string[]; checked: number; exhausted: boolean }>
export function backupTextUnconfirmed(text: string): boolean
export function backupFailureNotice(files: any[], verifiedNames?: string[], detail?: { unknown?: string[]; unconfirmed?: string[]; corrupt?: string[]; exhausted?: boolean }): string
export function backupOccupancy(files: any[], poolFiles?: any[]): any
export function isCapacityFailure(result: any): boolean
export function writeBackupPlanState(storage: any, state: any): boolean
export function dueBackupMode(state: any, now?: number, files?: any[]): string
export function runBackupPlan(deps: any): Promise<{ skipped?: string; mode?: string; saved: string[]; pruned: string[]; categories?: string[]; warning?: string }>
export function isCompleteBundleCategories(categories: any, slim?: boolean): boolean
export function bundleRestoreLabel(categories: any, slim?: boolean): string
export function isCompleteAutoBackupName(name: string): boolean
export function uniqueBackupName(name: string, existingNames: Iterable<string>): string
export function verifiedInsurancePrune(files: any[], read: (name: string) => any, pool: any, keep?: number): Promise<string[]>

export function insuranceFiles<T extends {name: string; modifiedAt?: number}>(files: T[]): T[]
