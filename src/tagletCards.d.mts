// 互动卡片协议（L1 单选卡 / L2 追问胶囊与确认卡）的类型声明。
export type TagletResolution = { choice: string; outcome?: 'confirmed' | 'cancelled'; at?: string }
export type TagletResolutions = Record<string, TagletResolution>
export type TagletBlock =
  | { kind: 'text'; text: string }
  | { kind: 'pending'; cardKind: 'option' | 'action' }
  | { kind: 'option'; question: string; choices: string[]; blockKey: string; raw: string; groupKey?: undefined }
  | { kind: 'action'; actionType: 'prompt'; title: string; detail: string; sendText: string; blockKey: string; raw: string; groupKey: string }
  | { kind: 'action'; actionType: 'confirm'; title: string; note: string; tag: string; dueAt: string;
      confirmText: string; cancelText: string; confirmLabel: string; cancelLabel: string;
      blockKey: string; raw: string; groupKey?: undefined }

export const TAGLET_CARD_PROMPT: string
export declare function parseTagletBlocks(input: unknown, options?: { streaming?: boolean }): TagletBlock[]
export declare function hasTagletCards(blocks: TagletBlock[]): boolean
export declare function applyTagletResolution(
  resolutions: TagletResolutions | undefined, blockKey: string, resolution: TagletResolution | null,
): TagletResolutions
export declare function tagletResolutionFor(
  blocks: TagletBlock[], resolutions: TagletResolutions | undefined, block: TagletBlock,
): TagletResolution | null
export declare function stripTagletCards(input: unknown): string
