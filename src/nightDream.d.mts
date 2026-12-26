export type MemorySourceConversation = {id:string;messages?:{id?:string;role?:string;content?:string;at?:number|string;createdAt?:string|number;nonFactual?:boolean}[];[key:string]:unknown}
import type { DreamSchedule } from './dreamRules.mjs'
export type DreamMaterial = {kind:'chat'|'memory';sessionId?:string;id:string;role?:string;at:number;text:string;bucket?:string}
export function dreamMaterialPool(conversations:MemorySourceConversation[],memories:unknown[],now:number,options?:{memoryState?:unknown}):DreamMaterial[]
export function selectDreamMaterial(pool:DreamMaterial[],now:number,random?:()=>number,limit?:number):DreamMaterial[]
export function buildDreamMessages(input:{name?:string;persona?:string;userContext?:string;material:DreamMaterial[];day?:string|null}):{role:string;content:string}[]
export function parseDreamReply(raw:unknown):{title:string;monologue:string;summary:string}|null
export function dreamTraceContext(notes:unknown[],now?:number):string
export const DREAM_TRACE_MAX_AGE_MS:number
export type DreamTraceNote={id:string;createdAt:number;summary?:string;monologue?:string;title?:string;[key:string]:unknown}
export function isDreamTraceConsumed(storage:Storage|undefined,assistantId:string,noteId:string):boolean
export function markDreamTraceConsumed(storage:Storage|undefined,assistantId:string,noteId:string):boolean
export function peekDreamTraceNote(notes:unknown[],options?:{now?:number;assistantId?:string;storage?:Storage}):DreamTraceNote|null
export function takeDreamTrace(notes:unknown[],options?:{now?:number;assistantId?:string;storage?:Storage;eligible?:boolean}):{note:DreamTraceNote;text:string;summary:string}|null
export function runNightDream(input:{person:string;conversations:MemorySourceConversation[];memories?:unknown[];
 schedule:Partial<DreamSchedule>;manual?:boolean;generate:(messages:{role:string;content:string}[])=>Promise<string|{content:string;finishReason?:string}>;
 name?:string;persona?:string;userContext?:string;readCurrentConversations?:()=>MemorySourceConversation[];memoryState?:unknown;
}):Promise<{mode:'night-dream';status:'success'|'queued';reason:string;material?:number}|null>
