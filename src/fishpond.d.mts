export const FISH_KEY:string
export const FISH_EVENT:string
export const PONDS:string[]
export type FishRound={id:string;pond:string;target:string;conversationId:string;players:string[];startedAt:number}
export type FishRecord=FishRound & {result:'caught'|'escaped'|'cancelled';winner?:string|null;messageId?:string;finishedAt:number}
export type FishState={version:1;round:FishRound|null;records:FishRecord[];pack?:Record<string,string[]>}
export function validFishState(s:unknown):boolean
export function fishSaveError():string
export function readFishState(storage?:Storage):FishState
export function startFishRound(config:Pick<FishRound,'pond'|'target'|'conversationId'|'players'>,storage?:Storage,now?:number):FishState
export function importFishPack(raw:unknown,storage?:Storage):FishState
export function cancelFishRound(storage?:Storage,now?:number):FishState
export function fishRoundToken(conversationId:string,assistantId?:string,storage?:Storage,now?:number):string|null
export function fishDialogueText(text:string):string
export function matchFishWord(text:string,target:string):boolean
export function recordFishMessage(event:{roundId:string|null;conversationId:string;assistantId:string;messageId:string;role:'user'|'assistant';text:string;eligible?:boolean},storage?:Storage,now?:number):FishRecord|null
