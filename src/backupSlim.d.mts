export const SLIM_BACKUP_VERSION: number
export const POOL_DIR_LABEL: string
export const POOL_REF_PREFIX: string
export function slimCategoryOfKey(key: string): string
export function isSlimBackupKey(key: string): boolean
export const SLIM_SNAPSHOT_FIELDS: Record<string, string>
export function collectSecretValues(storage: any): string[]
export function collectSecretValuesFromLocal(local: Record<string, string>): string[]
export function redactSecretValues(text: string, secretValues: string[]): { text: string; count: number }
export function sha256HexBytes(bytes: Uint8Array): Promise<string>
export function base64ToBytesLocal(b64: string): Uint8Array
export function bytesToBase64Local(bytes: Uint8Array): string
export function poolExtForMime(mime: string): string
export function poolFileName(hash: string, mime: string): string
export function isPoolFileName(name: string): boolean
export function poolHashFromName(name: string): string
export function extractEmbeddedMedia(local: Record<string, string>): Promise<{ local: Record<string, string>; media: any[] }>
export function restoreEmbeddedMedia(local: Record<string, string>, bytesByHash: Map<string, any>): { local: Record<string, string>; missing: string[] }
export function poolRefsInLocal(local: Record<string, string>): Set<string>
export function buildRoster(local: Record<string, string>): any
export function applyRosterToLocal(currentLocal: Record<string, string>, roster: any): Record<string, string>
export function restoreSelfCheck(local: Record<string, string>): { conversations: number; messages: number; memoryRecords: number }

export function backupPolicyRows(raw: string | null | undefined): Array<{person:string;tool:string;mode:string}>
export function mergeBackupPolicyValues(currentRaw: string | null | undefined, incomingRaw: string): string
export function mergeBackupSkillValues(currentRaw: string | null | undefined, incomingRaw: string): string
export function mergeBackupPhoneCallValues(currentRaw: string | null | undefined, incomingRaw: string): string
export function mergeBackupVoiceReplyValues(currentRaw: string | null | undefined, incomingRaw: string): string
export function isBackupBoundaryMergeKey(key: string): boolean
export function mergeBackupBoundaryValue(key: string, currentRaw: string | null | undefined, incomingRaw: string): string
export const SETTINGS_SMALL_KEYS: Set<string>
export function isSettingsSmallKey(key: string): boolean
export const SETTINGS_SMALL_DEFAULTS: Record<string, Record<string, unknown>>
export function mergeSettingsSmallValue(key: string, currentRaw: string | null | undefined, incomingRaw: string): string
export function countImportedThemePacks(storage: any): number
export function normalizeSettingsMeta(raw: unknown): { themePackCount: number; appLockPinSet: boolean } | null
export function settingsRestoreNotices(meta: unknown, local?: { localThemePackCount?: number; localHasPin?: boolean }): string[]
