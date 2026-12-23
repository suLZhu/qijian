export declare function corruptBackupKey(key: string): string
export declare function preserveCorruptRaw(storage: Storage | null | undefined, key: string, raw: unknown): string
export declare function parseStoredJson(raw: string | null | undefined, validate?: (value: unknown) => boolean): { status: 'empty' | 'ok' | 'corrupt'; value: unknown }
export declare function preserveCorruptRawOk(storage: Storage | null | undefined, key: string, raw: unknown): boolean
export declare function emptyishValue(value: unknown): boolean
export declare function defaultShellValue(key: string, value: unknown): boolean
export declare function knownStoredShapeOk(key: string, value: unknown): boolean | undefined
export declare function inferShapeValidator(sample: unknown): ((value: unknown) => boolean) | undefined
export declare function storedShapeValidator(key: string, sample: unknown): ((value: unknown) => boolean) | undefined
export declare function guardCorruptOverwrite(storage: Storage | null | undefined, key: string, incomingValue: unknown, validate?: (value: unknown) => boolean): { blocked: boolean; corrupt: boolean; preserved?: boolean; prevPreserved?: boolean; unpreservedOverwrite?: boolean; diagnostic?: string; diagnosticWritten?: boolean }
export declare function readStoredJsonGuarded(storage: Storage | null | undefined, key: string, fallback: unknown, validate?: (value: unknown) => boolean): { value: unknown; corrupt: boolean; preserved: boolean }
export declare const isCorruptBackupKey: (key: unknown) => boolean
export declare function preserveCorruptRawDetailed(storage: Storage | null | undefined, key: string, raw: unknown): { backupKey: string; preserved: boolean; prevPreserved: boolean }
