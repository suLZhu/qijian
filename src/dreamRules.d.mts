import type {ProfileTrait} from './dreamStore.mjs'
import type {MemorySourceConversation} from './memorySource.mjs'
export const DREAM_IDLE_MS: number
export function isDreamQuery(text:string):boolean
export function collectDreamEvidence(conversations:MemorySourceConversation[],limit?:number):{id:string;sessionId:string;role:string;content:string;at:string}[]
export function proceduralContext(traits:ProfileTrait[],query:string):ProfileTrait[]
