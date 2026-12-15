export function buildBackupPayload(kindId: string, people: string[], options?: {assistant?: {id:string;name:string}}): Promise<any>
export function savePreUpdateBackup(people: string[], options?: {requiredState?: {conversations?: unknown}; verify?: () => boolean}): Promise<string>
export function savePreRestoreBackup(people: string[], options?: {requiredState?: {conversations?: unknown}; verify?: () => boolean}): Promise<string>
