import type {loadChatMcpMount, ChatMcpRoute} from './chatMcpMount.mjs'
import type {CircleRequestPart} from './circleTools.mjs'
export function gardenWorkflowInstruction(step:unknown):string
export function isGardenConnection(name:unknown):boolean
export function splitGardenInstructionEcho(text:string):{instruction:string;content:string}
export function runGardenWorkflow(options:{
  prompt:string;allowWrites?:boolean;mount:Awaited<ReturnType<typeof loadChatMcpMount>>;denied:ReadonlySet<string>;signal:AbortSignal;
  request:(body:CircleRequestPart)=>Promise<Response>;execute:(route:ChatMcpRoute,args:Record<string,unknown>)=>Promise<unknown>
}):Promise<string>
