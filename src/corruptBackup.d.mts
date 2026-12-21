export declare function corruptBackupKey(key: string): string
export declare function preserveCorruptRaw(storage: Storage | null | undefined, key: string, raw: unknown): string
export declare function parseStoredJson(raw: string | null | undefined, validate?: (value: unknown) => boolean): { status: 'empty' | 'ok' | 'corrupt'; value: unknown }
