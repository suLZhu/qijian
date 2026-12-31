export const IDENTITY_KEY:string
export const IDENTITY_MIGRATED_KEY:string
export const CORE_MIGRATED_PREFIX:string
export const CORE_EVENT:string
export declare function coreKey(person:string):string
export declare function validCoreShape(value:unknown):boolean
export declare function validIdentityShape(value:unknown):boolean
export declare function readIdentityCard(storage?:any):any
export declare function saveIdentityCard(card:any,storage?:any):any
export declare function readCoreState(person:string,storage?:any):any
export declare function saveCoreState(person:string,state:any,storage?:any):any
export declare function coreCorruptNotice(person:string,storage?:any):string
export declare function ensureIdentityMigrated(userSettings:any,roomName?:string,storage?:any):any
export declare function identityMigratedBeforeMirrorWrite(userSettings:any,roomName?:string,storage?:any):boolean
export declare function dreamScheduleKey(person:string):string
export declare function normalizeDreamSchedule(raw:any):any
export declare function readDreamSchedule(person:string,storage?:any):any
export declare function writeDreamSchedule(person:string,patch:any,storage?:any):any
export declare function migrateLegacyMemoryOnce(people:string[],opts?:any):Promise<any>
export const UNKNOWN_PERSON:string
export declare function storedValueCorrupt(storage:any,key:string,validate:(value:any)=>boolean):boolean
export declare function isCoreCorrupt(person:string,storage?:any):boolean
export declare function isIdentityCorrupt(storage?:any):boolean
export declare function resetCorruptCore(person:string,storage?:any):any

export declare function convergeLocalMemorySnapshot(snapshot:any,storage?:any):any

export function protectCoreSources(person:string,state:any,conversations?:any[],storage?:any):any
export function readCoreForModel(person:string,conversations?:any[],storage?:any):any
