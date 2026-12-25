export type UserSettings = { avatar: string }
export const USER_SETTINGS_KEY: string
export const BLANK_USER_SETTINGS: UserSettings
export declare function blankUserSettings(): UserSettings
export declare function normalizeUserSettings(raw: unknown, people: string[]): Record<string, UserSettings>
