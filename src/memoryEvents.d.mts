import type {MemoryRecord} from './memoryGovernance'
import type {MemoryRecallContext} from './memoryPrivacy.mjs'
export type EventNode = {at:string;text:string;kind:string;status:'open'|'done';recordId:string;source?:string}
export type EventThread = {id:string;title:string;status:'open'|'done';nodes:EventNode[];recordIds:string[];latest:EventNode;startedAt:string;updatedAt:string}
export function deriveEventThreads(rows:MemoryRecord[],options?:{person?:string}):EventThread[]
export function eventProgressContext(rows:MemoryRecord[],person:string,query:string,options?:any):string
export function eventProgressSelection(rows:MemoryRecord[],person:string,query:string,options?:any):{context:string;ids:string[]}
export function mergeMidTermEvents(threads:EventThread[],days:{date:string;events:{text:string;at?:string}[]}[]):EventThread[]
