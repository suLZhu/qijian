export function acquireRestoreWriteGate(reason?:string):()=>void
export function isRestoreWriteGateActive():boolean
export function restoreWriteGateInfo():{reason:string;since:number}|null
export function restoreWriteGateError():Error&{code:string}
export function assertNoRestoreWriteGate():void
export function markRestoreCommittedAwaitingReload():void
export function isRestoreCommittedAwaitingReload():boolean
export function clearRestoreCommittedForTests():void
export function restoreCommittedError(action?:string):Error&{code:string}
export const RESTORE_JOURNAL_KEY:string
export function beginRestoreJournal(storage:any,info?:{mode?:string;scope?:'full'|'partial'}):string
export function clearRestoreJournal(storage:any,id:string,opts?:{scope?:'full'|'partial';completed?:boolean}):boolean
export function readRestoreJournal(storage:any):{id:string;at?:number;mode?:string;corrupt?:boolean}|null
export function leftoverRestoreJournal(storage:any):{id:string;at?:number;mode?:string;corrupt?:boolean}|null
export function restoreJournalError(action?:string):Error&{code:string}
export function orphanRestoreJournal():void
export function assertNoLeftoverRestoreJournal(storage:any,action?:string,options?:{restoreBypass?:boolean}):void
export function abandonRestoreJournal(storage:any,opts?:{acknowledged?:boolean}):{id:string;[key:string]:unknown}|null
export function restoreJournalStatus(storage:any):{present:boolean;leftover:boolean;active:boolean;entry:any}

export function ordinaryRestoreWriteError(storage:any,action?:string): (Error&{code:string})|null
