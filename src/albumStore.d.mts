export type AlbumSourceKind='import'|'chat'|'generated'|'attachment'|'shared'
export type AlbumPhoto={workspaceId:string;userId:string;assistantId:string;personaVersion:string;id:string;mime:string;bytes:number;digest:string;note:string;date:string;pinned:boolean;createdAt?:number;updatedAt:number;activityAt:number;activity:'added'|'edited';deletedAt:number|null;
  savedBy?:'user'|'assistant';editedBy?:'user'|'assistant';sourceKind?:AlbumSourceKind;sourceMessageId?:string;sourceConversationId?:string;sourceSenderName?:string;sourceAt?:string;sourceName?:string;
  sharedFromAssistantId?:string;sharedFromName?:string;originPhotoId?:string;idempotencyKey?:string}
export type AlbumPhotoOptions={note?:string;date?:string;pinned?:boolean;savedBy?:'user'|'assistant';editedBy?:'user'|'assistant';sourceKind?:AlbumSourceKind;
  sourceMessageId?:string;sourceConversationId?:string;sourceSenderName?:string;sourceAt?:string;sourceName?:string;
  sharedFromAssistantId?:string;sharedFromName?:string;originPhotoId?:string;idempotencyKey?:string}
export const ALBUM_UPDATED:string
export const ALBUM_LIMIT:number
export const ALBUM_SOURCE_KINDS:AlbumSourceKind[]
export function listAlbum(person:string):Promise<AlbumPhoto[]>
export function albumAsset(row:AlbumPhoto):Promise<Blob|null>
export function addAlbumPhoto(person:string,blob:Blob,options?:AlbumPhotoOptions):Promise<AlbumPhoto>
export function editAlbumPhoto(person:string,id:string,patch:{note?:string;date?:string;pinned?:boolean;trash?:boolean;editedBy?:'user'|'assistant'}):Promise<void>
export function purgeAlbumPhoto(person:string,id:string):Promise<void>
export function exportAlbumSnapshot(db?:any):Promise<{rows:any[];assets:any[]}>
export function exportAlbumIndex(db?:any):Promise<{rows:any[];assets:any[]}>
export function readAlbumAssetBytes(row:any,db?:any):Promise<Uint8Array>
export function restoreAlbumSnapshot(snapshot:any,options?:{replace?:boolean;keepKeys?:string[]},db?:any):Promise<()=>Promise<void>>
