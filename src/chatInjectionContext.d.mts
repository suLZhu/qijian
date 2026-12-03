import type {ChatDisplayPrefs} from './chatDisplayPrefs.mjs'
type Message={role?:string;at?:string;usage?:{at?:string};taskRunId?:string;streaming?:boolean;pending?:boolean}
export function buildOptionalChatContext(prefs:Partial<ChatDisplayPrefs>, recentMessages:Message[], now?:number):string[]
