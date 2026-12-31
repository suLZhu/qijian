export const HOME_LIFE_KEY: string
export const HOME_LIFE_UPDATED: string
export const USER_ACTOR: string
export const NOTE_KINDS: readonly string[]
export const NOTE_PAPERS: readonly string[]
export const LETTER_KINDS: readonly string[]
export const LETTER_KIND_LABELS: Record<string, string>
export const PAPER_STYLES: readonly string[]
export const ENVELOPE_STYLES: readonly string[]
export const STAMP_STYLES: readonly string[]
export const WAX_STYLES: readonly string[]
export const ITEM_KINDS: readonly string[]
export const ITEM_KIND_LABELS: Record<string, string>
export const DEFAULT_INKS: readonly string[]
export type HomeAssistant = { id: string; name: string }
export type NoteAppend = {
  id: string; authorId: string; authorName: string
  text: string; inkColor: string; at: string
}
export type FridgeNote = {
  id: string; authorId: string; authorName: string; kind: string
  text: string; image: string; sticker: string
  paperColor: string; inkColor: string
  x: number; y: number; width: number; rotation: number; z: number
  pinned: boolean; appearAt: string | null; archivedAt: string | null
  removedBy: string; removedByName: string; trashedAt: string | null
  appends: NoteAppend[]; createdAt: string; updatedAt: string
}
export type LetterStyle = { paper: string; envelope: string; stamp: string; wax: string }
export type HomeLetter = {
  id: string; kind: string
  fromId: string; fromName: string; toId: string; toName: string
  title: string; body: string; image: string; style: LetterStyle
  itemId: string; collectedItemId: string; status: string
  writtenAt: string; sealedAt: string | null; deliverAt: string | null
  deliveredAt: string | null; readAt: string | null; trashedAt: string | null
  createdAt: string; updatedAt: string; sealed?: boolean
}
export type ItemProvenance = {
  at: string; event: string
  fromId: string; fromName: string; toId: string; toName: string; note: string
}
export type HomeItem = {
  id: string; kind: string; name: string; description: string; image: string
  creatorId: string; creatorName: string; holderId: string; holderName: string
  note: string; sharedTo: string[]; displayed: boolean; favorite: boolean
  sourceRef: string; provenance: ItemProvenance[]; trashedAt: string | null
  createdAt: string; updatedAt: string
}
export type HomeLifeState = {
  version: 1; notes: FridgeNote[]; letters: HomeLetter[]; items: HomeItem[]
  ink: Record<string, string>; purgedIds: string[]
}
export declare function homeId(prefix: string): string
export declare function emptyHomeLifeState(): HomeLifeState
export declare function normalizeHomeLifeState(raw: unknown): { state: HomeLifeState; broken: boolean }
export declare function settleHomeLife(state: HomeLifeState, now?: Date): boolean
export declare function actorNameOf(actorId: string, assistants?: HomeAssistant[], userName?: string): string
export declare function defaultInkOf(actorId: string, assistants?: HomeAssistant[]): string
export declare function inkOf(state: HomeLifeState, actorId: string, assistants?: HomeAssistant[]): string
export declare function visibleNotes(state: HomeLifeState, actorId: string, now?: Date): FridgeNote[]
export declare function archivedNotes(state: HomeLifeState, actorId?: string, now?: Date): FridgeNote[]
export declare function letterViewFor(letter: HomeLetter, actorId: string, now?: Date): HomeLetter | null
export declare function visibleLetters(state: HomeLifeState, actorId: string, now?: Date): HomeLetter[]
export declare function postDotCount(state: HomeLifeState, actorId: string, now?: Date): number
export declare function visibleItems(state: HomeLifeState, actorId: string): HomeItem[]
export declare function searchHomeLife(
  state: HomeLifeState, actorId: string, query: string, now?: Date,
): { notes: FridgeNote[]; letters: HomeLetter[]; items: HomeItem[] }
export declare function mergeHomeLifeValues(currentRaw: unknown, incomingRaw: unknown): string
export const HOME_TOOL_NAMES: readonly string[]
export declare function isHomeTool(name: string): boolean
export type HomeToolSchema = {
  type: 'function'
  function: { name: string; description: string; parameters: Record<string, unknown> }
}
export declare function homeToolSchemas(): HomeToolSchema[]
export declare function applyHomeOperation(
  state: HomeLifeState, name: string, args: Record<string, unknown>,
  ctx: { actorId: string; assistants: HomeAssistant[]; userName: string; now: Date },
): { changed: boolean; result: Record<string, unknown> }
export declare function runHomeTool(
  name: string, args: Record<string, unknown>,
  context: {
    actorId: string; assistants?: HomeAssistant[]; userName?: string
    load: () => string | null
    save: (text: string) => Promise<unknown>
    now?: Date
  },
): Promise<Record<string, unknown>>
export declare function runHomeSettlement(
  context: {
    load: () => string | null
    save: (text: string) => Promise<unknown>
    now?: Date
  },
): Promise<{ settled: boolean; state: HomeLifeState }>
