export const AUTO_SNAPSHOT_STATE_KEY: string
export const SNAPSHOT_TIERS: Array<{ id: string; label: string; intervalMs: number; keep: number }>
export function snapshotFileName(tierId: string, date?: Date): string
export function snapshotTierFromName(name: string): string
export function readAutoSnapshotState(storage: Storage): { enabled: boolean; last: Record<string, number> }
export function writeAutoSnapshotState(storage: Storage, state: { enabled: boolean; last: Record<string, number> }): void
export function dueSnapshotTiers(state: { enabled: boolean; last: Record<string, number> }, now?: number): string[]
export function snapshotPrunePlan(files: Array<{ name: string; modifiedAt?: number }>): string[]
export function runAutoSnapshot(deps: any): Promise<{ skipped?: string; saved: string[]; pruned: string[]; errors?: Array<{ tier: string; error: string }> }>
