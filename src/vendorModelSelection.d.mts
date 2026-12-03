import type { VendorModel } from './vendors.mjs'
export declare function visibleVendorModelIds(remoteIds: readonly string[], models: readonly VendorModel[], query: string): string[]
export declare function summarizeModelSelection(ids: readonly string[], isSelected: (id: string) => boolean): { selected: number; total: number; all: boolean }
export declare function changeModelSelection(edits: ReadonlyMap<string, boolean>, saved: ReadonlySet<string>, ids: readonly string[], checked?: boolean): ReadonlyMap<string, boolean>
export declare function applyVendorModelSelection(models: readonly VendorModel[], edits: ReadonlyMap<string, boolean>): VendorModel[]
