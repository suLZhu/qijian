export type LocalAuto = {
  enabled: boolean
  dreamEnabled: boolean
  dreamTime: string
  minMessages: number
  minChars: number
  minDays: number
  autoConfirm: boolean
  autoMerge: boolean
  archiveAfterDays: number
  rules: string
  lastRuleRunAt: string | null
  lastRuleRun: { status?: string; finishedAt?: string; error?: string; scanned?: number; created?: number } | null
  lastRunAt: string | null
  lastRun: { status?: string; finishedAt?: string; error?: string; scanned?: number; created?: number } | null
}

export type LocalOrganizeResult = { created:number; scanned:number; duplicate:number; merged:number; archived:number }
export type LocalAutoStats = { pendingMessages: number; pendingChars: number; daysSinceLast: number }
export type LocalTrigger = 'disabled' | 'no_new_messages' | 'messages' | 'chars' | 'days' | 'below_threshold'
export type LocalProposal = { title: string; content: string; keywords: string; category: string }

export const LOCAL_AUTO_KEY: string
export const LOCAL_MEMORY_RULES_CHANGED: string
export const DEFAULT_LOCAL_AUTO: LocalAuto
export function normalizeLocalAuto(raw: unknown): LocalAuto
export function readLocalAuto(person?: string): LocalAuto
export function writeLocalAuto(patch: Partial<LocalAuto>, person?: string): LocalAuto
export function collectLocalMemoryMaterial(conversations:unknown[],since?:string|null):unknown[]
export function pendingStats(messages: unknown[], lastRunAt: string | null): LocalAutoStats
export function localTrigger(cfg: LocalAuto, stats: LocalAutoStats): LocalTrigger
export function parseProposals(text: string): LocalProposal[]
export function parseTidyItems(text: string): { title: string; content: string; keywords: string; category: string; sources: string[] }[]
export function tidyMemoryLibrary(input: {
  person: string
  records: any[]
  requestChat: (body: { stream: boolean; temperature: number; messages: {role: string; content: string}[] }) => Promise<Response>
  autoConfirm?: boolean
  rules?: string
}): Promise<{ created: number; archived: number; scanned: number }>
export function runLocalMemoryMaintenance(person:string, config:Partial<LocalAuto>, now?:number): Promise<{merged:number;archived:number}>
export function localRuleSince(cfg: LocalAuto): string | null
export function runRuleOrganize(input: {person: string; messages: unknown[]; cfg: LocalAuto; stillCurrent?: () => boolean; stillEvidence?: (item:{sessionId:string;id:string;original:string;occurredAt:string})=>boolean}): Promise<LocalOrganizeResult>
export function runLocalOrganize(input: {
  person: string
  conversationId?: string
  messages: unknown[]
  requestChat: (body: { stream: boolean; temperature: number; messages: {role: string; content: string}[] }) => Promise<Response>
  cfg: LocalAuto
  stillCurrent?: () => boolean
  embedTarget?: { endpoint: string; apiKey: string; model: string } | null
}): Promise<LocalOrganizeResult>
