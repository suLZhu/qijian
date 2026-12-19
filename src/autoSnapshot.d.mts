export const AUTO_SNAPSHOT_STATE_KEY: string
export const SNAPSHOT_TIERS: Array<{ id: string; label: string; intervalMs: number; keep: number }>
export function snapshotFileName(tierId: string, date?: Date): string
export function snapshotTierFromName(name: string): string
export function readAutoSnapshotState(storage: Storage): { enabled: boolean; last: Record<string, number>; lastError: { at: number; message: string } | null }
export function writeAutoSnapshotState(storage: Storage, state: { enabled: boolean; last: Record<string, number>; lastError?: { at: number; message: string } | null }): void
export function dueSnapshotTiers(state: { enabled: boolean; last: Record<string, number> }, now?: number): string[]
export function snapshotPrunePlan(files: Array<{ name: string; modifiedAt?: number }>, opts?: { tiers?: string[] | null; protect?: string[] }): string[]
export function runAutoSnapshot(deps: any): Promise<{ skipped?: string; saved: string[]; pruned: string[]; errors?: Array<{ tier: string; error: string }> }>
