type TranscriptAttachment={type?:unknown;voiceTranscript?:unknown}
export function cleanVoiceToolText(input:unknown, options?:{filterDirections?:boolean}):string
export function readVoiceTranscript(attachment:TranscriptAttachment|null|undefined):string|undefined
export function assistantConversationText(message:unknown):string

export function conversationTextWithVoice(message:unknown):string
