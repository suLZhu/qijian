export type MidTermSourceRef = {sessionId:string;messageId:string;date?:string;role?:'user'|'assistant'}
export type MidTermEvent = {text:string;at?:string;sourceRefs:MidTermSourceRef[]}
export type MidTermDay = {date:string;detail:string;highlights:string[];events:MidTermEvent[];sourceRefs:MidTermSourceRef[];manual:{detail:boolean;highlights:boolean};manualEditedAt?:number;updatedAt:number}
export type MidTermState = {version:1;cursor:number;cursorKeys?:string[];bootstrapped:boolean;lastRunAt:number;nextAttemptAt:number;lastCheckAt:number;emptyStreak:number;lastStatus:string;lastError:string;lastSuccessAt:number;incompleteStreak:number;backlog:boolean;missingDates:string[];corrupt?:boolean;days:Record<string,MidTermDay>}
export const MID_TERM_KEY:string
export const MID_TERM_DAYS:number
export const MID_TERM_BUDGET_TOKENS:number
export function estimateMidTermTokens(text:unknown):number
export function midTermDayKey(at:number|string|Date,timeZone?:string):string
export function shiftDayKey(dayKey:string,delta:number):string
export function normalizeMidTermDay(raw:unknown,date:string):MidTermDay|null
export function normalizeMidTermState(raw:unknown):MidTermState
export function readMidTermState(person:string,storage?:Storage):MidTermState
export function writeMidTermState(person:string,state:MidTermState,storage?:Storage):MidTermState
export function pruneMidTermDays(state:MidTermState,now?:number,timeZone?:string):MidTermState
export function applyMidTermDayUpdate(state:MidTermState,update:Partial<MidTermDay>&{date:string;detailProvided?:boolean;highlightsProvided?:boolean;eventsProvided?:boolean},now?:number):MidTermState
export function correctMidTermDay(person:string,date:string,patch:{detail?:string;highlights?:string[];restoreAuto?:boolean},options?:{now?:number;storage?:Storage}):MidTermDay|null
export function listMidTermDays(person:string,options?:{now?:number;timeZone?:string;storage?:Storage;days?:number}):MidTermDay[]
export function midTermEventIndex(person:string,options?:{now?:number;timeZone?:string;storage?:Storage;days?:number}):(MidTermEvent&{date:string})[]
export function searchMidTermIndex(person:string,query:string,options?:{limit?:number;now?:number;timeZone?:string;storage?:Storage;days?:number}):(MidTermEvent&{date:string})[]
export function buildMidTermContext(person:string,options?:any):string
export function buildMidTermSelection(person:string,options?:any):{context:string;ids:string[]}
