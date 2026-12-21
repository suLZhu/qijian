import type {MemoryRecord} from './memoryGovernance'
export function circleMemoryQuery(history:{authorId:string|null;text:string}[]):string
export function circleMemoryContext(records:MemoryRecord[],target:string,query:string,options?:any):string
export function circleMemorySelection(records:MemoryRecord[],target:string,query:string,options?:any):{context:string;hits:{id:string;person:string;channel:string;content:string}[]}
export const CIRCLE_CHAT_KEY:string
