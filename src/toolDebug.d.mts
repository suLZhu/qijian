export const TOOL_DEBUG_KEY: string
export const MAX_TOOL_DEBUG: number
export function redactToolDebugValue(value: unknown, depth?: number): any
export function loadToolDebug(storage: any): any[]
export function appendToolDebug(storage: any, entry: Record<string, unknown>): void
