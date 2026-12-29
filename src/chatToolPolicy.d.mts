export function authorizeChatTool(options: {
  person: string; tool: string; serviceId?: string; signal?: AbortSignal; requiredTools?: string[]
  confirm?: () => Promise<boolean> // 调用方明示确认口径；执行侧只拦 deny，不弹窗
  fetchPolicy: (path: string, init: RequestInit) => Promise<Response>
}): Promise<Set<string>>
export function qualifiedToolKey(serviceId: string | undefined, tool: string): string
export function deniedToolNames(rows: Array<{tool?:string;mode?:string}> | null | undefined): Set<string>
export function isToolDenied(denied: Set<string>, name: string, route?: {id?:string;name?:string} | null): boolean
export function readChatToolPolicies(spec:{person:string;signal?:AbortSignal;fetchPolicy:(path:string,init:RequestInit)=>Promise<Response>}):Promise<Array<{tool?:string;mode?:string}>>
export function cacheToolPolicies(storage:{setItem:(k:string,v:string)=>void},person:string,rows:Array<{tool?:string;mode?:string}>):boolean
export function readCachedToolPolicies(storage:{getItem:(k:string)=>string|null},person:string):Array<{tool?:string;mode?:string}>|null
