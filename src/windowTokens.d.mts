export declare const WINDOW_TOKEN_THRESHOLD_KEY:string
export declare const WINDOW_TOKEN_DISMISSED_KEY:string
export declare const WINDOW_TOKEN_THRESHOLDS:number[]
export declare const DEFAULT_WINDOW_TOKEN_THRESHOLD:number
export declare const WINDOW_TOKEN_REMIND_STEP:number
export declare function estimateWindowTokens(messages:readonly unknown[]|undefined|null):number
export declare function formatWindowTokens(value:number):string
export declare function normalizeWindowTokenThreshold(value:unknown):number
export declare function readWindowTokenThreshold(storage:Pick<Storage,'getItem'>|undefined|null):number
export declare function windowTokenState(tokens:number,threshold:number,dismissedAt?:number):{tokens:number;threshold:number;ratio:number;over:boolean;remind:boolean}
