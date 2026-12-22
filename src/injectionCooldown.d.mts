export const INJECTION_COOLDOWN_KEY:string
export const INJECTION_COOLDOWN_MS:number
export function readInjectionCooldown(storage?:Storage):Record<string,number>
export function coolingSince(map:Record<string,number>,id:string,now?:number,windowMs?:number):number
export function injectionCooling(map:Record<string,number>,id:string,options?:{now?:number;query?:string;explicit?:boolean;windowMs?:number;updatedAt?:string}):boolean
export function recordInjectionCooldown(storage:Storage|undefined,ids:string|string[],options?:{now?:number}):{ok:boolean;recorded:number;error?:string}
export function scopedCooldownIds(person:string,ids:string|string[]):string[]
export function scopedCooldownMap(map:Record<string,number>,person:string):Record<string,number>
export function groupCooldownMap(map:Record<string,number>,members:string[]):Record<string,number>
export function groupTurnCooldownMap(map:Record<string,number>,speaker:string):Record<string,number>
export function groupTurnCooldownIds(speaker:string,ids:string|string[]):string[]
export function recordGroupTurnInjection(storage:Storage|undefined,speaker:string,ids:string|string[],options?:{now?:number}):{ok:boolean;recorded:number;error?:string}
export type DeferredInjectionAccounting={
 collect(ids:string|string[],options?:{surface?:string;content?:string;marker?:string}):number
 commit(options?:{success?:boolean;sentText?:string;at?:number}):{ok:boolean;recorded:number;recordedIds?:string[];skipped:string[];error?:string;discarded?:boolean;alreadySettled?:string}
 discard():{ok:boolean;recorded:number;skipped:string[];discarded:boolean}
 readonly pendingIds:string[]
 readonly settled:string|null
}
export function createDeferredInjectionAccounting(options?:{storage?:Storage;person?:string;onError?:(info:{surface:string;ids:string[];error?:string})=>void;now?:number}):DeferredInjectionAccounting
export function cooldownMapExcluding(map:Record<string,number>,ids:string|string[]):Record<string,number>
