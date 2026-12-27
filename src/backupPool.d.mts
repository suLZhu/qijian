export const POOL_KNOWN_INDEX_KEY: string
export function readPoolKnownIndex(storage: any): Record<string, any>
export function writePoolKnownIndex(storage: any, index: any): boolean
export function syncMediaPool(descriptors: any[], pool: any, options?: any): Promise<any>
export function poolReconcile(mediaIndex: any[], poolFiles: any[]): any
export function poolOrphanPlan(poolFiles: any[], referencedHashes: any): any
export function resolveSlimRestore(payload: any, pool: any, options?: any): Promise<any>
export function collectPoolReferencedHashes(files: any[], deps: any): Promise<Set<string>>
export function readCurrentRosterLocal(storage: any, deps?: any): Promise<Record<string, string>>
export function manualCleanupPlan(files: any[], options?: any): any
export function legacySecretBackupNames(files: any[]): string[]
