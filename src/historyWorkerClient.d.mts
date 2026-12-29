export function backgroundHistoryIndex(scope:string,conversations:any[],cores:any[],members?:any[]):any
export function warmHistoryIndex(scope:string,conversations:any[],cores:any[]):Promise<any>
export function searchHistoryInWorker(scope:string,conversations:any[],cores:any[],query:any,options:any,members?:any[]):Promise<any>
export function searchUserHistoryInWorker(input:any):Promise<{hits:import('./chatSearch.mjs').ChatSearchHit[];total:number;truncated:boolean}>
export function releaseUserHistoryIndex():void

export function invalidateHistoryIndexes():void
