import type {MemoryRecord} from './memoryGovernance'
type SourceMessage = { nonFactual?: boolean; id?: string; at?: string; role: string; content: string }
export type MemorySourceConversation = { id: string; messages: SourceMessage[] }
export function memorySourceWindow(record: MemoryRecord, person: string, conversations: MemorySourceConversation[], before?: number, after?: number, limit?: number): { messages: SourceMessage[]; at?: string; moreBefore: boolean; moreAfter: boolean; omitted: number } | null
export function relativeMemoryTime(at?: string, now?: number): string
export function absoluteMemoryDate(at?: string, now?: number): string
export function memoryEvidenceMessage(conversations:MemorySourceConversation[],ref:{sessionId:string;id:string}):SourceMessage|null
