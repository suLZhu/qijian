export const VECTOR_EMBED_MODEL: string
export const VECTOR_RERANK_MODEL: string
export const SILICONFLOW_ENDPOINT: string
export const VECTOR_DB: string
export function estimateTokens(text: unknown): number
export type VectorConfig = { enabled: boolean; rerank: boolean; apiKey: string; endpoint: string; embedModel: string; rerankModel: string }
export function vectorConfigKey(person: string): string
export function normalizeVectorConfig(raw: unknown): VectorConfig
export function readVectorConfig(person?: string, storage?: Pick<Storage, 'getItem'>): VectorConfig
export function writeVectorConfig(person: string, next: Partial<VectorConfig>, storage?: Pick<Storage, 'setItem'>): VectorConfig
export type VectorTarget = { endpoint: string; embeddingsUrl: string; rerankUrl: string; apiKey: string; model: string; rerankModel: string; silicon: boolean }
export function resolveVectorTarget(input: { vendors?: any[]; config?: Partial<VectorConfig> | null }): { target: VectorTarget | null; source: string | null; reason: string }
export function vectorModelKey(target: VectorTarget | null): string
export function hashText(text: unknown): string
export type VectorUsageInfo = { ok: boolean; status: number; model: string; endpoint: string; usage?: unknown; estimatedTokens: number; pausedUntil?: number }
export function embedBatch(target: VectorTarget, texts: string[], fetchImpl?: typeof fetch, onUsage?: (info: VectorUsageInfo) => void): Promise<number[][]>
export function embedQuery(target: VectorTarget, text: string, fetchImpl?: typeof fetch, onUsage?: (info: VectorUsageInfo) => void): Promise<number[] | null>
export function rerankDocuments(target: VectorTarget, query: string, documents: string[], fetchImpl?: typeof fetch, onUsage?: (info: VectorUsageInfo) => void): Promise<{ index: number; score: number }[] | null>
export type VectorRow = { key: string; person: string; kind: string; refId: string; sessionId: string; role: string; at: string; title: string; snippet: string; model: string; hash: string; vector: number[]; updatedAt: string }
export type VectorStore = { getAll(person: string): Promise<VectorRow[]>; putMany(rows: VectorRow[]): Promise<number>; deleteKeys(keys: string[]): Promise<number>; clearAll(): Promise<number> }
export function createVectorStore(options?: { indexed?: IDBFactory }): VectorStore
export function vectorStore(): VectorStore
export type VectorItem = { key: string; person: string; kind: string; refId: string; sessionId: string; role: string; at: string; title: string; text: string; model: string }
export function messageVectorItems(input: { person: string; conversations: any[]; allow?: (conv: any, msg: any) => boolean; model: string }): VectorItem[]
export type VectorIndexer = { enqueue(items: VectorItem[]): number; reconcile?(person:string,kinds:Set<string>,wanted:Map<string,VectorItem>):void; stats: { queued: number; indexed: number; failed: number; batches: number; lastError: string }; whenIdle(): Promise<void>; pendingCount: number }
export function createVectorIndexer(options: { target: VectorTarget; store: VectorStore; fetchImpl?: typeof fetch; batchSize?: number; minIntervalMs?: number; maxRetries?: number; maxPending?:number; canSubmit?:(item:VectorItem)=>boolean; sleep?: (ms: number) => Promise<void>; now?: () => number; onUsage?: (info: VectorUsageInfo, batch: unknown[]) => void }): VectorIndexer
export function sharedVectorIndexer(target: VectorTarget, store?: VectorStore, onUsage?: (info: VectorUsageInfo, batch: unknown[]) => void, canSubmit?:(item:VectorItem)=>boolean): VectorIndexer
export function syncVectorIndex(input: { person: string; desired: VectorItem[]; kinds?: string[]; store?: VectorStore; indexer?: VectorIndexer; maxEnqueue?: number; authoritative?: boolean; allowEmpty?: boolean; preserveStale?: (row: VectorRow) => boolean; includeRows?:boolean }): Promise<{ desired: number; existing: number; stale: number; pruned: boolean; changed: number; queued: number; remaining: number; rows?:VectorRow[] }>
export function semanticHits(rows: VectorRow[], queryVector: number[] | null, options?: { kind?: string; limit?: number; minScore?: number; excludeIds?: Set<string>; model?: string }): { row: VectorRow; score: number }[]
export function runHistoryPreRetrieval(input: { index: any; text: string; recent?: unknown[]; now?: number; timeZone?: string; excludeIds?: Set<string>; queryVector?: number[] | null; messageRows?: VectorRow[]; model?: string; rerank?: ((docs: string[]) => Promise<{ index: number; score: number }[] | null>) | null; budget?: number; maxSegments?: number; semanticIncomplete?: boolean }): Promise<{ context: string; hits: any[]; diagnostic: any }>
export declare const validVectorConfigShape: (value: unknown) => boolean
export function canVectorizeQuery(text: unknown): boolean
