export type CircleAttachment = {
  name:string;type:string;size:number;assetId?:string;sticker?:boolean
  textContent?:string;voiceTranscript?:string;voiceRecognitionFailure?:string
}
export function normalizeCircleAttachment(raw:unknown):CircleAttachment|null
export function circleAttachments(row:unknown):CircleAttachment[]
export function circleAttachmentContext(row:unknown):string
export function circleRowContextText(row:unknown):string
