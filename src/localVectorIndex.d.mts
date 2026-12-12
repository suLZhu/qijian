import type {EmbeddingTarget,MemoryModelSlot} from './memoryModels.mjs'
export function vectorIndexKey(slot?:MemoryModelSlot|null):string
export function canVectorizeMemoryQuery(text:unknown):boolean
export function hasIndexedMemory(records: readonly {embedModel?: string;embedding?: number[]|null}[],key:string):boolean
export function indexLocalMemoryVectors(input:{person:string;target:EmbeddingTarget|null;key:string;
 eligible?:(record:any)=>boolean;stillCurrent?:()=>boolean}):Promise<{indexed:number;remaining:number}>
