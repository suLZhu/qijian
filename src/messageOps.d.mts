export type RegenerateMessage = {
  role: 'user' | 'assistant'; content: string; id?: string
  attachments?: Array<Record<string, unknown>>; quote?: any
  privacyLevel?: string; usage?: Record<string, number | string | undefined>
  taskRunId?: string
}
export type RegenerateContext = {
  userIndex: number
  assistantIndex: number
  userMessage: RegenerateMessage
  original: RegenerateMessage
  batchStartIndex: number
  batchMessages: RegenerateMessage[]
}

type RegeneratableMessages = ReadonlyArray<{ role: string; content: string; id?: string; taskRunId?: string }> | null | undefined

export function latestRegeneratableMessageId(list: RegeneratableMessages): string | undefined

export function resolveRegenerateContext(
  list: RegeneratableMessages,
  assistantId: string,
): RegenerateContext | null

export function alignMessageIds<T extends { id?: string; role: 'user' | 'assistant'; content: string }>(
  viewList: T[] | null | undefined,
  convList: T[] | null | undefined,
): { view: T[] | null; conv: T[]; changed: boolean }
export function pickTurnAnchorId(
  rows: Array<{ id?: string; text?: string; content?: string }>,
  memoryText?: string,
): string
