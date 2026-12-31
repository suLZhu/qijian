export const CANDY_KEY: string
export const CANDY_UPDATED: string
export const CANDY_SHAPES: readonly string[]
export const CANDY_SHAPE_LABELS: Record<string, string>
export const JAR_SHAPES: readonly string[]
export const WRAPPER_PATTERNS: readonly string[]
export const CABINET_MATERIALS: readonly string[]
export const CABINET_WALLPAPERS: readonly string[]
export const CABINET_LIGHTING: readonly string[]
export const DECOR_KINDS: readonly string[]
export const DECOR_KIND_LABELS: Record<string, string>
export type CabinetDecor = {
  material: string; wallpaper: string; shelfStyle: string
  lighting: string; frameColor: string; note: string
}
export type CandyShelf = { id: string; name: string; order: number }
export type JarAppearance = {
  shape: string; material: string; lid: string; label: string
  ribbon: string; glassTint: string; accentColor: string
}
export type CandyJar = {
  id: string; name: string; theme: string; shelfId: string | null
  position: number; appearance: JarAppearance; trashedAt: string | null
  createdAt: string; updatedAt: string
}
export type CandyWrapper = { color: string; pattern: string; twist: string }
export type CandySnapshot = {
  messageId: string; conversationId: string; conversationTitle: string
  senderId: string; senderName: string; role: 'user' | 'assistant'
  text: string; at: string; source: 'private' | 'group'
}
export type Candy = {
  id: string; jarId: string | null; flavor: string; shape: string
  wrapper: CandyWrapper; position: number; note: string
  notes: { text: string; at: string }[]; snapshot: CandySnapshot
  idempotencyKey: string; trashedAt: string | null
  createdAt: string; updatedAt: string
}
export type CabinetDecoration = {
  id: string; kind: string; label: string; color: string
  shelfId: string | null; position: number; size: string; createdAt: string
}
export type CandyCabinet = {
  decor: CabinetDecor; shelves: CandyShelf[]; jars: CandyJar[]
  candies: Candy[]; decorations: CabinetDecoration[]; updatedAt: string | null
}
export type CandyState = { version: 1; cabinets: Record<string, CandyCabinet> }
export declare function candyId(prefix: string): string
export declare function emptyCabinet(): CandyCabinet
export declare function emptyCandyState(): CandyState
export declare function isBrokenCabinetShape(raw: unknown): boolean
export declare function normalizeCandyState(raw: unknown): { state: CandyState; broken: boolean; brokenCabinets: string[] }
export declare function cabinetOf(state: CandyState, assistantId: string): CandyCabinet
export declare function jarCandies(cabinet: CandyCabinet, jarId: string): Candy[]
export declare function unjarredCandies(cabinet: CandyCabinet): Candy[]
export declare function jarFillLevel(count: number): number
export declare function cabinetWidgetView(cabinet: CandyCabinet): {
  decor: CabinetDecor; shelves: CandyShelf[]
  jars: {
    id: string; name: string; theme: string; shelfId: string | null
    position: number; appearance: JarAppearance; candyCount: number
    fill: number
    candies: { id: string; shape: string; wrapper: CandyWrapper }[]
  }[]
  decorations: CabinetDecoration[]; totalCandies: number
  unjarredCandies: { id: string; shape: string; wrapper: CandyWrapper }[]
  unjarredCount: number
}
export declare function randomCandy(
  cabinet: CandyCabinet,
  options?: { jarId?: string | null; random?: () => number },
): Candy | null
export const CANDY_TOOL_NAMES: readonly string[]
export declare function isCandyTool(name: string): boolean
export type CandyToolSchema = {
  type: 'function'
  function: { name: string; description: string; parameters: Record<string, unknown> }
}
export declare function candyToolSchemas(): CandyToolSchema[]
export declare function runCandyTool(
  name: string, args: Record<string, unknown>,
  context: {
    assistantId: string
    load: () => string | null
    save: (text: string) => Promise<unknown>
    resolveMessage?: (query: {
      messageId: string; conversationId: string; quote: string
    }) => Promise<CandySnapshot | null> | CandySnapshot | null
    random?: () => number
  },
): Promise<Record<string, unknown>>
