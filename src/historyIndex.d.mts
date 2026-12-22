export declare function historyTokens(text: unknown): string[]
export declare function parseNaturalTimeRange(text: unknown, now?: number, timeZone?: string): { from: number; to: number } | null
export declare function parseRecallTimeRange(text: unknown, now?: number, timeZone?: string): { from: number; to: number } | null
export declare function segmentedSample(rows: any[], segments?: number, options?: { excludeIds?: Set<string> }): any[]
export declare function shouldInjectOriginalLedger(options?: Record<string, unknown>): boolean
export declare function createHistoryIndex(): any
export declare function historyPreflight(index: any, text: string, recent?: unknown[], options?: Record<string, unknown>): any
export declare const HISTORY_TOOL_LIMITS: { callsPerTurn: number; resultChars: number }
export declare function buildRecentOriginalLedger(index: any, options?: Record<string, unknown>): any

export function historyMatchExcerpt(raw: string, terms: string[], query?: string, limit?: number): {content:string;contentOffset:number;contentLength:number;nextOffset:number|null}
