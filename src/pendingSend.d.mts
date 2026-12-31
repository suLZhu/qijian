export const PENDING_STORAGE_KEY: string
export const PENDING_VERSION: number
export const CONTINUOUS_BATCH_MS: number

import type { ChatQuote } from './chatQuote.mjs'
export type PendingStatus = 'pending' | 'needs_review'
export type PendingIntentSource = 'direct' | 'quick-reply' | 'mini-chat' | 'voice' | 'restore-review'

export type PendingItem = {
  version: number
  id: string
  assistantId: string
  conversationId: string
  text: string
  attachments: Array<{ name?: string; type?: string; size?: number; dataUrl?: string; textContent?: string; preview?: string; assetId?: string; sticker?: boolean; voiceTranscript?: string; voiceRecognitionFailure?: unknown; audioObservation?: string; audioAnalysisFailure?: true }>
  quote?: ChatQuote
  status: PendingStatus
  privacyIntent?: 'L3_intimate'
  intentSource?: PendingIntentSource
  bubbleId: string
  bubbleShown: boolean
  createdAt: number
  updatedAt: number
}
export type PendingStore = Record<string, PendingItem[]>

export function pendingScopeKey(assistantId: string, conversationId: string): string
export function pendingBubbleId(item: PendingItem): string
export function pendingQueue(store: PendingStore | null | undefined, assistantId: string, conversationId: string): PendingItem[]
export function makePending(
  text: string,
  attachments?: Array<any>,
  opts?: { assistantId?: string; conversationId?: string; id?: string | null; now?: number; quote?: ChatQuote | null; bubbleId?: string | null; bubbleShown?: boolean; privacyIntent?: string | null; intentSource?: string | null },
): PendingItem
export function setPending(store: PendingStore | null | undefined, item: PendingItem): PendingStore
export const enqueuePendingItem: typeof setPending
export function clearPending(store: PendingStore | null | undefined, assistantId: string, conversationId: string, ids?: string[] | null): PendingStore
export function patchPendingText(store: PendingStore | null | undefined, assistantId: string, conversationId: string, text: string, id?: string | null, intent?: { privacyIntent?: string | null; intentSource?: string | null } | null): PendingStore
export function markNeedsReview(store: PendingStore | null | undefined, assistantId: string, conversationId: string, ids?: string[] | null): PendingStore
export function takePendingBatch(store: PendingStore | null | undefined, assistantId: string, conversationId: string, confirmReview?: boolean): PendingItem[]
export function settlePendingBatch(store: PendingStore | null | undefined, assistantId: string, conversationId: string, ids: string[], ok: boolean): PendingStore
export function composePendingBatchText<T extends { text: string }>(items: T[], formatItem?: (item: T, index: number) => string): string
export function recoverPending(raw: unknown): PendingItem | null
export function loadPendingSends(storage: { getItem(k: string): string | null } | null | undefined): PendingStore
export function savePendingSends(storage: { setItem(k: string, v: string): void } | null | undefined, store: PendingStore | null | undefined): PendingStore

export function clearAcceptedPending(store: PendingStore, conversations: Record<string, {id: string; messages?: Array<{id?: string; role: string; content: string; incomplete?: boolean; nonFactual?: boolean; attachments?: unknown[]}>}[]>): PendingStore
export declare const validPendingShape: (value: unknown) => boolean
export const PENDING_PRIVACY_INTENT: 'L3_intimate'
export const PENDING_INTENT_SOURCES: PendingIntentSource[]
export function validPrivacyIntent(value: unknown): 'L3_intimate' | undefined
export function validIntentSource(value: unknown): PendingIntentSource | undefined
export function pendingBatchPrivacyIntent(batch: PendingItem[] | null | undefined): 'L3_intimate' | undefined
export function persistPendingBatchForDispatch(storage: { setItem(k: string, v: string): void } | null | undefined, store: PendingStore, assistantId: string, conversationId: string, ids: string[]): { ok: boolean; store: PendingStore; error: unknown }
export function reconcilePendingAfterRestore(store: PendingStore, opts?: { conversations?: Record<string, Array<{ id: string; messages?: Array<any> }>>; strict?: boolean; assistants?: string[] | null }): { store: PendingStore; kept: number; dropped: number; isolated: number }
