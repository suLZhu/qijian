type Tool={ type:string; function:{name:string;description:string;parameters:unknown} }
type Route={name:string;connectionName?:string;id?:string;rawSchema?:unknown}
export const TOOL_LOOKUP:string
export const TOOL_DESCRIBE:string
export const TOOL_EXECUTE:string
export const TOOL_BRIDGE_NAMES:string[]
export const CORE_TOOL_NAMES:string[]
export const MAX_TOOL_DEFINITION_CHARS:number
export type ChatToolMountPlan={
  readonly metadataProgress:number
  beginRound():void
  updateDenied(names:unknown):void
  selectedIds():string[]
  nextRemembered():{id:string;left:number}[]
  schemas(includeLookup?:boolean):Tool[]
  lookup(query:unknown):any
  describe(args:Record<string,unknown>):any
  resolveExecution(args:Record<string,unknown>):Promise<{ok:true;name:string;args:Record<string,unknown>;schema:unknown;tool:Tool}|{ok:false;error:string;message:string}>
  markExecuted(name:string):void
}
export function createChatToolMountPlan(tools:Tool[],options?:{
  text?:string;routes?:ReadonlyMap<string,Route>;remembered?:(string|{id:string;left:number})[];deniedNames?:Set<string>|null;allowLookup?:boolean;
}):ChatToolMountPlan
