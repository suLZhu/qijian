export type MemoryDebugHit = {id:string;title:string;channel:string;score:number|null;reason:string}
export type MemoryDebugRecord = {
  at:string; conversationId:string; query:string; terms:string[]
  layers:{name:string;text:string;tokens:number|null;truncated:boolean;originalChars:number}[]; layerTokens:number
  hits:MemoryDebugHit[]; selected:MemoryDebugHit[]
  filtered:{id:string;title:string;channel:string;score:number|null;reason:string}[]; durationMs:number|null
  vector:{enabled:boolean;source:string;model:string;rerankUsed:boolean;degraded:string}|null
}
export function memoryDebugKey(person:string):string
export function normalizeMemoryDebugRecord(raw:unknown):MemoryDebugRecord|null
export function readMemoryDebugRecords(storage:Pick<Storage,'getItem'>|null|undefined,person:string,limit?:number):MemoryDebugRecord[]
