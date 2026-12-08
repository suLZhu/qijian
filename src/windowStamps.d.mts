export const WINDOW_STAMP_KEY:string
export const windowStampMotifs:string[]
export function stampKey(assistantId:string,conversationId:string):string
export function stampAssignments(previous:unknown,keys:string[]):Record<string,string>
export function lastConversationMessageAt(messages:{role:string;content?:string;attachments?:unknown[];at?:string;usage?:{at?:string}}[]|undefined):string
export function stampDay(iso:string):{label:string;dateTime:string}|null
