export function assistantStateIds(assistants: Array<string | {id:string}> | null | undefined, ...sources: unknown[]): string[]
export function assistantStateMap<T>(assistants: Array<string | {id:string}> | null | undefined, source: unknown, fallback: () => T, valid?: (value: any) => boolean): Record<string,T>
