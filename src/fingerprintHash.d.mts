export const FINGERPRINT_SLICE_CHARS: number
export const FINGERPRINT_CACHE_MAX_CHARS: number
export function fingerprintHashStats(): { scans: number; yields: number; charsHashed: number; cacheHits: number; cacheMisses: number }
export function hashTextSync(text: string, seed?: number): number
export function hashTextChunked(text: string, seed?: number, sliceChars?: number): Promise<number>
export function createChunkedHasher(seed?: number, sliceChars?: number): {
  add(text: string): Promise<void>
  addSync(text: string): void
  value(): number
}
export function createValueHashCache(options?: { maxChars?: number; minChars?: number }): {
  hash(key: string, value: string): Promise<number>
  hashSync(key: string, value: string): number
  clear(): void
  readonly size: number
  readonly chars: number
  readonly maxChars: number
}
