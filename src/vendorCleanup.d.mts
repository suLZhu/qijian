import type { RouteState } from './routeState.d.mts'

export type LocalModelReferences = {
  speech: {label:string;person?:string;config:Record<string,unknown>}[]
  image: {label:string;person?:string;config:Record<string,unknown>}[]
  hearing: Record<string,Record<string,unknown>>
  auxSlots: Record<string,{vendorId:string;model:string}>
}
export type VendorReferenceInput = {
  vendor?: {id:string;keys?:{id:string}[]}
  assistants?: {id:string;name:string}[]
  bindings?: Record<string,{modelProfileId?:string;keyId?:string}>
  profiles?: {id:string;vendorId?:string;model?:string}[]
  defaultModelId?: string
  aggregates?: {id:string;name:string;nodes:{vendorId:string;models?:Record<string,string>}[]}[]
  routes?: RouteState['routes']
  local?: LocalModelReferences
}
export declare function readLocalModelReferences(storage: Storage, assistantIds?: string[]): LocalModelReferences
export declare function vendorReferenceList(input: VendorReferenceInput, mode?: 'delete'|'function'): string[]
export declare function modelReferenceList(input: VendorReferenceInput, vendorId: string, modelId: string): string[]
export declare function pruneVendorFromAggregates(routeState: RouteState, vendorId: string, keyIds?: string[], vendor?: {id:string;endpoint?:string;keys?:{id:string;value?:string}[]} | null): {state: RouteState; affected: string[]; removedGroups: string[]; removedRoutes: string[]}
export declare function clearVendorLocalReferences(storage: Storage, vendorId: string, assistantIds?: string[], removedAggregateIds?: string[]): string[]
