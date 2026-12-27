export declare const BACKGROUND_BUDGET_KEY: string
export declare const DEFAULT_BACKGROUND_DAILY_TOKENS: number
export declare function isInfrastructureUsage(usage: unknown): boolean
export declare function readBackgroundBudget(storage: Storage): { dailyTokens: number; notifiedDay: string }
export declare function writeBackgroundBudget(storage: Storage, patch: { dailyTokens?: number; notifiedDay?: string }): { dailyTokens: number; notifiedDay: string }
export type BackgroundUsageToday = {
  day: string; calls: number; tokens: number; unknownCalls: number
  estimatedTokens: number; failedCalls: number; dailyTokens: number; over: boolean
  byTrigger: Array<{ label: string; calls: number; tokens: number; unknownCalls: number; estimatedTokens: number; failedCalls: number }>
}
export declare function backgroundUsageToday(storage: Storage, person: string, options?: { now?: number; timeZone?: string }): BackgroundUsageToday
export declare function noteBackgroundBudget(storage: Storage, person: string, options?: { now?: number; timeZone?: string }): boolean
