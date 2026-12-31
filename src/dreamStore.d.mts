export type DreamJob = {
  id:string;updatedAt:number;status:'running'|'queued'|'success'|'failed';mode?:string;
  reason?:string;attempts:number;dreamSaved?:boolean
}
export type DreamNote = {id:string;createdAt:number;monologue:string;summary:string;title?:string;dreamDay?:string;nonFactual:true;kind?:string;materialRefs?:{kind:string;sessionId?:string;id:string;role?:string;bucket?:string;at:number}[]}
export type DreamDashboard = {jobs:DreamJob[];notes:DreamNote[]}
export const DREAM_TABLES: string[]
export function readDreamDashboard(person:string,db?:IDBDatabase,partition?:{workspaceId:string;userId:string;personaVersion:string},full?:boolean):Promise<DreamDashboard>
export function readLatestDreamNote(person:string,db?:IDBDatabase,partition?:{workspaceId:string;userId:string;personaVersion:string}):Promise<DreamNote|null>
export function restoreDreamData(data:unknown,db?:IDBDatabase,options?:{replace?:boolean}):Promise<()=>Promise<void>>
