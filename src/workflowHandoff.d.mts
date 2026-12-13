import type {WorkflowReceipt} from './workflows.mjs'
type Trace={role?:string;id?:string;taskRunId?:string;taskDetails?:string;workflowFolded?:boolean}
export function workflowTraceKey(message:Trace):string
export function groupWorkflowTraces<T extends Trace>(messages:T[]):{byHead:Map<T,T[]>;hidden:Set<T>}
export function workflowToolEvidence(steps:WorkflowReceipt[]):string
export function workflowEvidenceMessage(evidence:string):{role:'system';content:string}
export function acceptsWorkflowReply(reply:string,evidence:string):boolean
