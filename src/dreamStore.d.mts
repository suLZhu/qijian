export type Evidence = {id:string;sessionId:string;role:string}
export type ProfileTrait = {
  id:string;subject:'user'|'assistant'|'relationship';kind:string;statement:string;trigger:string;
  status:'candidate'|'confirmed'|'superseded';evidence:Evidence[];evidenceMessageIds:string[];
  updatedAt:number; supersededAt?:number; supersededBy?:string
}
export type DreamJob = {
  id:string;updatedAt:number;status:'running'|'queued'|'success';mode?:'full'|'basic'|'offline';
  reason?:string;attempts:number;counts?:{merged:number;observed:number;linked:number};traitCount?:number;summaryCount?:number;dreamSaved?:boolean
}
export type DreamNote = {id:string;createdAt:number;monologue:string;summary:string;nonFactual:true}
export type DreamDashboard = {jobs:DreamJob[];notes:DreamNote[];traits:ProfileTrait[];relations:{id:string;decision:string;targetId:string;sourceId:string;evidenceMessageIds:string[]}[]}
export function readDreamDashboard(person:string):Promise<DreamDashboard>
export function editDreamTrait(person:string,input:{id:string;subject:ProfileTrait['subject'];action:'confirm'|'correct'|'delete';statement?:string}):Promise<boolean>
