export const WINDOW_STAMP_KEY:string
export type WindowStampMotif='sprig'|'wildflower'|'record'|'airplane'|'cottage'|'cats'
export const windowStampMotifs:readonly WindowStampMotif[]
export function stampKey(assistantId:string,conversationId:string):string
export function stampAssignments(previous:unknown,keys:string[]):Record<string,WindowStampMotif>
export function lastConversationMessageAt(messages:{role:string;content?:string;attachments?:unknown[];at?:string;usage?:{at?:string}}[]|undefined):string
export function stampDay(iso:string):{label:string;dateTime:string}|null
