import type {Vendor} from './vendors.mjs'
export declare function synthesizeSpeech(options: {vendor:Vendor; config:{model:string;path:string;voice:string}; text:string; signal?:AbortSignal; fetchImpl?:typeof fetch}): Promise<Blob>

export declare function generatedVoiceFile(audio: Blob): Promise<File>
