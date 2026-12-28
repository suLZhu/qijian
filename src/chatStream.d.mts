export const STREAM_PAINT_MS: number
export type StreamDelta = {content:string;reasoning:string;contentDelta:string;reasoningDelta:string}
export type StreamToolCall = {id:string;type:string;function:{name:string;arguments:string}}
export type ChatStreamResult = {content:string;reasoning:string;toolCalls:StreamToolCall[];finishReason:string}
export function createStreamPainter<T>(flush:(value:T)=>void,options?:{
  intervalMs?:number;now?:()=>number
  setTimeoutImpl?:typeof setTimeout;clearTimeoutImpl?:typeof clearTimeout
}):{queue:(value:T)=>void;flush:()=>void;cancel:()=>void;pending:boolean}
export function observeChatStreamUsage(response:Response,onUsage:(usage:Record<string,unknown>,meta:{ok:boolean})=>void):void
export function readChatStream(response:Response,options?:{
  onDelta?:(delta:StreamDelta)=>void
  onChunk?:(chunk:any)=>void
}):Promise<ChatStreamResult>
