import type {MemoryRecord} from './memoryGovernance'
export type LifePoint={kind:string;text:string;at:string;sessionId:string;messageId:string}
export type LifeThread={v:1;kind:string;startedAt:string;endedAt?:string;when?:string;occurrence?:string;hooks:string[];points:LifePoint[]}
type Msg={role:string;content:string;id?:string;at?:string;nonFactual?:boolean;taskRunId?:string;attachments?:unknown[]}
export function updateLifeMemory(person:string,message:Msg&{sessionId:string},options?:{db?:IDBDatabase;history?:Msg[];now?:number;timeZone?:string;stillCurrent?:()=>boolean;sourceAllowed?:(row:MemoryRecord)=>boolean}):Promise<MemoryRecord|null>
export function lifeMemoryContext(rows:MemoryRecord[],person:string,query:string,options?:any):string
export function lifeMemorySelection(rows:MemoryRecord[],person:string,query:string,options?:any):{context:string;ids:string[]}
