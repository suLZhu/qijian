export function buildBackupPayload(kindId: string, people: string[], options?: {assistant?: {id:string;name:string}}): Promise<any>
export function savePreUpdateBackup(people: string[], options?: {requiredState?: {conversations?: unknown}; verify?: () => boolean; onProgress?: (info: {stage: string; percent?: number; label?: string; hasFallback?: boolean}) => void}): Promise<any>
export function savePreRestoreBackup(people: string[], options?: {requiredState?: {conversations?: unknown}; verify?: () => boolean}): Promise<string>
