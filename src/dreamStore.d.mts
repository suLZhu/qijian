export type Evidence = {id:string;sessionId:string;role:string;kind?:'memory';title?:string}
export type ProfileTrait = {
  id:string;subject:'user'|'assistant'|'relationship';kind:string;statement:string;trigger:string;
  status:'candidate'|'confirmed'|'superseded';evidence:Evidence[];evidenceMessageIds:string[];
  updatedAt:number; deletedAt?:number|null; supersededAt?:number; supersededBy?:string
}
export type DreamJob = {
  id:string;updatedAt:number;status:'running'|'queued'|'success'|'failed';mode?:'full'|'basic'|'offline'|'local'|'night-dream';
  reason?:string;attempts:number;counts?:{merged:number;archived?:number;observed:number;linked:number};traitCount?:number;summaryCount?:number;dreamSaved?:boolean
}
export type DreamRelation={id:string;decision:string;targetId:string;sourceId:string;evidenceMessageIds:string[];evidence?:Evidence[];updatedAt?:number}
export type DreamNote = {id:string;createdAt:number;monologue:string;summary:string;title?:string;dreamDay?:string;nonFactual:true;kind?:'local-sketch'|'night-dream';materialRefs?:{kind:string;sessionId?:string;id:string;role?:string;bucket?:string;at:number}[];relations?:DreamRelation[]}
export type DreamDashboard = {jobs:DreamJob[];notes:DreamNote[];traits:ProfileTrait[];relations:DreamRelation[]}
export function readDreamDashboard(person:string,db?:IDBDatabase,partition?:{workspaceId:string;userId:string;personaVersion:string},full?:boolean):Promise<DreamDashboard>
export function readLatestDreamNote(person:string,db?:IDBDatabase,partition?:{workspaceId:string;userId:string;personaVersion:string}):Promise<DreamNote|null>
export function editDreamTrait(person:string,input:{id:string;subject:ProfileTrait['subject'];action:'confirm'|'correct'|'delete'|'restore';statement?:string}):Promise<boolean>
export function applyProfileTraits(person:string,input:{traits:unknown[];evidence:{id:string;sessionId:string;role:string;content:string;kind?:'memory';title?:string}[];now?:number},db?:IDBDatabase):Promise<number>
