export const OPERIT_MAX_FILE_BYTES: number
export type OperitChat = {id:string; title:string; messages:Array<{id:string; role:'user'|'assistant'; content:string; at?:string; privacyLevel?:'L3_intimate'}>; updatedAt:string; privacyLevel?:'L3_intimate'}
export type OperitMemory = {id:string; title:string; content:string; category:string; keywords:string; occurredAt:string; createdAt:string; updatedAt:string; privacyLevel?:'L3_intimate'}
export type OperitResult = {added:number; skipped:number; activated?:number}
export type OperitPreview =
  | {kind:'chats'; chats:OperitChat[]; messages:number; omitted:number; skip:number; redactions:number}
  | {kind:'memories'; memories:OperitMemory[]; links:number; skip:number; redactions:number}
export function redactOperitSecrets(value:unknown):{content:string; redactions:number}
export function operitDialogueText(value:unknown):string
export function parseOperitExport(raw:string): OperitPreview
export function protectOperitChats(chats:OperitChat[], enabled:boolean):OperitChat[]
export function appendOperitChats<T extends {id:string}>(current:Record<string,T[]>, person:string, imported:T[]): OperitResult & {conversations:Record<string,T[]>}
export function importOperitMemories(person:string, imported:OperitMemory[], db?:IDBDatabase): Promise<OperitResult>

export function activatePreviouslyImportedMemories(person:string,db?:IDBDatabase,stillCurrent?:()=>boolean):Promise<{activated:number;complete:boolean}>
