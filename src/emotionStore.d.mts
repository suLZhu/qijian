import type {EmotionState} from './emotionState.mjs'
type Partition = {workspaceId:string;userId:string;personaVersion:string}
export const EMOTION_UPDATED: string
export function saveTurnEmotion(input:{assistantId:string;sessionId:string;assistantMessageId:string;turnOrder:number;state:EmotionState;partition?:Partition},db?:IDBDatabase):Promise<boolean>
export function readLatestEmotion(assistantId:string,db?:IDBDatabase,partition?:Partition):Promise<EmotionState|null>
export function restoreTurnEmotions(rows:unknown):Promise<() => Promise<unknown>>
