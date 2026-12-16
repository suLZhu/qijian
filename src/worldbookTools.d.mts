export const WORLDBOOK_AI_PERMISSION_KEY: string
export const AI_MANAGED_CATEGORIES: string[]
export const WORLDBOOK_TOOL_NAMES: string[]
export function worldEntryHash(entry: any): string
export function worldEntryVersion(entry: any): number
export function isArchivedEntry(entry: any): boolean
export function isBoundTo(entry: any, person: string): boolean
export function readWorldbookAiPermissions(storage: any): Record<string, any>
export function writeWorldbookAiPermission(storage: any, person: string, permission: any): Record<string, any>
export function worldbookPermissionFor(storage: any, person: string): { mode: string; scopes: string[]; entryAccess: Record<string, string> }
export function worldbookAccess(entry: any, person: string, action: string, permission?: any): { decision: string; reason: string }
export function diffSummary(before: any, after: any): string
export function runWorldbookTool(name: string, args: any, options: { entries?: any[]; person: string; permission?: any; actor?: string; confirmed?: boolean; mountedToolNames?: string[] }): { entries: any[] | null; result: any }
export const WORLDBOOK_TOOL_DEFS: any[]
export function worldbookToolSchemas(): any[]
