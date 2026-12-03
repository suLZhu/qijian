import type {ChatDisplayPrefs} from './chatDisplayPrefs.mjs'
export type ChatInjectionPrefs=Pick<ChatDisplayPrefs,'timeEnabled'|'weatherCity'|'lastChatEnabled'|'locationEnabled'|'locationLabel'>&{timeZone:string}
export const CHAT_INJECTION_KEY:string
export function loadChatInjection(assistantId:string,legacyTimeZone:string,storage?:Storage):ChatInjectionPrefs
export function saveChatInjection(assistantId:string,value:ChatInjectionPrefs,storage?:Storage):ChatInjectionPrefs
