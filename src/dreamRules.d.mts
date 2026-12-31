export function isDreamQuery(text:string):boolean
export type DreamSchedule={dreamEnabled:boolean;dreamTime:string}
export function normalizeDreamSchedule(raw:unknown):DreamSchedule
export function dreamScheduledDay(config:Partial<DreamSchedule>|undefined,now?:number):string|null
