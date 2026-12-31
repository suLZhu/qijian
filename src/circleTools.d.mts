import type {ChatToolMountPlan} from './chatToolMountPlan.mjs'
type Fn = {name:string;arguments:string}
export type CircleRequestPart = {
  messages: {
    role:string
    content:string|null|Array<{type:'text';text:string}|{type:'image_url';image_url:{url:string}}>
    tool_calls?:{id:string;type:string;function:Fn}[]
    tool_call_id?:string
  }[]
  tools?:{type:string;function:{name:string;description:string;parameters:unknown}}[]
  tool_choice?:'auto'
}
export function runCircleToolTurn(spec:{
  messages:CircleRequestPart['messages']
  tools:NonNullable<CircleRequestPart['tools']>
  request:(body:CircleRequestPart)=>Promise<Response>
  execute:(name:string,args:Record<string,unknown>,submittedNames:string[],bridgeSchema?:unknown)=>Promise<unknown>
  signal?:AbortSignal
  roundLimit?:number
  maxCalls?:number
  plan?:ChatToolMountPlan
  formatToolResult?:(result:unknown)=>string
  continueAfterText?:()=>boolean
  authorizeLookup?:(name:string)=>Promise<unknown>
  canFinishWithoutText?:()=>boolean
  onDelta?:(delta:{text:string;reasoning:string})=>void
}):Promise<{text:string;reasoning:string;incomplete:boolean;finishReason:string}>
