export const BUILTIN_GAME_TOOL_NAMES:string[]
export function builtinGameToolSchemas():Array<{type:'function';function:{name:string;description:string;parameters:Record<string,unknown>}}>
export function runBuiltinGameTool(name:string,args:Record<string,unknown>,context:{target:string;assistants:{id:string}[];storage?:Storage;now?:number;scene?:'private'|'group'}):Record<string,unknown>
