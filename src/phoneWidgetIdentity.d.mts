import type {WidgetItem,PhoneSize} from './phoneGrid.mjs'
type Registry=Record<string,{sizes:readonly PhoneSize[];normalizeState?:(input:unknown)=>Record<string,unknown>}>
export type PhoneWidgetRequest={operation?:'create'|'update'|'delete';id?:string;name?:string;title?:string;slot?:number;emoji?:string;icon?:string;image?:string}
export function validWidgetIconImage(value:unknown):boolean
export function changePhoneWidget(items:WidgetItem[],request:PhoneWidgetRequest,config:unknown,game:'gomoku'|undefined,registry:Registry,makeId?:()=>string):{id:string;items:WidgetItem[];deleted?:boolean;title?:string}
