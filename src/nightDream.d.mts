import type { MemorySourceConversation } from './memorySource.mjs'
import type { DreamSchedule } from './dreamRules.mjs'
export type DreamMaterial = {kind:'chat'|'memory';sessionId?:string;id:string;role?:string;at:number;text:string;bucket?:string}
export function dreamMaterialPool(conversations:MemorySourceConversation[],memories:unknown[],now:number,partition?:unknown):DreamMaterial[]
export function selectDreamMaterial(pool:DreamMaterial[],now:number,random?:()=>number,limit?:number):DreamMaterial[]
export function buildDreamMessages(input:{name?:string;persona?:string;userContext?:string;material:DreamMaterial[];day?:string|null}):{role:string;content:string}[]
export function parseDreamReply(raw:unknown):{title:string;monologue:string;summary:string}|null
export function dreamTraceContext(notes:unknown[],now?:number):string
export function runNightDream(input:{person:string;conversations:MemorySourceConversation[];memories?:unknown[];
 schedule:Partial<DreamSchedule>;manual?:boolean;generate:(messages:{role:string;content:string}[])=>Promise<string>;
 name?:string;persona?:string;userContext?:string;readCurrentConversations?:()=>MemorySourceConversation[];
}):Promise<{mode:'night-dream';status:'success'|'queued';reason:string;material?:number}|null>
