import type {loadChatMcpMount,ChatMcpRoute} from './chatMcpMount.mjs'
import type {CircleRequestPart} from './circleTools.mjs'
import type {WorkflowMcpTool} from './workflows.mjs'
export function workflowMcpKey(connectionId:string,name:string):string
export function workflowMcpAuto(step:{toolMode?:'auto'|'manual';tools?:WorkflowMcpTool[]}):boolean
export function canAutoMountWorkflowTool(name:string,prompt?:string,connection?:unknown):boolean
export function runWorkflowMcp(options:{
  prompt:string;allowed:WorkflowMcpTool[];mount:Awaited<ReturnType<typeof loadChatMcpMount>>;denied:ReadonlySet<string>;signal:AbortSignal;roundLimit?:number;automatic?:boolean;requireAssistant?:boolean;
  builtin?:{tools:any[];execute:(name:string,args:Record<string,unknown>,signal?:AbortSignal)=>Promise<any>}|null;context?:string;
  request:(body:CircleRequestPart)=>Promise<Response>;execute:(route:ChatMcpRoute,args:Record<string,unknown>)=>Promise<unknown>
}):Promise<string>
