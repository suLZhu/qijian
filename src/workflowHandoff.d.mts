type Trace={role?:string;id?:string;taskRunId?:string;taskDetails?:string;workflowFolded?:boolean}
export function workflowTraceKey(message:Trace):string
export function groupWorkflowTraces<T extends Trace>(messages:T[]):{byHead:Map<T,T[]>;hidden:Set<T>}
export function splitGardenInstructionEcho(text:unknown):{instruction:string;content:string}
