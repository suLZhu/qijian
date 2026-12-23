import type { RouteRequestParams } from './modelRoutes.mjs'
type Source = { model: string; vendorId: string; vendor: string; site?: string; subscription: boolean }
type VendorName = { id: string; name: string }
export type LedgerRound = Source & { promptTokens?: number; completionTokens?: number; cachedTokens?: number; cacheReadTokens?: number }
export type UsageRow = { key: string; source: string; model: string; vendor: string; subscription: boolean; identified: boolean; sites: string[]; calls: number; tokens: number; promptTokens: number; completionTokens: number; cachedTokens: number; lastAt: string }
export declare function usageSite(endpoint: unknown): string
export declare function requestUsageSource(headers: Headers, options: { routed: boolean; routes?: RouteRequestParams[]; direct: { model: string; vendorId?: string; vendor?: string; endpoint?: string; subscription: boolean }; vendors?: VendorName[] }): Source
export declare function usageRows(conversations: unknown[], vendors?: VendorName[]): UsageRow[]
export declare function groupUsageRows(rows: UsageRow[]): Array<{key: string; vendor: string; identified: boolean; subscription: boolean; rows: UsageRow[]}>
export declare const MEDIA_USAGE_CHANGED: string
export declare function readMediaUsage(storage:Storage,person:string):unknown[]
export declare function recordMediaUsage(storage:Storage,person:string,usage:unknown):void
export declare function mediaUsageKey(person:string):string
export declare function readMediaUsageState(storage:Storage,person:string):{rows:unknown[];corrupt:boolean;corruptBackupKey?:string}
export type UsageCallRow = { id:string; at:string; kind:string; assistantId:string; vendorId:string; vendorName:string; site:string; model:string; responseModel:string|null; promptTokens:number|null; completionTokens:number|null; cacheTokens:number|null; subscription:boolean; ok:boolean|null; status:number|null; latencyMs:number|null; cost:null; costSource:'unknown'; currency:string; balanceAfter:null; balanceChange:null }
export declare function usageCallRows(mediaByAssistant:Record<string,unknown[]>,vendors?:VendorName[]):UsageCallRow[]
