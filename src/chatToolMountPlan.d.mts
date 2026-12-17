type Tool={ type:string; function:{name:string;description:string;parameters:unknown} }
type Route={name:string;connectionName?:string}
export const TOOL_LOOKUP:string
export const CORE_TOOL_NAMES:string[]
export type ChatToolMountPlan={
  selectedIds():string[]
  nextRemembered():{id:string;left:number}[]
  schemas(includeLookup?:boolean):Tool[]
  lookup(query:unknown):{loaded:unknown[];message:string}
}
export function createChatToolMountPlan(tools:Tool[],options?:{
  text?:string;routes?:ReadonlyMap<string,Route>;isCompleted?:(name:string)=>boolean;allowOpening?:boolean;remembered?:(string|{id:string;left:number})[];
}):ChatToolMountPlan
