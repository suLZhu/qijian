export const AUTO_SNAPSHOT_STATE_KEY: string
export const SNAPSHOT_TIERS: Array<{ id: string; label: string; intervalMs: number; keep: number }>
export function snapshotTierFromName(name: string): string
export function readAutoSnapshotState(storage: Storage): { enabled: boolean; last: Record<string, number>; lastError: { at: number; message: string } | null }
export function writeAutoSnapshotState(storage: Storage, state: { enabled: boolean; last: Record<string, number>; lastError?: { at: number; message: string } | null }): void
