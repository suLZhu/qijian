export function autonomyWakeAvailable():boolean
export function scheduleAutonomyWake(entries:Array<{assistantId:string;wakeAt:number;reason?:string}>):Promise<any>
export function autonomyWakeStatus():Promise<any>
export function openExactAlarmSettings():Promise<boolean>
