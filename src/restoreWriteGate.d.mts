export function acquireRestoreWriteGate(reason?:string):()=>void
export function isRestoreWriteGateActive():boolean
export function restoreWriteGateInfo():{reason:string;since:number}|null
export function restoreWriteGateError():Error&{code:string}
export function assertNoRestoreWriteGate():void
