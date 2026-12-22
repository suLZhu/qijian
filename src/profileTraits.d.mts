export type ProfileEvidence = {id:string;sessionId:string;role:string;content:string;at:number;kind?:'memory';title?:string}
export type ProfileState = {bootstrapped?:boolean;lastRunAt?:number;cursor?:number;lastTraitCount?:number;nextAttemptAt?:number;lastCheckAt?:number;lastErrorAt?:number}
export type ProfileRunResult = {status:string;traits?:number;evidence?:number;bootstrap?:boolean;reason?:string}
export function readProfileState(person:string,storage?:Storage):ProfileState|null
export function writeProfileState(person:string,state:ProfileState,storage?:Storage):void
export function profileTraitsPrecheck(person:string,options?:{now?:number;storage?:Storage;manual?:boolean}):boolean
export function collectProfileEvidence(input:{conversations?:unknown[];memories?:unknown[];since?:number;bootstrap?:boolean;now?:number;allow?:(conv:unknown,msg:unknown)=>boolean}):ProfileEvidence[]
export function buildProfileMessages(input:{name?:string;existingTraits?:unknown[];evidence?:ProfileEvidence[];bootstrap?:boolean}):{role:string;content:string}[]
export function parseProfileReply(raw:unknown):unknown[]|null
export function runProfileTraits(input:{person:string;conversations?:unknown[];memories?:unknown[];existingTraits?:unknown[];generate:(messages:{role:string;content:string}[])=>Promise<unknown>;name?:string;manual?:boolean;now?:()=>number;storage?:Storage;db?:IDBDatabase;allow?:(conv:unknown,msg:unknown)=>boolean;stillCurrent?:()=>boolean}):Promise<ProfileRunResult>
