import type {MemorySourceConversation} from './memorySource.mjs'
import type {MemoryModelSlot} from './memoryModels.mjs'
import type {collectDreamEvidence,DreamSchedule} from './dreamRules.mjs'
export const DREAM_UPDATED: string
export function runDreamJob(input:{
 person:string;conversations:MemorySourceConversation[];manual?:boolean;lastActivity?:number;schedule?:DreamSchedule;
 preferred?:MemoryModelSlot;allowFallback?:boolean;probeEmbedding?:()=>Promise<boolean>;
 request:(body:{stream:boolean;temperature?:number;messages:{role:string;content:string}[]},slot:MemoryModelSlot|undefined,trigger:string,signal:AbortSignal)=>Promise<Response>;
 readCurrentEvidence?:()=>ReturnType<typeof collectDreamEvidence>;
}):Promise<{mode:'full'|'basic'|'offline';status:'success'|'queued';reason:string}|null>
