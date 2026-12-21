export type BackgroundOutputResult = {ok:boolean;status:string;reason:string;cleaned:string[];value?:Record<string,unknown>;text?:string}
export function validateBackgroundOutput(raw:unknown,options?:{finishReason?:string}):BackgroundOutputResult
export function isBackgroundRefusal(raw:unknown):boolean
export function isSensitiveSentence(sentence:unknown):boolean
export function redactSensitiveText(text:unknown):string
export function sanitizeBackgroundText(text:unknown):{text:string;removed:number}
export function sanitizeBackgroundItem(text:unknown):string
