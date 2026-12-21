export type BackgroundOutputResult = {ok:boolean;status:string;reason:string;cleaned:string[];value?:Record<string,unknown>;text?:string;missing?:string[]}
export function validateBackgroundOutput(raw:unknown,options?:{finishReason?:string;requiredKeys?:string[]}):BackgroundOutputResult
export function validateBackgroundText(raw:unknown,options?:{finishReason?:string;minLength?:number}):BackgroundOutputResult&{text:string}
export function stripBackgroundResidue(text:unknown):BackgroundOutputResult&{text:string}
export type BackgroundFailureState={failures:number;nextRetryAt:number;lastFailureAt:number;lastStatus:string;circuitOpen:boolean}
export function resetBackgroundFailure():BackgroundFailureState
export function nextBackgroundFailure(prev:unknown,options?:{now?:number;status?:string}):BackgroundFailureState
export function backgroundRetryGate(state:unknown,now?:number):{allowed:boolean;nextRetryAt:number;failures:number;circuitOpen:boolean}
export function readStreamChunkWithIdleTimeout(reader:{read():Promise<unknown>;cancel?:(reason?:unknown)=>unknown},idleMs?:number):Promise<any>
export const BACKGROUND_STREAM_IDLE_MS:number
export const BACKGROUND_BACKOFF_BASE_MS:number
export const BACKGROUND_BACKOFF_MAX_MS:number
export function isBackgroundRefusal(raw:unknown):boolean
export function isSensitiveSentence(sentence:unknown):boolean
export function redactSensitiveText(text:unknown):string
export function sanitizeBackgroundText(text:unknown):{text:string;removed:number}
export function sanitizeBackgroundItem(text:unknown):string
export function isRefusalText(text:unknown):boolean
