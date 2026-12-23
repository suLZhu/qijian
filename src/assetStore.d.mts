export declare function loadCustomAssets<T extends object>(fallback: T): Promise<T>
export declare function saveCustomAssets(assets: object): Promise<string>
export declare function __resetAssetStoreForTests(): void

export function readStoredCustomAssets(): Promise<Record<string, unknown> | null>
export function writeStoredCustomAssets(value: Record<string, unknown> | null): Promise<void>
