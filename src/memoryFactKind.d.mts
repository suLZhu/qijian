import type {MemoryRecord} from './memoryGovernance'
export type FactKind = 'fact' | 'joke' | 'hypothesis' | 'mood' | 'changed'
export type HighValueCandidate = {
  id?:string; kind?:string; factKind?:string; title?:string; content?:string; text?:string
  factKey?:string; keywords?:string; category?:string; scope?:string
  sensitive?:boolean; sensitivity?:string; confidence?:number; expiresAt?:string; occurredAt?:string
  evidence?:{sessionId?:string;messageId?:string;quote?:string;at?:string}
  event?:{id?:string;title:string;status?:string;nodeText?:string;nodeKind?:string;at?:string}
}
export const FACT_KINDS: readonly FactKind[]
export const FACT_KIND_LABEL: Record<FactKind,string>
export const MOOD_DEFAULT_TTL_MS: number
export function normalizeFactKind(value:unknown):FactKind|null
export function recordFactKind(record:unknown):FactKind
export function factKindRecallable(record:unknown,now?:number):boolean
export function isSensitiveMemory(record:unknown):boolean
export function sensitiveRecallAllowed(record:unknown,options?:{channel?:string;keywordHit?:boolean;topicHit?:boolean}):boolean
export function applyHighValueCandidates(rows:MemoryRecord[],candidates:HighValueCandidate[],options:{person:string;now?:number;idFactory?:()=>string}):{rows:MemoryRecord[];created:MemoryRecord[];superseded:MemoryRecord[];skipped:{candidate:HighValueCandidate;reason:string}[]}
export function normalizeFactKey(value:unknown):string|null
export function hasRedactedPlaceholder(text:unknown):boolean
