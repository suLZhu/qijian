import type {MidTermDay} from './midTermMemory.mjs'
export type OrganizeEvidence = {id:string;sessionId:string;role:string;content:string;at:number;date?:string;kind?:'memory';title?:string}
export type OrganizeFactCandidate = {title:string;content:string;category:string;keywords:string;kind:'fact'|'joke'|'hypothesis'|'mood'|'changed';sensitive:boolean;factKey?:string;event?:{title:string;status:'open'|'done';nodeText:string;nodeKind?:'start'|'progress'|'done'|'mention'|'reopen';at?:string};evidenceIds:string[]}
export type OrganizeParsed = {days:(MidTermDay&{sourceIds:string[];events:(MidTermDay['events'][number]&{sourceIds:string[]})[]})[];traits:unknown[];facts:OrganizeFactCandidate[]}
export type OrganizeRoundResult = {status:string;days?:number;traits?:number;facts?:number;evidence?:number;bootstrap?:boolean;profileDue?:boolean;retried?:boolean;split?:boolean;backlog?:boolean;missingDates?:string[];attempt?:number;reason?:string}
export const ORGANIZE_INTERVAL_MS:number
export const PROFILE_INTERVAL_MS:number
export function organizeRoundPrecheck(person:string,options?:{now?:number;storage?:Storage;manual?:boolean;enabled?:boolean;timeZone?:string}):boolean
export function profileDueInRound(person:string,options?:{now?:number;storage?:Storage;manual?:boolean}):boolean
export function collectOrganizeChatEvidence(input:{conversations?:unknown[];since?:number;cursorKeys?:string[];now?:number;timeZone?:string;allow?:(conv:unknown,msg:unknown)=>boolean;limit?:number;redactAmounts?:boolean;userName?:string;pronoun?:string}):OrganizeEvidence[]
export function buildOrganizeMessages(input:{name?:string;existingTraits?:unknown[];existingDays?:MidTermDay[];evidence?:OrganizeEvidence[];profileDue?:boolean;bootstrap?:boolean;redactAmounts?:boolean;userName?:string;pronoun?:string}):{role:string;content:string}[]
export function parseOrganizeReply(raw:unknown):OrganizeParsed|null
export function isOrganizeRefusal(raw:unknown):boolean
export function runOrganizeRound(input:{person:string;conversations?:unknown[];memories?:unknown[];existingTraits?:unknown[];generate:(messages:{role:string;content:string}[])=>Promise<unknown>;name?:string;manual?:boolean;now?:()=>number;storage?:Storage;db?:IDBDatabase;allow?:(conv:unknown,msg:unknown)=>boolean;timeZone?:string;enabled?:boolean;stillCurrent?:()=>boolean;redactAmounts?:boolean;userName?:string;pronoun?:string}):Promise<OrganizeRoundResult>
export const ORGANIZE_BATCH_MESSAGES:number
export const ORGANIZE_ROUND_MESSAGES:number
export function chunkOrganizeEvidence(evidence:OrganizeEvidence[],options?:{maxMessages?:number;maxChars?:number}):OrganizeEvidence[][]
