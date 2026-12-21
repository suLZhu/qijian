export declare function historyTokens(text: unknown): string[]
export declare function parseNaturalTimeRange(text: unknown, now?: number): { from: number; to: number } | null
export declare function createHistoryIndex(): any
export declare function historyPreflight(index: any, text: string, recent?: unknown[], options?: Record<string, unknown>): any
export declare const HISTORY_TOOL_LIMITS: { callsPerTurn: number; resultChars: number }
export declare function buildRecentOriginalLedger(index: any, options?: Record<string, unknown>): any
