export const GMAIL_TOOL_NAMES:readonly string[]
export const GMAIL_MCP_URL: string
export const isGmailReadTool: (name: string) => boolean
export const isGmailWriteTool: (name: string) => boolean
export const isGmailAllowedTool: (name: string) => boolean
export const gmailAvailable: () => boolean
export const gmailLinked: () => boolean
export const gmailStatus: () => {phase?: 'opening'|'waiting'|'exchanging'|'success'|'error'; message?:string}
export function startGmailAuth(clientId: string, clientSecret?: string): void
export const cancelGmailAuth: () => void
export const acknowledgeGmailAuth: () => void
export const disconnectGmail: () => void
export function createGmailMcpClient(): {client:{rpc(method:string, params?:unknown):Promise<unknown>;close():Promise<void>}}
