import type {AlbumPhoto} from './albumStore.mjs'
import type {EmotionState} from './emotionState.mjs'
export function readWidgetContext(person:string):Promise<{emotion:EmotionState|null;memories:string[];dream:{monologue:string;summary:string;nonFactual:true}|null;album:AlbumPhoto|null}>
export function widgetStorageKey(person:string,id:string):string
type Request={op:string;id:number;key?:string;value?:unknown}
export function widgetMessage(event:MessageEvent,source:Window|null,token:string):Request|null
export function handleWidgetRequest(message:Request,options:{person:string;id:string;approved:boolean}):Promise<unknown>
export function albumChatContext(person:string,lastSeen:number):Promise<{through:number;rows:{date:string;note:string;action:string}[]}|null>
