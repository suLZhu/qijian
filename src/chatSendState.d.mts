export const STREAM_FINISH_GRACE_MS:number
export type ChatStreamEndTracker={
  readonly finished:boolean
  readonly finishReason:string
  noteChunk(chunk:unknown):boolean
  expired():boolean
  idleBudgetMs(defaultMs:number):number
}
export function createChatStreamEndTracker(options?:{graceMs?:number;now?:()=>number}):ChatStreamEndTracker
export function shouldResetStuckSend(input?:{wasBusyAtEntry?:boolean;hasAbortEntry?:boolean}):boolean
