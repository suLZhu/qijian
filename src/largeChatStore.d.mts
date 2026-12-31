export const CHAT_STORE_MARKER: string
export const CHAT_CONVERSATIONS: string
export const CHAT_ACTIVE: string
export const CHAT_MESSAGES: string
export const CHAT_KEYS: string[]
export const GROUP_CHAT_KEY_PREFIX: string
export const GROUP_REPLY_KEY_PREFIX: string
export const GROUP_CHAT_EVENT: string
export const CHAT_ARCHIVE_EVENT:string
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
export function saveGroupChat(group:GroupChatRecord,options?:{restoreBypass?:boolean;complete?:boolean;freeze?:boolean;baseMessages?:any[]}):Promise<GroupChatRecord>
export function mutateGroupChat(mutator:(group:GroupChatRecord|undefined)=>GroupChatRecord|null,options?:{restoreBypass?:boolean;complete?:boolean;freeze?:boolean}):Promise<GroupChatRecord|undefined>
export function purgeChatPreviousGenerations():Promise<void>
export function cleanupResidualChatCopies(storage?:Storage):Promise<void>
export function validConversationsShape(conversations:unknown):boolean
export function validChatRowShape(row:unknown):boolean
export function validGroupShape(group:unknown):boolean
export function readChatStorage(key:string,storage?:Storage):string|null
export function stripChatSnapshot(state:any):any
export function saveLargeChats(conversations:Record<string,any[]>,activeConversationIds:Record<string,string>,options?:{restoreBypass?:boolean;complete?:boolean;freeze?:boolean}):Promise<{conversations:Record<string,any[]>;activeConversationIds:Record<string,string>}>
export function largeChatWarmupError():unknown
export function largeChatGroupWarmupError():unknown
export function groupChatHydrated():boolean
export function __resetLargeChatForTests():void
export function reserveChatMarker():void
export function applyLargeChatRestore(storage:Storage,values:Record<string,string>,allowMigration?:boolean,force?:boolean,options?:{mergeGroup?:boolean;clearMissingGroup?:boolean}):Promise<{values:Record<string,string>;privateRestored?:boolean;groupRestored?:boolean;rollback?:()=>Promise<void>}>
export function stripInlineAttachmentPreviews(conversations:any):number

export function readCompleteLargeChats():Promise<ReturnType<typeof currentLargeChats>>
export function readCompleteGroupChat():Promise<GroupChatRecord|undefined>
export function frozenChatCount(owner:string,id:string):number
export function frozenGroupCount(id:string):number
export function hasFrozenChatMessage(owner:string,id:string,messageId:string):boolean
export function hasFrozenGroupMessage(id:string,messageId:string):boolean
export function hasFrozenWorkflowReceipt(owner:string,taskRunId:string):boolean
export function freezeDueChatHistory(expected:unknown):Promise<void>
type FrozenPage={rows:any[];start:number;total:number}
export function readFrozenChatPage(owner:string,id:string,options?:{start?:number;count?:number;messageId?:string}):Promise<FrozenPage>
export function readFrozenGroupPage(id:string,options?:{start?:number;count?:number;messageId?:string}):Promise<FrozenPage>

export function readFrozenRecall(owners:string[],options?:{terms?:string[];range?:{from:number;to:number};rangeOnly?:boolean;refs?:{sessionId:string;refId:string}[];all?:boolean;substringQuery?:string;assetId?:string;signal?:AbortSignal}):Promise<{conversations:Record<string,any[]>;group:GroupChatRecord|null}>

export function hasFrozenPrivateSource(owner:string,record:unknown):boolean

export function frozenRecallVersion(owners:string[]):string
export function historyGenerationChanged():Error & {code:string}
