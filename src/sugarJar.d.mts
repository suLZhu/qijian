export type SugarCardInput={title?:string;source:string;kind:'html'|'code';id?:string}
export type SugarCard=Required<SugarCardInput>&{savedAt:number}
type Store=Pick<Storage,'getItem'|'setItem'>
export function readSugarJar(storage:Store,owner:string):SugarCard[]
export function saveSugarCard(storage:Store,owner:string,raw:SugarCardInput):SugarCard
export function removeSugarCard(storage:Store,owner:string,id:string):boolean
