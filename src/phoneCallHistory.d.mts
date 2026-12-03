export type PhoneCallDirection='incoming'|'outgoing'
export type PhoneCallState='ringing'|'connecting'|'connected'|'completed'|'missed'|'declined'|'cancelled'|'failed'
export type PhoneCallRecord={
  id:string; assistantId:string; conversationId:string; direction:PhoneCallDirection; state:PhoneCallState;
  createdAt:number; updatedAt:number; deadlineAt?:number; connectedAt?:number; endedAt?:number;
}
export type PhoneCallAction='accept'|'connected'|'checkpoint'|'dismiss'|'error'|'interrupt'|'timeout'
export const PHONE_CALL_HISTORY_PREFIX:string
export const PHONE_CALL_RING_MS:number
export const PHONE_CALL_HISTORY_LIMIT:number
export function activePhoneCall(call:PhoneCallRecord|null|undefined):boolean
export function makePhoneCall(options:{assistantId:string;conversationId?:string;direction:PhoneCallDirection;timeoutMs?:number;id?:string},now?:number):PhoneCallRecord
export function transitionPhoneCall(call:PhoneCallRecord,action:PhoneCallAction,now?:number,conversationId?:string):PhoneCallRecord
export function phoneCallDuration(call:PhoneCallRecord,now?:number):number
export function savePhoneCall(call:PhoneCallRecord,storage?:Storage):boolean
export function readPhoneCallHistory(assistantId:string,options?:{storage?:Storage;activeId?:string;now?:number}):PhoneCallRecord[]
