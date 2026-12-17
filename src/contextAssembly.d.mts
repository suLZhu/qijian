export function assembleRequestMessages(input:{system?:string;summary?:string;history?:any[];dynamicTail?:string[];user?:any}):any[]
export function sortToolsStable<T>(tools?:T[]):T[]
export function summarizeToolResult(text:any,limit?:number):string
export function commonPrefixRatio(a:any,b:any):{common:number;total:number;ratio:number}
export function partitionWorldEntries(matched?:any[]):{stable:any[];triggered:any[]}
export function estimateTokens(text:any):number
export function measureCacheRounds(rounds:any[],prices?:{input?:number;cached?:number}):{round:number;inputTokens:number;cachedTokens:number;hitRate:number;cost:number}[]
