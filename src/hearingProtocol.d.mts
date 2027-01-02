import type { Vendor } from './vendors.mjs'
export type HearingConfig = { model:string;path:string;mode:'transcribe'|'understand';language?:string;prompt?:string }
export function supportsAudioUnderstanding(vendor:Vendor|undefined,model:string):boolean
export function hearingChoice(saved:any,vendors?:Vendor[]):{vendor:string;model:string;analysis:boolean}
export function resolveRecognitionRoute(vendors:Vendor[],raw:unknown):{vendor:Vendor;config:HearingConfig & {vendor:string}}|null
export const DEFAULT_HEARING_PATH:string
export const HEARING_PROMPT_MAX:number
export function hearingModelPresets(vendor?:Vendor):{value:string;label:string}[]
export function validateHearingConfig(vendor:Vendor|undefined,config:HearingConfig):void
export function recognizeAudio(options: { vendor:Vendor; config:HearingConfig; file:File; signal?:AbortSignal; onAttempt?:()=>void; canSend?:()=>boolean; fetchImpl?:typeof fetch }): Promise<{text:string;usage:any;status:number}>
export function hearingProviderDefaults(vendor?:Vendor):{provider:string;path:string;model:string;realtime:boolean}
export function hearingUrl(vendor:Vendor,path:string):URL
export type AudioAnalysisConfig={enabled:boolean;vendor:string;model:string}
export const AUDIO_ANALYSIS_MAX_BYTES:number
export const AUDIO_OBSERVATION_MAX:number
export function normalizeAudioAnalysis(raw:unknown):AudioAnalysisConfig
export function configuredHearingAnalysis(vendors:Vendor[],saved:unknown):AudioAnalysisConfig
export function audioAnalysisUrl(vendor:Vendor,model:string):URL
export function validateAudioAnalysis(vendor:Vendor|undefined,config:AudioAnalysisConfig):void
export function resolveAudioAnalysisRoute(vendors:Vendor[],raw:unknown):{vendor:Vendor;config:AudioAnalysisConfig}|null
export function analyzeAudio(options:{vendor:Vendor;config:AudioAnalysisConfig;file:File;signal?:AbortSignal;transcriptOnly?:boolean;onAttempt?:()=>void;canSend?:()=>boolean;fetchImpl?:typeof fetch}):Promise<{text:string;usage:any;status:number}>
export function encodePcmWave(audio:Pick<AudioBuffer,'length'|'sampleRate'|'numberOfChannels'|'getChannelData'>):Uint8Array
