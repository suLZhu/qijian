export const LOCK_PLAY_KEY:string
export const LOCK_AUDIT_KEY:string
export const YANWEIXI:string
export const YANSHUO:string
export function lockPermissions(assistantId:string):{lock:boolean;unlock:boolean;query:boolean}
export const LOCK_PLAY_LINES:Readonly<Record<string,readonly string[]>>
export const LOCK_PLAY_FACES:readonly string[]
export function pickPlayLine(assistantId:string,recent?:number[],rand?:()=>number):{text:string;i:number;face:string}
export function readLockPlay(storage?:Storage):{enabled:boolean;groupKey:string}
export function writeLockPlay(patch:Partial<{enabled:boolean;groupKey:string}>,storage?:Storage):{enabled:boolean;groupKey:string}
export function recordLockAudit(entry:{action:string;assistantId?:string;app?:string;ok?:boolean;by?:string},storage?:Storage):any
export function readLockAudit(storage?:Storage):any[]
export function lockEventContext(event:any):string
export function crossUnlockGroupLine(input:{locker:string;unlocker:string;playEnabled:boolean;alreadySent?:boolean},rand?:()=>number):string|null
