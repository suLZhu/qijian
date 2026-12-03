export declare const IMAGE_RATIOS: readonly ['', '1:1', '3:4', '4:3', '16:9', '9:16']
export declare const IMAGE_QUALITIES: readonly ['', 'standard', 'high']
export declare function imageOutputOptions(model: string, ratio?: string, quality?: string): {size?:string;quality?:string}
export declare function codexImageOutputOptions(input: {size?:unknown;quality?:unknown}): {size?:string;quality?:string}|null
