export function keepAliveAvailable():boolean
export function anyMasterEnabled(storage?:any):boolean
export function deriveKeepAliveState(status:any):{kind:string;message:string;running?:boolean}
export function keepAliveStatus():Promise<any>
export function setKeepAliveEnabled(enabled:boolean,storage?:any):Promise<any>
export function syncKeepAliveMaster(storage?:any):Promise<any>
export function openKeepAliveNotificationSettings():Promise<any>
