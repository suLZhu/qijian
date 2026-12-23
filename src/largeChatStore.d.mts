export const CHAT_STORE_MARKER: string
export const CHAT_CONVERSATIONS: string
export const CHAT_ACTIVE: string
export const CHAT_MESSAGES: string
export const CHAT_KEYS: string[]
export function largeChatEnabled(storage?: Storage): boolean
export function largeChatPending():boolean
export function isChatQuota(error:unknown):boolean
export function warmupLargeChats():Promise<void>
export function noteActiveConversationIds(activeConversationIds:Record<string,string>):void
export function currentLargeChats():{conversations:Record<string,any[]>;activeConversationIds: Record<string,string>}|undefined
export function readChatStorage(key:string,storage?:Storage):string|null
export function stripChatSnapshot(state:any):any
export function durableSnapshot(state:any):any
export function saveLargeChats(conversations:Record<string,any[]>,activeConversationIds:Record<string,string>,options?:{restoreBypass?:boolean}):Promise<{conversations:Record<string,any[]>;activeConversationIds:Record<string,string>}>
export function largeChatWarmupError():unknown
export function __resetLargeChatForTests():void

export function reserveChatMarker():void
export function applyLargeChatRestore(storage:Storage,values:Record<string,string>,allowMigration?:boolean):Promise<{values:Record<string,string>;rollback?:()=>Promise<void>}>
export function stripInlineAttachmentPreviews(conversations:any):number
