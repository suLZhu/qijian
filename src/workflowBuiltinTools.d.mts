export const workflowBuiltinToolDefs: any[]
export function isWorkflowBuiltinTool(name: string): boolean
export function createWorkflowBuiltinExecutor(options: {
  index: any
  webSearch: (query: string, signal?: AbortSignal) => Promise<any>
  weather: (city: string, signal?: AbortSignal) => Promise<string>
  defaultCity?: string
  now?: () => number
  timeZone?: string
}): (name: string, args?: Record<string, unknown>, signal?: AbortSignal) => Promise<any>
