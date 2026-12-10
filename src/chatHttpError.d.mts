export declare function upstreamHint(detail: unknown, secrets?: readonly string[]): string
export declare function httpProblem(status: number | string, detail?: unknown): {status:number; kind:'quota'|'rate-limit'|'http'; action:string}
export declare function friendlyHttpError(status: number | string, detail?: unknown, options?: {label?:string;includeHint?:boolean}): string
export declare function upstreamErrorBody(status: number | string, detail?: unknown, options?: {label?:string;secrets?:readonly string[]}): {error:string;httpStatus:number;httpReason:string;upstreamHint:string}
export declare function routeInfoFromError(status: number | string, detail?: unknown, options?: {includeHint?:boolean}): string
export declare function readHttpErrorDetail(response: Response): Promise<string>
