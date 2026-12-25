export type RegenerateContext = {
  userIndex: number
  assistantIndex: number
  userMessage: { role: 'user' | 'assistant'; content: string; id?: string; attachments?: Array<Record<string, unknown>>; quote?: any }
  original: { role: 'user' | 'assistant'; content: string; id?: string; usage?: Record<string, number | string | undefined>; attachments?: Array<Record<string, unknown>>; taskRunId?: string }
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
