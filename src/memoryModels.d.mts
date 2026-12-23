import type { Vendor } from './vendors.mjs'
export type MemoryModelSlot = { vendorId: string; model: string }
export type MemoryModels = { organize: MemoryModelSlot; embed: MemoryModelSlot }
export type EmbeddingTarget = { endpoint: string; apiKey: string; model: string }

export const MEMORY_MODELS_KEY: string
export const EMPTY_MEMORY_MODELS: MemoryModels
export function normalizeMemoryModels(raw: unknown): MemoryModels
export function readMemoryModels(person?: string): MemoryModels
export function writeMemoryModels(next: MemoryModels, person?: string): MemoryModels
export function memoryModelOptions(vendors: readonly Vendor[]): { vendorId: string; model: string; label: string }[]
export function embeddingTarget(vendors: any[], slot: MemoryModelSlot): EmbeddingTarget | null
export function embedText(target: EmbeddingTarget | null, input: string, fetchImpl?: typeof fetch): Promise<number[] | null>
export function cosine(a: unknown, b: unknown): number

export function validMemoryVector(value: unknown): value is number[]
export function isCheapOrganizeModel(model: string): boolean
export function pickOrganizeSlot(vendors: any[], options?: {slot?: MemoryModelSlot | null; chatVendorId?: string}): {slot: MemoryModelSlot | undefined; source: string; cheap: boolean}
export declare const validMemoryModelsShape: (value: unknown) => boolean
