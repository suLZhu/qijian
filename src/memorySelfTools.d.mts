export const MEMORY_SELF_TOOL_NAMES:string[]
export function isMemorySelfTool(name:string):boolean
export function memorySelfToolSchemas():any[]
export function memoryVersionOf(row:any):number
export function scanMemoryConflicts(rows:any[],options?:any):any[]
export function defaultMemorySelfStore(assistantId:string,db?:any):any
export function runMemorySelfTool(name:string,args:any,options:{assistantId:string;context?:string;store?:any;storage?:any;db?:any;now?:()=>number;pronounConfirmed?:boolean;idFactory?:()=>string;awaitReindex?:boolean}):Promise<any>
