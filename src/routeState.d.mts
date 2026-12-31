import type { ModelRoute } from './modelRoutes.d.mts'

export type RouteAggregateNode={id:string;vendorId:string;keyId:string;enabled:boolean;models:Record<string,string>}
export type RouteAggregate={id:string;name:string;logicalIds:string[];nodes:RouteAggregateNode[];cooldownMs:number;chain?:true}

export type RouteState = {
  aggregates:RouteAggregate[]
  aggregate:Record<string,string>
  direct:Record<string,string>
  routes: ModelRoute[]
  active: Record<string, string>
  fixed: Record<string, string>
}

export declare const ROUTE_STATE_KEY: string
export declare const ROUTES_STORAGE_KEY: string

export declare function normalizeRouteState(raw: unknown): RouteState
export declare function activeLogicalId(state: unknown, person: string, fallbackModelId?: string): string
export declare function fixedRouteId(state: unknown, person: string): string
export declare function selectLogicalModel(state: RouteState, person: string, logicalId: string): RouteState
export declare function setFixedRoute(state: RouteState, person: string, routeId: string): RouteState

export const MAX_AGGREGATE_GROUPS:number
export const MAX_AGGREGATE_NODES:number
export const MAX_AGGREGATE_MODELS:number
export const DEFAULT_ROUTE_COOLDOWN_MS:number
export const AGGREGATE_CHAIN_TARGET:string
export function normalizeRouteAggregate(raw:unknown):RouteAggregate|null
export function saveRouteAggregate(state:RouteState,group:RouteAggregate):RouteState
export function removeRouteAggregate(state:RouteState,id:string):RouteState
export function selectedAggregate(state:unknown,person:string):RouteAggregate|null
export function selectAggregateModel(state:RouteState,person:string,id:string,logicalId:string):RouteState

export function selectDirectModel(state:RouteState,person:string):RouteState
export function isDirectModel(state:unknown,person:string):boolean
export function migrateLegacyRoutes(state: RouteState, vendors: import('./vendors.mjs').Vendor[], makeId?: () => string, subscriptions?: unknown[]): {state: RouteState; vendors: import('./vendors.mjs').Vendor[]; migrated: number; groups: RouteAggregate[]; unmigrated: {logicalId:string;routeIds:string[];reason:string}[]; issues: {logicalId:string;groupName:string;reasons:string[]}[]}
