export const CIRCLE_CHAT_KEY: string
export function circleGroupKey(assistants:{id:string}[]):string
export function circleConversationFor(rows:unknown,groupKey:string):{id:string;title:string;messages:{id:string;at:string;role:string;content:string}[]}|null
export function readCircleConversation(assistants:{id:string}[],storage?:{getItem(key:string):string|null}):ReturnType<typeof circleConversationFor>
export function conversationsWithCircle<T>(conversations:T[],assistants:{id:string}[],storage?:{getItem(key:string):string|null}):(T|NonNullable<ReturnType<typeof circleConversationFor>>)[]
export function labelledPrivateConversations<T>(conversations:T[],assistant:{id:string;name?:string}):T[]
export function conversationsForCircle(conversationsByAssistant:Record<string,unknown[]>,assistants:{id:string;name?:string}[],storage?:{getItem(key:string):string|null}):unknown[]
export function circleConversationId(assistants:{id:string}[]):string
export function isGroupConversationId(id:unknown):boolean
export function readCircleRows(assistants:{id:string}[],storage?:{getItem(key:string):string|null}):{rows:any[];conversationId:string;legacyGroupKey:string;fromStore:boolean}
export function appendCircleRow(assistants:{id:string}[],row:any):Promise<string>
