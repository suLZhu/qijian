import type {WidgetItem,PhoneSize} from './phoneGrid.mjs'
type Registry=Record<string,{sizes:readonly PhoneSize[];normalizeState?:(input:unknown)=>Record<string,unknown>}>
export type PhoneWidgetRequest={operation?:'create'|'update';id?:string;name?:string;title?:string;slot?:number;emoji?:string;icon?:string}
export function changePhoneWidget(items:WidgetItem[],request:PhoneWidgetRequest,config:unknown,game:'gomoku'|undefined,registry:Registry,makeId?:()=>string):{id:string;items:WidgetItem[]}
