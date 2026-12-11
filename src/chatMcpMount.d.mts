export type McpMountStats = {
  status: 'loaded'|'bindings-unavailable'|'catalog-unavailable'
  bound:number; unavailable:number; empty:number; limited:number; mounted:number
}
export type ChatMcpRoute = {id:string;person:string;name:string;connectionName:string}
export function loadChatMcpMount(fetcher:(path:string,init:RequestInit)=>Promise<Response>,person:string,signal?:AbortSignal,
  limits?:{catalogTimeoutMs?:number;toolTimeoutMs?:number}):Promise<{
    tools:Array<{type:string;function:{name:string;description:string;parameters:unknown}}>
    routes:Map<string,ChatMcpRoute>;stats:McpMountStats
    definitions:Map<string,{tool:string;description:string;parameters:unknown;route:ChatMcpRoute}>
    indexText:string
  }>
export function formatChatMcpMount(stats:McpMountStats|{status:'tools-disabled'|'policy-disabled'}):string
export function readMcpToolUsage(storage?:Storage|null):Record<string,{count:number;lastUsed:number}>
export function recordMcpToolUse(safeName:unknown,storage?:Storage|null):void
