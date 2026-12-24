export const STREAM_FINISH_GRACE_MS:number
export const STREAM_FINISH_MAX_TAIL_MS:number
export const STREAM_TOOL_TAIL_GRACE_MS:number
export const STREAM_MAX_DELTA_CHARS:number
export type ChatStreamEndTracker={
  readonly finished:boolean
  readonly finishReason:string
  readonly capped:boolean
  readonly deltaChars:number
  noteChunk(chunk:unknown):boolean
  expired():boolean
  idleBudgetMs(defaultMs:number):number
}
export function createChatStreamEndTracker(options?:{graceMs?:number;maxTailMs?:number;toolTailGraceMs?:number;maxDeltaChars?:number;now?:()=>number}):ChatStreamEndTracker
export function runWithPipelineTimeout<T>(run:(signal:AbortSignal)=>Promise<T>,options:{timeoutMs:number;signal?:AbortSignal;label?:string}):Promise<T>
export function shouldResetStuckSend(input?:{wasBusyAtEntry?:boolean;hasAbortEntry?:boolean}):boolean
