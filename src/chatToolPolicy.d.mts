export function authorizeChatTool(options: {
  person: string; tool: string; signal?: AbortSignal
  fetchPolicy: (path: string, init: RequestInit) => Promise<Response>
  confirm: (tool: string) => Promise<boolean>
}): Promise<void>

export function readChatToolPolicies(spec:{person:string;signal?:AbortSignal;fetchPolicy:(path:string,init:RequestInit)=>Promise<Response>}):Promise<Array<{tool?:string;mode?:string}>>
export function cacheToolPolicies(storage:{setItem:(k:string,v:string)=>void},person:string,rows:Array<{tool?:string;mode?:string}>):void
export function readCachedToolPolicies(storage:{getItem:(k:string)=>string|null},person:string):Array<{tool?:string;mode?:string}>|null
