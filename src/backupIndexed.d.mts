export function collectBackupIndexed(kind: string): Promise<Record<string, unknown>>
export function applyBackupIndexed(kind: string, data: unknown, ops?: undefined, options?: {preserveExisting?:boolean; replace?:boolean; keepAttachmentIds?:string[]}): Promise<() => Promise<void>>
