export declare function projectTraceResult(raw:unknown):Record<string,unknown>|null
export declare function summarizeTraceResult(raw:unknown,toolName?:string):string
export declare function traceDetailText(call:{arguments?:unknown;resultSummary?:unknown;errorMessage?:string;status:string}):string
export declare function toolTraceTitle(call:{toolName:string;displayName:string;serverName:string}):string
