import type {ChatDisplayPrefs} from './chatDisplayPrefs.mjs'
import type {SavedPlace} from './chatLocation.mjs'
export type ChatInjectionPrefs=Pick<ChatDisplayPrefs,'timeEnabled'|'weatherCity'|'lastChatEnabled'|'locationEnabled'|'locationLabel'>&{timeZone:string;locationAddress:string;locationIncludeAddress:boolean;locationPlaces:SavedPlace[]}
export const CHAT_INJECTION_KEY:string
export function loadChatInjection(assistantId:string,legacyTimeZone?:string,storage?:Storage):ChatInjectionPrefs
export function saveChatInjection(assistantId:string,value:ChatInjectionPrefs,storage?:Storage):ChatInjectionPrefs
export function configuredTimeZone(assistantId:string,storage?:Storage):string
