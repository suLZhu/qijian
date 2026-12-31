export type ThemeCatalogPack = {
  id: string; name: string; hint?: string; colors?: string[]; file?: string
}
export const BUILTIN_THEMES: ThemeCatalogPack[]
export const IMPORTABLE_THEME_PACKS: ThemeCatalogPack[]
export declare function builtinThemeNames(): string
export declare function importableThemeNames(): string
export declare function themeCatalogNote(): string
