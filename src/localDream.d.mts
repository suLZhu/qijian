import type { MemorySourceConversation } from './memorySource.mjs'
import type { LocalAuto } from './memoryLocalOrganize.mjs'
export function runLocalDream(input:{person:string;conversations:MemorySourceConversation[];schedule:LocalAuto;
 manual?:boolean;readCurrentEvidence?:()=>MemorySourceConversation[];}):Promise<{mode:'local';status:'success'|'queued';reason:string}|null>
