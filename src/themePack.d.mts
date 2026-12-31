export type ThemePack = {
  format: string
  version: number
  id: string
  name: string
  author: string
  description: string
  tokens: Record<string, string>
  bubble?: { style?: string; radius?: number; me?: string; ai?: string }
  background?: { image?: string; color?: string; opacity?: number }
  font?: { family?:string;src?:string;scope?:'headings' }
  icons?: Record<string, string>
  controls?: { radius?: number; motionMs?: number }
  css?: string
  avatarFrames?: Record<string, string>
}

export const PACK_FORMAT: string
export const PACK_VERSION: number
export const PACKS_KEY: string
export const ACTIVE_PACK_KEY: string
export const PAGE_HEADER_ART_KEYS: string[]
export const PAGE_FOOTER_ART_KEYS: string[]
export const PACK_TOKEN_KEYS: string[]
export const PACK_BUBBLE_STYLES: string[]

export function normalizeThemePack(input: unknown): ThemePack
export function parseThemePack(text: string): ThemePack
export function loadThemePacks(storage?: Storage): ThemePack[]
export function saveThemePacks(list: ThemePack[], storage: Storage): ThemePack[]
export function upsertThemePack(pack: ThemePack, storage: Storage): ThemePack[]
export function removeThemePack(id: string, storage: Storage): ThemePack[]
export function getActivePackId(storage?: Storage): string
export function retireBuiltInThemeSelection(storage?: Storage): boolean
export function setActivePack(id: string, storage?: Storage): void
export function themePackArt(pack:ThemePack|null,key:string): string|undefined
export function themeWindowArt(pack:ThemePack|null): Partial<Record<"record"|"flowers",string>>
export function packCssVars(pack: ThemePack | null): Record<string, string>
export function applyAssistantPackFont(pack: ThemePack | null): void
export function applyPackVars(pack: ThemePack | null, fallback?: Record<string,string>): void
export const AVATAR_FRAME_KEYS: string[]
export function sanitizePackCss(css: string): string
export function applyPackCss(pack: ThemePack | null): void
export function packFromZip(buffer: ArrayBuffer | Uint8Array): Promise<ThemePack>

export const SETTINGS_THEME_TAB_PAPER_SLOTS: Readonly<Record<string, string>>
export const SETTINGS_THEME_PAPER_SLOTS: Readonly<Record<string, string>>
export const DESIGN_TOKEN_KEYS: string[]
export const PACK_VAR_NAMES: string[]

export function hydrateThemePacks():Promise<ThemePack[]>
export function upsertThemePackDurable(pack:ThemePack):Promise<ThemePack[]>
export function removeThemePackDurable(id:string):Promise<ThemePack[]>
