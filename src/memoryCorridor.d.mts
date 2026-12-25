import type {MemoryRecord} from './MemoryCorridor'
export type CorridorGroup={key:string;label:string;records:MemoryRecord[]}
export function corridorRecordDate(record:MemoryRecord):Date|null
export function groupCorridorMemories(records:MemoryRecord[],query?:string):CorridorGroup[]
