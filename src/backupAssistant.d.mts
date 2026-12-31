export function isAssistantBackupKind(kind: string): boolean
export function scopedChatAssetIds(local: Record<string,string>, id: string): Set<string>
export function scopeAssistantBackup(payload: any, kind: string, id: string, options?: {exporting?:boolean;name?:string}): any
export function mergeAssistantChatRestore(storage: Storage, incoming: Record<string,string>, id: string, completeChat?:{conversations:Record<string,any[]>;activeConversationIds:Record<string,string>}): Record<string,string>
