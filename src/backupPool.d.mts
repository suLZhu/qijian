export const POOL_KNOWN_INDEX_KEY: string
export function readPoolKnownIndex(storage: any): Record<string, any>
export function writePoolKnownIndex(storage: any, index: any): boolean
export function syncMediaPool(descriptors: any[], pool: any, options?: any): Promise<any>
export function poolOrphanPlan(poolFiles: any[], referencedHashes: any): any
export function resolveSlimRestore(payload: any, pool: any, options?: any): Promise<any>
export function collectPoolReferencedHashes(files: any[], deps: any): Promise<Set<string>>
export function readCurrentRosterLocal(storage: any, deps?: any): Promise<Record<string, string>>
export function legacySecretBackupNames(files: any[]): string[]
export function beginBackupOperation(storage: any): (() => void) | null
export function verifyPoolReferences(data: any, pool: any): Promise<boolean>
export function syncSlimPayloadMedia(payload: any, pool: any, options?: any): Promise<any>
export function inspectPoolReferences(data: any, pool: any, options?: { includeIndex?: boolean }): Promise<any>

export function mediaReferences(data?: any): Set<string>
