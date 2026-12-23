import type {AlbumPhoto} from './albumStore.mjs'
export const PRIVATE_ALBUM_TOOL_NAMES:string[]
export function isPrivateAlbumTool(name:string):boolean
export function privateAlbumToolSchemas():any[]
export function albumPhotoBrief(row:AlbumPhoto):Record<string,unknown>
export type AlbumImageHit={blob:Blob;sourceKind?:string;messageId?:string;conversationId?:string;senderName?:string;at?:string;name?:string}
export function runPrivateAlbumTool(name:string,args:any,options:{
  assistantId:string;
  assistants?:{id:string;name:string}[];
  resolveImage?:(query:{messageId:string;conversationId:string;attachmentIndex:number;assetId:string;latest:boolean})=>Promise<AlbumImageHit|null>;
  store?:any;
}):Promise<any>
