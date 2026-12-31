export type SugarAnchor={conversationId:string;messageId:string;source?:'group';assistantId?:string}
export type SugarCardInput={
  title?:string;source:string;kind:'html'|'code'|'text';id?:string
  ownerKind?:'user'|'assistant';language?:string;authorName?:string
  authorId?:string;lastEditedBy?:string;actorId?:string
  partial?:boolean;private?:boolean;anchor?:SugarAnchor
}
export type SugarCard=Required<Pick<SugarCardInput,'title'|'source'|'kind'>>&
  Omit<SugarCardInput,'title'|'source'|'kind'|'id'>&{id:string;savedAt:number;ownerKind:'user'|'assistant'}
type Store=Pick<Storage,'getItem'|'setItem'>
export function readSugarJar(storage:Store,owner:string):SugarCard[]
export function saveSugarCard(storage:Store,owner:string,raw:SugarCardInput):SugarCard
export function removeSugarCard(storage:Store,owner:string,id:string):boolean
export function readUserFavorites(storage:Store):SugarCard[]
export function saveUserFavorite(storage:Store,raw:SugarCardInput):SugarCard
export function removeUserFavorite(storage:Store,id:string):boolean

export const SUGAR_JAR_UPDATED:string
export const USER_SUGAR_OWNER:string
export function sugarJarToolSchema():any
export function runSugarJarTool(storage:Store,owner:string,args:Record<string,unknown>):Record<string,unknown>
