export const CHAT_STORE_MARKER: string
export const CHAT_CONVERSATIONS: string
export const CHAT_ACTIVE: string
export const CHAT_MESSAGES: string
export const CHAT_KEYS: string[]
export const GROUP_CHAT_KEY_PREFIX: string
export const GROUP_REPLY_KEY_PREFIX: string
export const GROUP_CHAT_EVENT: string
export type GroupChatRecord={id:string;legacyGroupKey?:string;memberIds?:string[];messages:any[];replyPrefs?:any;version?:number;generation?:number}
export function largeChatEnabled(storage?: Storage): boolean
export function largeChatPending():boolean
export function groupChatPending():boolean
export function isChatQuota(error:unknown):boolean
export function warmupLargeChats():Promise<void>
export function noteActiveConversationIds(activeConversationIds:Record<string,string>):void
export function currentLargeChats():{conversations:Record<string,any[]>;activeConversationIds: Record<string,string>}|undefined
export function currentGroupChat():GroupChatRecord|undefined
export function isGroupConversationId(id:unknown):boolean
export function saveGroupChat(group:GroupChatRecord,options?:{restoreBypass?:boolean;baseMessages?:any[]}):Promise<GroupChatRecord>
export function mutateGroupChat(mutator:(group:GroupChatRecord|undefined)=>GroupChatRecord|null,options?:{restoreBypass?:boolean}):Promise<GroupChatRecord|undefined>
export function purgeChatPreviousGenerations():Promise<void>
export function cleanupResidualChatCopies(storage?:Storage):Promise<void>
export function validConversationsShape(conversations:unknown):boolean
export function validChatRowShape(row:unknown):boolean
export function validGroupShape(group:unknown):boolean
export function readChatStorage(key:string,storage?:Storage):string|null
export function stripChatSnapshot(state:any):any
export function durableSnapshot(state:any):any
export function saveLargeChats(conversations:Record<string,any[]>,activeConversationIds:Record<string,string>,options?:{restoreBypass?:boolean}):Promise<{conversations:Record<string,any[]>;activeConversationIds:Record<string,string>}>
export function largeChatWarmupError():unknown
export function largeChatGroupWarmupError():unknown
export function __resetLargeChatForTests():void
export function reserveChatMarker():void
export function applyLargeChatRestore(storage:Storage,values:Record<string,string>,allowMigration?:boolean,force?:boolean,options?:{mergeGroup?:boolean;clearMissingGroup?:boolean}):Promise<{values:Record<string,string>;privateRestored?:boolean;groupRestored?:boolean;rollback?:()=>Promise<void>}>
export function stripInlineAttachmentPreviews(conversations:any):number
