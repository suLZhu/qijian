export const DOUYIN_MCP_URL: string
export const DOUYIN_SCOPES: string[]
export const isDouyinAllowedTool: (name: string) => boolean
export const douyinLinked: () => boolean
export function douyinStatus(): {linked:boolean;clientKey?:string;redirectUri?:string;scope?:string;expiresAt?:number;refreshExpiresAt?:number;expired?:boolean;refreshExpired?:boolean}
export const disconnectDouyin: () => void
export function douyinAuthorizeUrl(input:{clientKey:string;redirectUri:string;state?:string}): string
export function extractDouyinCode(input:string): string
export function exchangeDouyinCode(input:{clientKey:string;clientSecret:string;redirectUri:string;code:string}): Promise<ReturnType<typeof douyinStatus>>
export function createDouyinMcpClient(): {client:{rpc(method:string, params?:unknown):Promise<unknown>;close():Promise<void>}}
