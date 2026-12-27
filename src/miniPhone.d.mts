export const MINI_PHONE_KEY: string
export const MINI_PHONE_UPDATED: string
export const SPACE_IDS: readonly string[]
export const ITEM_TYPES: readonly string[]
export const ITEM_SIZES: readonly string[]
export type SpaceId = 'public' | 'space_1' | 'space_2'
export type MiniPhoneItem = {
  id: string; type: 'icon' | 'folder' | 'note' | 'photo' | 'widget'
  size: '1x1' | '2x1' | '2x2' | '4x1' | '4x2'
  props: Record<string, any>
}
export type MiniPhoneWallpaper = {
  mode: 'color' | 'gradient' | 'image'; color: string
  gradient: { from: string; to: string; angle: number }
  image: string; text: string; note: string
}
export type SpaceMeta = {
  id: SpaceId; tabLabel: string; assistantId: string
  wallpaper: MiniPhoneWallpaper; themeBgColor: string; themeTextColor: string
  wallpaperText: string; note: string
  items: MiniPhoneItem[]; appsMigrated: boolean
  hasUnreadUpdate: boolean; lastUpdatedAt: string | null
}
export type MiniPhoneState = {
  version: 2; activeSpaceId: SpaceId; openFolderId: string | null
  spaces: Record<SpaceId, SpaceMeta>
  detachedSpaces?: Record<string, SpaceMeta>
  broken?: boolean; brokenRaw?: string | null
}
export declare function contrastText(bg: string): string
export declare function normalizeMiniPhone(raw: unknown, assistants?: readonly { id: string }[]): MiniPhoneState
export declare function spaceForAssistant(state: MiniPhoneState, assistantId: string): SpaceMeta | null
export declare function appRefOf(item:MiniPhoneItem):string|null
export declare function ensureAppItems(state: MiniPhoneState, assistantId: string, widgets: readonly { id: string; title: string; emoji?: string; image?: string; iconExplicit?: boolean }[], options?: { createMissing?: boolean }): boolean
export declare function removeAppEntrances(state: MiniPhoneState, assistantId: string, refId: string): number
export declare function validateImageRef(ref: unknown): Record<string, unknown>
export declare function resolveImageRefsInArgs(args: Record<string, unknown>, resolve: (ref: Record<string, unknown>) => Promise<string | null>): Promise<Record<string, unknown>>
export declare function applyMiniPhoneOperation(
  state: MiniPhoneState, assistantId: string, args?: Record<string, unknown>,
  options?: { widgets?: readonly { id: string; title: string; emoji?: string; image?: string }[]; now?: string },
): { state: MiniPhoneState; result: Record<string, unknown>; changed: boolean }
export declare function enterSpace(state: MiniPhoneState, spaceId: string): MiniPhoneState
