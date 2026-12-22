export type SugarCardInput={title?:string;source:string;kind:'html'|'code';id?:string}
export type SugarCard=Required<SugarCardInput>&{savedAt:number}
type Store=Pick<Storage,'getItem'|'setItem'>
export function readSugarJar(storage:Store,owner:string):SugarCard[]
export function saveSugarCard(storage:Store,owner:string,raw:SugarCardInput):SugarCard
export function removeSugarCard(storage:Store,owner:string,id:string):boolean

export const SUGAR_JAR_UPDATED:string
export function sugarJarToolSchema():any
export function runSugarJarTool(storage:Store,owner:string,args:Record<string,unknown>):Record<string,unknown>
