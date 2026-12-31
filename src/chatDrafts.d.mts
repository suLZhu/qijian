export const CHAT_DRAFTS_KEY: string

export type ChatDraftStore = {
  get(key: string): string
  set(key: string, value: string | ((previous: string) => string)): string
  setIf(key: string, expected: string, value: string): boolean
  remove(key: string): boolean
  subscribe(key: string, listener: () => void): () => void
  snapshot(): Record<string, string>
  persistError(): string
  flush(): boolean
}

export function createChatDraftStore(
  storage: { getItem(k: string): string | null; setItem(k: string, v: string): void } | null | undefined,
): ChatDraftStore
export function getChatDraft(key: string): string
export function setChatDraft(key: string, value: string | ((previous: string) => string)): string
export function setChatDraftIf(key: string, expected: string, value: string): boolean
export function removeChatDraft(key: string): boolean
export function subscribeChatDraft(key: string, listener: () => void): () => void
export declare const validChatDraftsShape: (value: unknown) => boolean
