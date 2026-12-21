import type {MemoryRecallContext} from './memoryPrivacy.mjs'
import type {MemoryLifecycle,MemoryRecord} from './memoryGovernance'
export function fetchAllMemoryRecords(person:string,lifecycle?:MemoryLifecycle,fetchApi?:typeof fetch, options?:{includeEmbedding?:boolean;recall?:boolean;trash?:boolean}):Promise<MemoryRecord[]>
export function fetchMemoryRecordsWithin(person:string,lifecycle?:MemoryLifecycle,options?:{signal?:AbortSignal;timeoutMs?:number;fetchApi?:typeof fetch;includeEmbedding?:boolean;recall?:boolean}):Promise<MemoryRecord[]>
export function rankMemoryRecords<T extends {title:string;content:string;keywords?:string;embedding?:number[];embedModel?:string}>(records:T[],query:string,queryVector:unknown,cosine:(a:unknown,b:unknown)=>number,queryModel?:string,options?:{assistantId?:string;privacyContext?:MemoryRecallContext;conversationId?:string}):Array<{record:T;score:number}>
export interface MemoryCandidateResult {records:MemoryRecord[]; complete:boolean; reason?:string; scanned?:number; fallback?:boolean; error?:string; truncated?:boolean; dropped?:number; eligible?:number; buckets?:Record<string,number>}
export function fetchMemoryCandidatesWithin(person:string,lifecycle?:MemoryLifecycle,options?:{query?:string;signal?:AbortSignal;timeoutMs?:number;fetchApi?:typeof fetch;includeEmbedding?:boolean;recall?:boolean;limit?:number;vectorScores?:Map<string,number>|Record<string,number>|null}):Promise<MemoryCandidateResult>
export const MEMORY_SEARCH_INCOMPLETE_NOTICE: string
