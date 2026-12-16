import type { Vendor } from './vendors.mjs'
import type { HearingConfig } from './hearingProtocol.mjs'
export type RealtimeAsrConfig={url:string;key:string;model:string;language:string}
export function realtimeTranscriptionConfig(vendor:Vendor|undefined,config:HearingConfig|undefined):RealtimeAsrConfig|null
export function pcm16Base64(float32:Float32Array,inputRate:number,outputRate?:number):string
export function openRealtimeTranscription(config:RealtimeAsrConfig,WebSocketImpl?:typeof WebSocket):{sendAudio:(base64:string)=>void;commit:(timeoutMs?:number)=>Promise<string>;close:()=>void}|null
