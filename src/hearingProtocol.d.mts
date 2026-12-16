import type { Vendor } from './vendors.mjs'
export type HearingConfig = { model:string;path:string;mode:'transcribe'|'understand';language?:string;prompt?:string }
export const DEFAULT_HEARING_PATH:string
export const HEARING_PROMPT_MAX:number
export function hearingModelPresets(vendor?:Vendor):{value:string;label:string}[]
export function validateHearingConfig(vendor:Vendor|undefined,config:HearingConfig):void
export function recognizeAudio(options: { vendor:Vendor; config:HearingConfig; file:File; signal?:AbortSignal; onAttempt?:()=>void; fetchImpl?:typeof fetch }): Promise<{text:string;usage:any;status:number}>
export function hearingProviderDefaults(vendor?:Vendor):{provider:string;path:string;model:string;realtime:boolean}
export function hearingUrl(vendor:Vendor,path:string):URL
