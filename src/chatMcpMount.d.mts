export type McpMountStats = {
  status: 'loaded'|'bindings-unavailable'|'catalog-unavailable'
  bound:number; unavailable:number; empty:number; limited:number; failed?:number; mounted:number; discoverable?:boolean; services?:string[]; timedOutServices?:string[]; retiredServices?:string[]
}
export type ChatMcpRoute = {id:string;person:string;name:string;connectionName:string;provider?:string;timeoutMs?:number;rawSchema?:unknown;modelSchema?:unknown;rawDescription?:string;modelDescription?:string}
export function loadChatMcpMount(fetcher:(path:string,init:RequestInit)=>Promise<Response>,person:string,signal?:AbortSignal,
  limits?:{catalogTimeoutMs?:number;toolTimeoutMs?:number;matchConnection?:(name:unknown,id:string)=>boolean;matchTool?:(name:string,id:string,connectionName:unknown)=>boolean;context?:string;discoverable?:boolean}):Promise<{
    tools:Array<{type:string;function:{name:string;description:string;parameters:unknown}}>
    routes:Map<string,ChatMcpRoute>;stats:McpMountStats
  }>
export function formatChatMcpMount(stats:McpMountStats|{status:'tools-disabled'|'policy-disabled'}):string
export function clearChatMcpCatalogCache():void

export function invalidateChatMcpCatalog(person:string,serviceId:string):void
