import type {MemoryRecord} from './memoryGovernance'
export function circleMemoryQuery(history:{authorId:string|null;text:string}[]):string
export function circleMemoryContext(records:MemoryRecord[],target:string,query:string,options?:{vector?:unknown;cosine?:(a:unknown,b:unknown)=>number;model?:string}):string
export const CIRCLE_CHAT_KEY:string
export function recallCircleInPrivate(storage:Pick<Storage,'getItem'>,participants:string[],target:string,query:string):string
