import type {Vendor} from './vendors.mjs'
export type ElevenLabsModel = 'eleven_flash_v2_5' | 'eleven_multilingual_v2'
export type SpeechSettings = {
  provider:'compatible'|'elevenlabs'
  vendor:string
  model:string
  voice:string
  path:string
  elevenLabs:{voiceId:string;model:ElevenLabsModel}
}
export declare const SPEECH_SETTINGS_KEY:'ai-home.media.audio'
export declare const ELEVENLABS_KEY:'ai-home.speech.elevenlabs-key'
export declare const ELEVENLABS_MODELS: readonly ElevenLabsModel[]
export declare const DEFAULT_ELEVENLABS_MODEL: ElevenLabsModel
export declare function cleanSpeechText(text: string): string
export declare function readSpeechSettings(storage?:Storage):SpeechSettings
export declare function readElevenLabsKey(storage?:Storage):string
export declare function saveSpeechSettings(settings:SpeechSettings,options?:{elevenLabsApiKey?:string;storage?:Storage}):SpeechSettings
export declare function synthesizeSpeech(options: {vendor:Vendor; config:{model:string;path:string;voice:string}; text:string; signal?:AbortSignal; fetchImpl?:typeof fetch}): Promise<Blob>
export declare function synthesizeConfiguredSpeech(options:{
  vendors?:Vendor[]
  text:string
  voiceId?:string
  signal?:AbortSignal
  fetchImpl?:typeof fetch
  settings?:SpeechSettings
  elevenLabsApiKey?:string
  storage?:Storage
}):Promise<{audio:Blob;text:string;model:string;vendorId:string;vendor:string}>
export declare function generatedVoiceFile(audio: Blob): Promise<File>
