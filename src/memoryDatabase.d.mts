export const LEGACY_MEMORY_KEY: string
export function warmupLocalMemory(): Promise<IDBDatabase>
export function restoreLocalMemories(raw: string): Promise<() => Promise<void>>
export function memoryTransaction(person?: string): Promise<Record<string, unknown>[]>
export function gateMemoryDatabase(promise:Promise<unknown>):void
