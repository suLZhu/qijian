export type WorkflowTrigger=
  | {type:'daily';time:string;days:number[]}
  | {type:'interval';amount:number;unit:'minutes'|'hours'|'days'}
  | {type:'silence';hours:number;quietStart:string;quietEnd:string}
  | {type:'manual'}
export type WorkflowStep=
  | {id:string;type:'ai';prompt:string;recent:boolean;context:boolean;notify:boolean;model?:{vendorId:string;model:string}}
  | {id:string;type:'fixed';text:string;notify:boolean}
  | {id:string;type:'memory'}
  | {id:string;type:'prompt';prompt:string;output:'background'|'chat';widgetId?:string}
export type Workflow={id:string;assistantId:string;name:string;enabled:boolean;trigger:WorkflowTrigger;steps:WorkflowStep[];createdAt:number;updatedAt:number;createdBy?:'assistant';lastRun?:{at:number;status:'running'|'success'|'failed';detail?:string}}
export type WorkflowDraft=Pick<Workflow,'assistantId'|'name'|'enabled'|'trigger'|'steps'>&Partial<Workflow>
export type WorkflowResult={status:'skipped';reason:string}|{status:'success'|'failed';runId?:string;detail?:string}
export type WorkflowExecute=(workflow:Workflow,step:WorkflowStep,runId:string,index:number,signal:AbortSignal)=>unknown|Promise<unknown>
export type WorkflowEnvironment={timeZone?:string;lastUserAt?:number}
export type LegacyWorkflow=Workflow&{legacy:{kind:'scheduled-task';runAt:string;recurrence:string;intervalMinutes:number;status:string;conversationId:string;error?:string}}
export const WORKFLOW_EVENT:string
export const WORKFLOW_STORAGE_KEY:string
export function readWorkflows(storage?:Storage):Workflow[]
export function saveWorkflow(draft:WorkflowDraft,storage?:Storage,now?:number,createdBy?:'assistant'):Workflow
export function deleteWorkflow(id:string,storage?:Storage):boolean
export function workflowTriggerSummary(trigger:WorkflowTrigger):string
export function workflowStepsSummary(steps:WorkflowStep[]):string
export function runWorkflow(options:WorkflowEnvironment&{id:string;execute:WorkflowExecute;manual?:boolean;now?:number;storage?:Storage}):Promise<WorkflowResult>
export function tickWorkflows(options:{execute:WorkflowExecute;environment:(assistantId:string)=>WorkflowEnvironment|null;storage?:Storage;now?:number}):Promise<Array<WorkflowResult&{id:string}>>
export function projectScheduledTask(row:unknown,timeZone?:string):LegacyWorkflow|null
export type UnifiedTask=Workflow&{source:'workflow'|'legacy';legacy?:LegacyWorkflow['legacy']&{createdBy:string;temporary:boolean;executionMode:'reminder'|'agent'}}
export function unifiedScheduledTasks(workflows:Workflow[],legacyTasks:unknown[],timeZone?:string,assistantId?:string):UnifiedTask[]
export function scheduledTaskDisplay(row:UnifiedTask|null):{trigger:string;status:string}
