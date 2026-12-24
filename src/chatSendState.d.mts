export const STREAM_FINISH_GRACE_MS:number
export const STREAM_FINISH_MAX_TAIL_MS:number
export const STREAM_TOOL_TAIL_GRACE_MS:number
export const STREAM_MAX_DELTA_CHARS:number
export function toolArgsChars(tools:Array<{id?:string;name?:string;args?:string}>):number
export function assertToolArgsWithinCap(tools:Array<{id?:string;name?:string;args?:string}>,maxChars?:number):void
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
export function runWithPipelineTimeout<T>(run:(signal:AbortSignal)=>Promise<T>,options:{timeoutMs:number;signal?:AbortSignal;label?:string;setTimeoutImpl?:typeof setTimeout;clearTimeoutImpl?:typeof clearTimeout}):Promise<T>
export const MCP_TOOL_TIMEOUT_DEFAULT_MS:number
export const MCP_TOOL_TIMEOUT_MIN_MS:number
export const MCP_TOOL_TIMEOUT_MAX_MS:number
export function resolveMcpToolTimeoutMs(...candidates:Array<number|string|{timeoutMs?:unknown;timeout_ms?:unknown;timeoutSeconds?:unknown;timeout_seconds?:unknown}|null|undefined>):number
export function shouldResetStuckSend(input?:{wasBusyAtEntry?:boolean;hasAbortEntry?:boolean}):boolean
