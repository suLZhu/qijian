import type {EmotionState} from './emotionState.mjs'
type Partition = {workspaceId:string;userId:string;personaVersion:string}
export const EMOTION_UPDATED: string
export function saveTurnEmotion(input:{assistantId:string;sessionId:string;assistantMessageId:string;turnOrder:number;state:EmotionState;partition?:Partition},db?:IDBDatabase):Promise<boolean>
export function readLatestEmotion(assistantId:string,db?:IDBDatabase,partition?:Partition,now?:number):Promise<EmotionState|null>
export function readLatestEmotionEntry(assistantId:string,db?:IDBDatabase,partition?:Partition):Promise<{state:EmotionState;turnOrder:number}|null>
export type RecentTurnEmotion = {at:number;state:EmotionState}
export function readRecentTurnEmotions(assistantId:string,since:number,db?:IDBDatabase,partition?:Partition,limit?:number):Promise<RecentTurnEmotion[]>
export function restoreTurnEmotions(rows:unknown):Promise<() => Promise<unknown>>
export function isCurrentEmotionReply(conversations:{id:string;messages:{id?:string;role:string;content:string;nonFactual?:boolean}[]}[],sessionId:string,messageId:string,answer:string):boolean
