import type {EmotionState} from './emotionState.mjs'
export function readWidgetContext(person:string):Promise<{emotion:EmotionState|null;memories:string[];dream:{summary:string;nonFactual:true}|null}>
export function sharedWidgetStorageId(id:string):string
export function widgetStorageKey(person:string,id:string):string
type Request={op:string;id?:number;key?:string;value?:unknown}
export function handleWidgetRequest(message:Request,options:{person:string;id:string;approved:boolean;legacy?:{person:string;id:string}}):Promise<unknown>
export function readWidgetInitialState(storage:Pick<Storage,'getItem'>,person:string,id:string,legacy?:{person:string;id:string}):Record<string,unknown>
export function albumChatContext(person:string,lastSeen:number):Promise<{through:number;rows:{date:string;note:string;action:string}[]}|null>
