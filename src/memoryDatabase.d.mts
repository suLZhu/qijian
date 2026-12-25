export const LEGACY_MEMORY_KEY: string
export const MEMORY_DATABASE: string
export const MEMORY_DB_VERSION: number
export function warmupLocalMemory(): Promise<IDBDatabase>
export function openMemoryDatabase(indexed?:IDBFactory): Promise<IDBDatabase>
export function gateMemoryDatabase(promise:Promise<unknown>):void
export function memoryDataVersion():number
export function bumpMemoryDataVersion():void
