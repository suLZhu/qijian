export const STATE_KEY: string
export const STATE_UPDATED_KEY: string
export const STATE_MARKER_KEY: string
export const STATE_ERROR_KEY: string
export const STATE_NEWER_KEY: string
export const HEAVY_LOCAL_MERGED_EVENT: string
export function mergeColdValues(existing: any, incoming: any, key?: string): any
export function mergeColdHeavyText(existingText: string, incomingText: string): string | null
export const LEGACY_STATE_MAX_CHARS: number
export const HEAVY_LOCAL_SPILL_CHARS: number
export const HEAVY_STATE_FIELDS: string[]
export const HEAVY_LOCAL_KEYS: Set<string>
export function isHeavyLocalKey(key: unknown): boolean
export function idbStateAvailable(): boolean
export function idbGet(key: string): Promise<any>
export function idbSet(key: string, value: any): Promise<any>
export function idbDelete(key: string): Promise<void>
export function idbKeys(): Promise<string[]>
export function idbEstimate(): Promise<{ usage: number | null; quota: number | null; source: string }>
export function splitLocalState(state: any): { light: Record<string, any>; heavy: Record<string, any> }
export function hasHeavyStateFields(state: any): boolean
export function stateStorageError(storage?: Storage): string
export function stateStorageMigrated(storage?: Storage): boolean
export function readLocalStateSync(storage?: Storage): Record<string, any> | null
export function warmupIdbState(storage?: Storage): Promise<{ ok: boolean; migrated: boolean; backupSafe?: boolean; error?: string }>
export function idbWarmupStatus(): { ok: boolean; migrated: boolean; backupSafe?: boolean; error?: string } | null
export function idbStateWarmed(storage?: Storage): boolean
export function readLocalState(storage?: Storage): Promise<{ state: Record<string, any> | null; error: string }>
export function writeLocalState(state: Record<string, any>, storage?: Storage): Promise<{ updatedAt: string; storage: string }>
export function purgeStateHeavyFields(fields: string[]): Promise<void>
export function readHeavyLocal(key: string, storage?: Storage): string | null
export function heavyLocalCached(key: string): boolean
export function heavyLocalEntries(): [string, string][]
export function writeHeavyLocal(key: string, value: string, storage?: Storage): Promise<string>
export function removeHeavyLocal(key: string, storage?: Storage): Promise<void>
export function overlayIdbBackupLocal(local: Record<string, string>, storage?: Storage): Promise<Record<string, string>>
export const RESTORE_MIRROR_COMMIT_KEY: string
export function applyIdbRestore(storage: Storage, values: Record<string, string>): Promise<{ values: Record<string, string>; rollback: (() => Promise<void>) | null; commit: (() => Promise<void>) | null; spilledKeys?: string[] }>
export function __resetIdbStateForTests(): void
export function markStateReadDelivered(): void
export function clearColdReadMarkers(): void
export function coldReadMarkerKeys(): string[]
export function stripMirroredHeavyFields(state: any, storage?: Storage): any
export function jsonValueEqualsText(value: unknown, text: string): boolean
export function __jsonEqualsStatsForTests(): { charsScanned: number }
export function __resetJsonEqualsStatsForTests(): void
