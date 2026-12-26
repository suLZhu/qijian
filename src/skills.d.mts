export type SkillRecord = {
  id: string
  name: string
  description: string
  instructions: string
  triggers: string[]
  enabled: boolean
  updatedAt: string
}
export const SKILLS_KEY_PREFIX: string
export const SKILL_BUDGET_CHARS: number
export function normalizeTriggers(raw: unknown): string[]
export function normalizeSkill(raw: unknown): SkillRecord
export function normalizeSkills(list: unknown): SkillRecord[]
export function loadSkills(person: string, storage?: Storage | null): SkillRecord[]
export function saveSkills(person: string, list: unknown, storage?: Storage | null): SkillRecord[]
export function parseSkillMarkdown(text: string): { name: string; description: string; triggers: string[]; instructions: string }
export function skillMatchesText(skill: SkillRecord, text: string): boolean
export function matchedSkills(list: unknown, text: string): SkillRecord[]
export function buildSkillsInjection(list: unknown, options?: { text?: string; budget?: number; toolsAvailable?: boolean }): { catalog: string; loadedBlock: string; loaded: string[]; omitted: string[] }
export const SKILL_TOOL_NAMES: string[]
export function runSkillTool(name: string, args: any, options?: { skills?: unknown }): { skills: SkillRecord[] | null; result: any }
export const SKILL_TOOL_DEFS: any[]
export function skillToolSchemas(): any[]
export const SUPPLEMENT_ENTRY_PREFIX: string
export function supplementHash(text: string): string
export function chunkSupplementText(text: string, limit?: number): string[]
export function migrateWorldbookSupplement(supplement: Record<string, string>, entries: any[]): { entries: any[]; supplement: Record<string, string>; migrated: string[]; pending: string[] }
export declare const validSkillsShape: (value: unknown) => boolean

export function enabledSkillsBlock(list:unknown,budget?:number):string
export const SKILL_READ_TOOL:string
export function skillReadSchema():{type:string;function:{name:string;description:string;parameters:unknown}}
export function readEnabledSkill(list:unknown,args?:Record<string,unknown>):any
