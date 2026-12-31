export function buildBackupPayload(kindId: string, people: string[], options?: any): Promise<any>
export function savePreRestoreBackup(people: string[], options?: any): Promise<string>
export function cheapBackupFingerprint(storage?: any): Promise<string>
export function localCollectStamp(storage: any): Promise<string>
