export const NOTION_TOOL_NAMES:readonly string[]
export const NOTION_MCP_URL: string
export const isNotionReadTool: (name: string) => boolean
export const isNotionWriteTool: (name: string) => boolean
export const isNotionAllowedTool: (name: string) => boolean
export const notionAvailable: () => boolean
export const notionLinked: () => boolean
export const notionStatus: () => {phase?: 'opening'|'waiting'|'exchanging'|'success'|'error'; message?:string}
export function startNotionAuth(): void
export const cancelNotionAuth: () => void
export const acknowledgeNotionAuth: () => void
export const disconnectNotion: () => void
export function createNotionMcpClient(): {client:{rpc(method:string, params?:unknown):Promise<unknown>;close():Promise<void>}}
