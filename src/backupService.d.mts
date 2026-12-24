export function buildBackupPayload(kindId: string, people: string[], options?: {assistant?: {id:string;name:string}}): Promise<any>
export function savePreRestoreBackup(people: string[], options?: {requiredState?: {conversations?: unknown}; verify?: () => boolean}): Promise<string>
export function cheapBackupFingerprint(storage?: any): Promise<string>
export function localCollectStamp(storage: any): Promise<string>
