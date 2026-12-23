export type UserSettings = {
  callName: string
  userName: string
  pronoun: string
  identity: string
  relationship: string
  preferences: string
  notes: string
  avatar: string
}

export const USER_SETTINGS_KEY: string
export const BLANK_USER_SETTINGS: UserSettings
export declare function blankUserSettings(): UserSettings
export declare function normalizeUserSettings(raw: unknown, people: string[]): Record<string, UserSettings>
export declare function buildUserContext(settings: UserSettings | null | undefined, extras?: { roomName?: string }): string

export declare function chooseAssistantCallName(settings: Record<string, UserSettings>, assistantId: string, name: unknown): {settings: Record<string, UserSettings>; saved: boolean; name: string}
export const MEMORY_IDENTITY_RULES: string
export declare function confirmedPronoun(settings: UserSettings | null | undefined): string
