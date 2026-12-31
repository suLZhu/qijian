export type VoiceRecognitionFailure = 'unconfigured' | 'empty' | 'failed'
type VoiceMetadata={type?:unknown;voiceTranscript?:unknown;voiceRecognitionFailure?:unknown;audioObservation?:unknown;audioAnalysisFailure?:unknown}
export function readVoiceRecognitionFailure(attachment:VoiceMetadata|null|undefined):VoiceRecognitionFailure|undefined
export function voiceRecognitionNotice(state:VoiceRecognitionFailure):string
export function missingVoiceContext(attachments:readonly VoiceMetadata[]|unknown):string
export function resolveUserVoiceTranscript(options:{supplied?:string;canRecognize:boolean;recognize:()=>Promise<unknown>}):Promise<{transcript:string;failure?:VoiceRecognitionFailure}>

export function readAudioObservation(attachment:VoiceMetadata|null|undefined):string|undefined
export function readAudioAnalysisFailure(attachment:VoiceMetadata|null|undefined):true|undefined
export function currentAudioObservationContext(attachments:unknown):string
