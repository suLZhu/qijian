import type {RouteRequestParams} from './modelRoutes.mjs'
type StorageLike=Pick<Storage,'getItem'|'setItem'>
export function readRouteHealth(storage:StorageLike,now?:number):Record<string,number>
export function refreshRouteHealth(routes:RouteRequestParams[],storage:StorageLike,now?:number):RouteRequestParams[]
export function observeRouteTrace(storage:StorageLike,header:string|null,routes:RouteRequestParams[],now?:number):string
export type RouteTraceAttempt={routeId:string;vendorId:string;vendorName:string;endpoint:string;model:string;ok:boolean;status:number;kind:string;retryable:boolean;latencyMs:number}
export function parseRouteTrace(header:string|null,routes:RouteRequestParams[]):RouteTraceAttempt[]
