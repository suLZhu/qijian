export type MemoryPrivacyLevel = 'L1_general' | 'L2_personal' | 'L3_intimate'
export const INTIMATE_MEMORY_LEVEL: 'L3_intimate'
declare const marker: unique symbol
export type MemoryRecallContext = Readonly<{assistantId?:string;conversationId?:string;[marker]:never}>
type RecallTurn = {role:string;content?:string;assistantId?:string;conversationId?:string;at?:string;nonFactual?:boolean;taskRunId?:string;privacyLevel?:string;privacy_level?:string}
export function createMemoryRecallContext(input?:{assistantId?:string;conversationId?:string;history?:readonly RecallTurn[];text?:string;kind?:string}):MemoryRecallContext
export function allowsPrivateRecall(context:MemoryRecallContext|null|undefined,assistantId:string,conversationId?:string):boolean
export function isPrivateMemory(record:unknown):boolean
export function hasPrivateMemorySource(record:unknown,conversations:readonly unknown[]|undefined):boolean
export function memoryPrivacyLevel(record:unknown):MemoryPrivacyLevel|undefined

export function resolveTurnPrivacy(input?:{assistantId?:string;conversationId?:string;history?:readonly RecallTurn[];text?:string;batch?:readonly {text?:string;intentSource?:string;status?:string;createdAt?:number}[];foregroundDirect?:boolean;protectedIntent?:boolean;userAuthored?:boolean;sessionStartedAt?:number;now?:number}):{protectedTurn:boolean;allowRecall:boolean}

export function hasPrivateMemoryAnchor(anchor:any,conversations:readonly unknown[]):boolean
