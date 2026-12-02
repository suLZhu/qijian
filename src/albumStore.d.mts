export type AlbumPhoto={workspaceId:string;userId:string;assistantId:string;personaVersion:string;id:string;mime:string;bytes:number;digest:string;note:string;date:string;pinned:boolean;updatedAt:number;activityAt:number;activity:'added'|'edited';deletedAt:number|null}
export const ALBUM_UPDATED:string
export const ALBUM_LIMIT:number
export function listAlbum(person:string):Promise<AlbumPhoto[]>
export function albumAsset(row:AlbumPhoto):Promise<Blob|null>
export function addAlbumPhoto(person:string,blob:Blob,options?:{note?:string;date?:string}):Promise<AlbumPhoto>
export function editAlbumPhoto(person:string,id:string,patch:{note?:string;date?:string;pinned?:boolean;trash?:boolean}):Promise<void>
