export const MINI_PHONE_KEY: string
export const MINI_PHONE_UPDATED: string
export const SPACE_IDS: readonly string[]
export type SpaceId = 'public' | 'space_1' | 'space_2'
export type MiniPhoneItem = {
  id: string; kind: 'note' | 'folder' | 'widget'; title: string; text: string
  icon: string; size: 's' | 'm' | 'l'; folderId: string | null; refId?: string
}
export type SpaceMeta = {
  id: SpaceId; tabLabel: string; assistantId: string; themeBgColor: string
  themeTextColor: string; wallpaperText: string; note: string
  items: MiniPhoneItem[]; hasUnreadUpdate: boolean; lastUpdatedAt: string | null
}
export type MiniPhoneState = {
  version: 1; activeSpaceId: SpaceId; openFolderId: string | null
  spaces: Record<SpaceId, SpaceMeta>
}
export declare function contrastText(bg: string): string
export declare function normalizeMiniPhone(raw: unknown, assistants?: readonly { id: string }[]): MiniPhoneState
export declare function spaceForAssistant(state: MiniPhoneState, assistantId: string): SpaceMeta | null
export declare function applyMiniPhoneOperation(
  state: MiniPhoneState, assistantId: string, args?: Record<string, unknown>,
  options?: { widgets?: readonly { id: string; title: string }[]; now?: string },
): { state: MiniPhoneState; result: Record<string, unknown>; changed: boolean }
export declare function enterSpace(state: MiniPhoneState, spaceId: string): MiniPhoneState
