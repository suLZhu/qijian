type Tool = {type:'function';function:{name:string;description:string;parameters:Record<string,unknown>}}
export const phoneFileTools: Tool[]
export function isPhoneFileTool(name:string):boolean
export function phoneFilesAvailable():boolean
export function readPhoneFilesEnabled(storage?:Pick<Storage,'getItem'>):boolean
export function setPhoneFilesEnabled(enabled:boolean, storage?:Pick<Storage,'getItem'|'setItem'>):boolean
export function runPhoneFileTool(name:string,person:string,args:Record<string,unknown>,options:{
  signal?:AbortSignal; confirm:(options:{title:string;message:string;confirmLabel:string})=>Promise<boolean>;
}):Promise<unknown>
