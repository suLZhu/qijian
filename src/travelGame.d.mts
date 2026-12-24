export const TRAVEL_KEY: string
export const TRAVEL_EVENT: string
export type TravelTheme={id:string;title:string;scene:string;invitation:string}
export type TravelReply={assistantId:string;text:string;at:number}
export type TravelTurn={id:string;at:number;observation:string;replies:TravelReply[];skipped:string[]}
export type TravelTrip={id:string;theme:TravelTheme;players:string[];startedAt:number;finishedAt:number|null;turns:TravelTurn[]}
export type TravelPostcard={id:string;tripId:string;turnId:string;at:number}
export type TravelState={version:1;themes:TravelTheme[];activeId:string|null;trips:TravelTrip[];postcards:TravelPostcard[]}
export const TRAVEL_THEMES:TravelTheme[]
export function validTravelState(s:unknown):boolean
export function travelStorageNotice():string
export function readTravelState(storage?:Storage):TravelState
export function pendingTravelPlayers(trip:TravelTrip|null|undefined,turn:TravelTurn|null|undefined):string[]
export function importTravelThemes(raw:unknown,storage?:Storage,mode?:'replace'|'merge'):TravelState
export function clearTravelThemes(storage?:Storage):TravelState
export function deleteTravelTrip(tripId:string,storage?:Storage):TravelState
export function deleteTravelPostcard(cardId:string,storage?:Storage):TravelState
export function clearFinishedTravelTrips(storage?:Storage):TravelState
export function startTravel(config:{themeId:string;players:string[]},storage?:Storage,now?:number):TravelState
export function addTravelTurn(tripId:string,observation:string,storage?:Storage,now?:number):TravelState
export function travelReplyRequest(tripId:string,turnId:string,assistantId:string,storage?:Storage):{kind:'travel';useRecent:false;prompt:string;history:{role:'user'|'assistant';content:string}[]}
export function saveTravelReply(tripId:string,turnId:string,assistantId:string,text:string,storage?:Storage,now?:number):TravelState
export function skipTravelPending(tripId:string,turnId:string,storage?:Storage):TravelState
export function collectTravelPostcard(tripId:string,turnId:string,storage?:Storage,now?:number):TravelState
export function finishTravel(tripId:string,storage?:Storage,now?:number):TravelState
