import type {MemoryRecallContext} from './memoryPrivacy.mjs'
import type {EmotionState} from './emotionState.mjs'
import type {MemoryRecord} from './memoryGovernance'
export const RECALL_QUOTA:{recent:number;facts:number;stable:number;unfinished:number}
export const REPEAT_WEIGHT_HALF_LIFE_MS:number
export function decayedRepeatWeight(record:any,now?:number):number
export function recallCooldownFactor(record:any,now:number,strong:boolean):number
export function recallTimeFactor(time:number,now?:number):number
export function selectMemoryRecall(records:MemoryRecord[], query:string, options:{assistantId?:string;privacyContext?:MemoryRecallContext;now?:number;timeZone?:string;vector?:unknown;cosine?:(a:unknown,b:unknown)=>number;model?:string;sessionId?:string;budget?:number;queryEmotion?:EmotionState|null;render?:(record:MemoryRecord)=>string;quota?:Partial<typeof RECALL_QUOTA>;cooldownMap?:Record<string,number>|null;ignoreCooldown?:boolean}):{hits:{record:MemoryRecord;channel:string;reason:any;tier:string;penalty:number;content:string;tokens:number}[];cooledSourceIds:string[];tokens:number;terms:string[];quota:typeof RECALL_QUOTA;filtered:{id:string;title:string;channel:string;score:number;reason:string}[];candidateHits:{id:string;title:string;channel:string;score:number;selected:boolean}[]}
