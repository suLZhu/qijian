export type SandboxConfig={html:string;css:string;js:string;realtime?:true}
export const sampleWidget:SandboxConfig
export function normalizeSandboxConfig(input:unknown):SandboxConfig
export function sandboxDocument(input:SandboxConfig&{token:string;theme:Record<string,string>}):string
