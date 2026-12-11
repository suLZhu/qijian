export function authorizeChatTool(options: {
  person: string; tool: string; signal?: AbortSignal
  fetchPolicy: (path: string, init: RequestInit) => Promise<Response>
  confirm: (tool: string) => Promise<boolean>
}): Promise<void>

export function readChatToolPolicies(spec:{person:string;signal?:AbortSignal;fetchPolicy:(path:string,init:RequestInit)=>Promise<Response>}):Promise<Array<{tool?:string;mode?:string}>>
