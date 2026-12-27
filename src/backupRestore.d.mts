export function executeBackupRestore(input: {storage:Storage; local:Record<string,string>; applyIndexed:()=>Promise<()=>Promise<void>>; syncServer:()=>Promise<void>; markPending:boolean; memoryBackup?:string; memoryTombstones?:unknown; serverMemory?:unknown; emotionBackup?:unknown; dreamBackup?:unknown; albumBackup?:unknown; chatAssistant?:string; useIndexedChats?:boolean; mode?:'merge'|'replace'; snapshotMerge?:boolean; clearVectors?:()=>Promise<unknown>; restoreScope?:'full'|'partial'; slim?:boolean; keepAlbumKeys?:string[]}):Promise<void>
export function mergeSnapshotRestore(storage:any, restored:Record<string,string>):Record<string,string>
export function needsRestoredSnapshotSync(local:Record<string,string>,kind:string,localMode:boolean,crossMode:boolean):boolean
export const DESTROYED_INTERCEPT_PREFIX: string
export function mergeDestroyedInterceptRestore(storage:any, restored:Record<string,string>):Record<string,string>
