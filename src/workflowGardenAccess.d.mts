export const isGardenConnection:(name:unknown)=>boolean
export const gardenToolName:(name:unknown)=>string
export const GARDEN_WRITE_RULE:string
export function canMountGardenDeletion(name:string,connection:unknown,prompt:string):boolean
export function gardenWorkflowGuard(prompt:string):(route:{name:string;connectionName:string},args:Record<string,unknown>)=>void
