export const INJECTION_COOLDOWN_KEY:string
export const INJECTION_COOLDOWN_MS:number
export function readInjectionCooldown(storage?:Storage):Record<string,number>
export function coolingSince(map:Record<string,number>,id:string,now?:number,windowMs?:number):number
export function injectionCooling(map:Record<string,number>,id:string,options?:{now?:number;query?:string;explicit?:boolean;windowMs?:number;updatedAt?:string}):boolean
export function recordInjectionCooldown(storage:Storage|undefined,ids:string|string[],options?:{now?:number}):{ok:boolean;recorded:number;error?:string}
