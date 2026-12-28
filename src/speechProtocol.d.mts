import type {Vendor} from './vendors.mjs'
export type ElevenLabsModel = 'eleven_flash_v2_5' | 'eleven_multilingual_v2' | 'eleven_v3' | 'eleven_v4'
export type SpeechVoicePreset={scope:string;voiceId:string;name:string}
export type SpeechSettings = {
  provider:'compatible'|'elevenlabs'
  source?:'vendor'|'independent'
  endpoint?:string
  speed?:number
  filterDirections?:boolean
  profileVoiceId?:string
  vendor:string
  model:string
  voice:string
  path:string
  voicePresets?:SpeechVoicePreset[]
  elevenLabs:{voiceId:string;model:ElevenLabsModel}
}
export declare const SPEECH_SETTINGS_KEY:'ai-home.media.audio'
export declare const ELEVENLABS_KEY:'ai-home.speech.elevenlabs-key'
export declare const SPEECH_COMPATIBLE_PRESETS:ReadonlyArray<{id:string;label:string;endpoint:string;model:string;voice:string;sample:string}>
export declare const ELEVENLABS_ENDPOINT:string
export declare const ELEVENLABS_MODELS: readonly ElevenLabsModel[]
export declare function elevenLabsSupportsSpeed(model: ElevenLabsModel): boolean
export declare const DEFAULT_ELEVENLABS_MODEL: ElevenLabsModel
export declare function speechVoiceScope(settings:SpeechSettings):string
export declare function availableSpeechVoices(settings:SpeechSettings,options?:{builtins?:boolean;scoped?:boolean}):SpeechVoicePreset[]
export declare function speechVoiceId(settings:SpeechSettings):string
export declare function withSpeechVoiceId(settings:SpeechSettings,voiceId:string):SpeechSettings
export declare function normalizeSpeechEndpoint(raw:string):string
export declare function readAssistantSpeechSettings(assistantId?:string,storage?:Storage):{settings:SpeechSettings;scoped:boolean}
export declare function setAssistantSpeechVoice(assistantId:string,voiceId:string,storage?:Storage):void
export declare function readAssistantSpeechKey(assistantId:string|undefined,settings:SpeechSettings,storage?:Storage):string
export declare function saveAssistantSpeechSettings(assistantId:string|undefined,settings:SpeechSettings,options?:{apiKey?:string;storage?:Storage}):SpeechSettings
export declare function cleanSpeechText(text: string): string
export declare function readSpeechSettings(storage?:Storage):SpeechSettings
export declare function readElevenLabsKey(storage?:Storage):string
export declare function saveSpeechSettings(settings:SpeechSettings,options?:{elevenLabsApiKey?:string;storage?:Storage}):SpeechSettings
export declare const SPEECH_SYNTHESIS_TIMEOUT_MS:number
export declare function synthesizeSpeech(options: {vendor:Vendor; config:{model:string;path:string;voice:string}; text:string; signal?:AbortSignal; fetchImpl?:typeof fetch; timeoutMs?:number}): Promise<Blob>
export declare function synthesizeConfiguredSpeech(options:{
  vendors?:Vendor[]
  text:string
  voiceId?:string
  signal?:AbortSignal
  fetchImpl?:typeof fetch
  settings?:SpeechSettings
  assistantId?:string
  apiKey?:string
  elevenLabsApiKey?:string
  storage?:Storage
  timeoutMs?:number
  onAttempt?:(attempt:{model:string;vendorId:string;vendor:string;sourceType:string;endpoint:string})=>void
}):Promise<{audio:Blob;text:string;model:string;vendorId:string;vendor:string;sourceType:string;endpoint:string}>
export declare function generatedVoiceFile(audio: Blob): Promise<File>
export declare function speechVendorUsable(vendor: Vendor | null | undefined): boolean
export declare function speechModelOptions(vendor: Vendor | null | undefined): {value:string;label:string}[]
export declare function hasConfiguredSpeech(assistantId: string, vendors?: Vendor[], storage?: Storage): boolean
export declare function speechModelBlockReason(vendor: Vendor | null | undefined, modelId: string): string
