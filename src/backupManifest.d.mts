export function canonicalJson(value: any): string
export function attachBackupManifest(payload: any): Promise<any>
export function verifyBackupManifest(payload: any): Promise<{ verified: boolean; legacy: boolean; sections?: number; totalBytes?: number }>
