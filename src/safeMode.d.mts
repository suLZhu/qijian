export const SAFE_MODE_KEY: string
export const BOOT_GUARD_KEY: string
export const LAST_CRASH_KEY: string
export function recordBootAttempt(storage: Storage, now?: number): { attempts: number; crashLoop: boolean }
export function markBootOk(storage: Storage): void
export function enterSafeMode(storage: Storage, reason?: string): void
export function exitSafeMode(storage: Storage): void
export function safeModeState(storage: Storage): { active: boolean; reason: string; at: number }
export function recordCrash(storage: Storage, error: any, now?: number, meta?: { source?: string; page?: string }): { message: string; stack: string; at: number }
export function lastCrash(storage: Storage): { message: string; stack: string; at: number } | null
export type ErrorLogEntry = { message: string; stack: string; source: string; page: string; at: number; count: number }
export const ERROR_LOG_KEY: string
export const ERROR_LOG_EVENT: string
export function globalErrorNotice(entry: ErrorLogEntry | null | undefined): boolean
export function loadErrorLog(storage: Storage): ErrorLogEntry[]
export function recordError(storage: Storage, error: any, meta?: { source?: string; page?: string; now?: number }): ErrorLogEntry
export function clearErrorLog(storage: Storage): void
export function formatErrorEntry(entry: ErrorLogEntry | null | undefined): string
export function recordUserNotice(message: string, source?: string): ErrorLogEntry | null
