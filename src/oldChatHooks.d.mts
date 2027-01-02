import type {MemoryRecord} from './MemoryCorridor'
type Source={role?:string;at?:string;id?:string;content?:string;nonFactual?:boolean;taskRunId?:string;attachments?:unknown[]}
export function chooseChatLookupQuery(input:string,history?:Source[]):string
export function recurringTopicHooks(query:string):string[]
export function findOldChatHook(conversations:{id:string;messages:Source[]}[],query:string,ledger:MemoryRecord[]|null,options?:{sessionId?:string;now?:number;timeZone?:string;signal?:AbortSignal;deadlineMs?:number;excludeIds?:Set<string>}):Promise<string>

export function recentWindowBridge(conversations:any[],coreState:any,options?:{sessionId?:string;now?:number;excludeIds?:Set<string>;history?:any[];dedupeIds?:Set<string>}):string
