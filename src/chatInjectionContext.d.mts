import type {ChatDisplayPrefs} from './chatDisplayPrefs.mjs'
type Message={role?:string;at?:string;usage?:{at?:string};taskRunId?:string;streaming?:boolean;pending?:boolean}
export function buildOptionalChatContext(prefs:Partial<ChatDisplayPrefs>, recentMessages:Message[], now?:number):string[]
export function historyDayMarkers(prefs:Partial<ChatDisplayPrefs>,recentMessages:Array<Message & {nonFactual?:boolean}>,now?:number):string[]
export function historicalTimestamp(value:unknown,now?:number):number|undefined
export function annotateHistoryMessage<T extends {content?:unknown}>(message:T, marker?:string):T
