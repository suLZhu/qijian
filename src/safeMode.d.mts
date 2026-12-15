export const SAFE_MODE_KEY: string
export const BOOT_GUARD_KEY: string
export const LAST_CRASH_KEY: string
export function recordBootAttempt(storage: Storage, now?: number): { attempts: number; crashLoop: boolean }
export function markBootOk(storage: Storage): void
export function enterSafeMode(storage: Storage, reason?: string): void
export function exitSafeMode(storage: Storage): void
export function safeModeState(storage: Storage): { active: boolean; reason: string; at: number }
export function recordCrash(storage: Storage, error: any, now?: number): { message: string; stack: string; at: number }
export function lastCrash(storage: Storage): { message: string; stack: string; at: number } | null
