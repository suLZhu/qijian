export function snapshotVersion(message:any):any
export function messageVersionList(message:any):any[]
export function messageVersionIndex(message:any):number
export function messageVersionCount(message:any):number
export function withNewMessageVersion<T extends object>(message:T,patch:Record<string,unknown>):T
export function ensureMessageVersions<T extends object>(message:T):T
export function commitMessageVersion<T extends object>(message:T,patch?:Record<string,unknown>):T
export function switchMessageVersion<T extends object>(message:T,index:number):T
