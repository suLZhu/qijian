export const STUDY_KEY: string
export const STUDY_UPDATED: string
export const STUDY_KINDS: readonly string[]
export const STUDY_KIND_LABELS: Record<string, string>
export const USER_READER_ID: string
export type StudyItem = {
  id: string; kind: string; title: string; body: string
  folderId: string | null; tags: string[]; sharedTo: string[]
  archived: boolean; authorId: string; lastEditedBy: string
  createdAt: string; updatedAt: string
}
export type StudyFolder = { id: string; name: string; createdBy: string; createdAt: string }
export type StudyBook = {
  id: string; title: string; author: string; source: string
  addedBy: string; note: string
  chapters: { id: string; title: string; text: string }[]
  totalChars: number; createdAt: string
}
export type StudyProgress = {
  bookId: string; readerId: string; chapterIndex: number; offset: number
  finishedAt: string | null; updatedAt: string | null
}
export type StudyAnnotation = {
  id: string; bookId: string; authorId: string; chapterIndex: number
  offset: number; quote: string; text: string
  visibility: 'public' | 'private'; replyTo: string | null
  createdAt: string; updatedAt: string; masked?: boolean; note?: string
}
export type StudyReview = {
  id: string; bookId: string; authorId: string; kind: 'review' | 'note'
  title?: string; text?: string; createdAt: string; updatedAt: string
  chapterIndex: number | null; offset: number | null
  masked?: boolean; note?: string
}
export type StudyState = {
  version: 1
  studies: Record<string, { folders: StudyFolder[]; items: StudyItem[] }>
  shelf: {
    books: StudyBook[]
    progress: Record<string, StudyProgress>
    annotations: StudyAnnotation[]
    reviews: StudyReview[]
  }
}
export declare function studyId(prefix: string): string
export declare function emptyStudyState(): StudyState
export declare function isBrokenStudyShape(raw: unknown): boolean
export declare function normalizeStudyState(raw: unknown): { state: StudyState; broken: boolean; brokenStudies: string[] }
export declare function studyOf(state: StudyState, assistantId: string): { folders: StudyFolder[]; items: StudyItem[] }
export declare function sharedWithMe(state: StudyState, assistantId: string): { ownerId: string; item: StudyItem }[]
export declare function progressOf(state: StudyState, bookId: string, readerId: string): StudyProgress
export declare function visibleReviews(
  state: StudyState, bookId: string, readerId: string,
  options?: { reveal?: boolean },
): StudyReview[]
export declare function visibleAnnotations(
  state: StudyState, bookId: string, readerId: string,
  options?: { reveal?: boolean },
): StudyAnnotation[]
export declare function splitTextToChapters(
  text: string, fallbackTitle?: string,
): { id: string; title: string; text: string }[]
export declare function decodeTextBytes(bytes: Uint8Array | ArrayBuffer): string
export declare function htmlToText(html: string): string
export declare function parseEpub(bytes: Uint8Array | ArrayBuffer): Promise<{
  title: string; author: string
  chapters: { id: string; title: string; text: string }[]
}>
export declare function makeBook(input: {
  title: string; author?: string; source?: string; addedBy?: string; note?: string
  chapters: { id: string; title: string; text: string }[]
}): StudyBook
export const STUDY_TOOL_NAMES: readonly string[]
export declare function isStudyTool(name: string): boolean
export type StudyToolSchema = {
  type: 'function'
  function: { name: string; description: string; parameters: Record<string, unknown> }
}
export declare function studyToolSchemas(): StudyToolSchema[]
export declare function mutateStudyState(
  context: { load: () => string | null; save: (text: string) => Promise<unknown> },
  change: (state: StudyState) => void,
): Promise<StudyState>
export declare function runStudyTool(
  name: string, args: Record<string, unknown>,
  context: {
    assistantId: string
    resultCap?: number
    userName?: string
    assistants?: readonly { id: string; name: string }[]
    load: () => string | null
    save: (text: string) => Promise<unknown>
  },
): Promise<Record<string, unknown>>
