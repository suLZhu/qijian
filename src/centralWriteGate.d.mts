export const CENTRAL_BYPASS_REASONS:Set<string>
export type CentralWriteOptions={
  bypass?:'restore'|'journal'|'safety'|'diagnostic'|'rollback'
  skipCorruptGuard?:boolean
  validate?:(value:any)=>boolean
  guardValue?:any
  onNotice?:(message:string)=>void
  onError?:(error:any)=>void
}
export function centralWriteError(storage:any,action?:string):(Error&{code:string})|null
export function centralAssertNoLeftover(storage:any,action?:string,options?:{restoreBypass?:boolean}):void
export function centralSet(storage:any,key:string,value:any,options?:CentralWriteOptions):boolean
export function centralRemove(storage:any,key:string,options?:CentralWriteOptions):boolean
export function tryCentralSet(storage:any,key:string,value:any,options?:CentralWriteOptions):boolean
