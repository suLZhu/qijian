export type MemoryAutoRulesConfig = {autoMerge:boolean; archiveAfterDays:number}
export const DEFAULT_ARCHIVE_DAYS: 90
export const MIN_ARCHIVE_DAYS: 7
export const MAX_ARCHIVE_DAYS: 3650
export function normalizeMemoryAutoRules(input?: unknown): MemoryAutoRulesConfig
export function planMemoryMaintenance(rows: unknown[], person:string, config:unknown, now?:number): {merge:{targetId:string;sourceId:string}[];archive:string[]}
