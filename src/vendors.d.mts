import type { ModelSpec } from './modelSpecs.d.mts'
import type { BalanceConfig } from './relayMonitor.mjs'

export type VendorKey = { id: string; label: string; value: string; role: 'primary' | 'backup' }
export type VendorModel = { id: string; name: string; selected: boolean; source?: string; hidden?: boolean; pausedSelection?: boolean }
export type VendorUsage = 'function' | 'chat'
export type Vendor = {
  id: string
  name: string
  endpoint: string
  apiPath?: string
  modelsPath?: string
  builtin: boolean
  enabled?: boolean
  usage?: VendorUsage
  hidden?: boolean
  group?: string
  avatar?: string
  providerType?: 'openai' | 'google' | 'claude' | 'antigravity'
  apiProtocol?: 'openai' | 'responses' | 'anthropic' | 'gemini'
  responseApi?: boolean
  promptCacheKey?: boolean
  subscription?: boolean
  subscriptionChannel?: string
  subscriptionAccountId?: string
  keys: VendorKey[]
  models: VendorModel[]
  modelOverrides?: Record<string, ModelSpec>
  balance?: BalanceConfig
}

export type VendorKeyOption = VendorKey & { vendorId: string; vendorName: string }

export declare function keyRoleLabel(role: string): string
export declare function orderedKeys(keys: unknown): VendorKey[]

export declare const BUILTIN_VENDORS: { id: string; name: string; endpoint: string; models: string[] }[]
export declare function providerProtocolOf(vendor: Partial<Vendor> | null | undefined): string
export declare const DEFAULT_API_PATH: string
export declare const ANTIGRAVITY_GATEWAY_NAME: string
export declare const ANTIGRAVITY_GATEWAY_URL_HINT: string
export declare function normalizeAntigravityBaseUrl(raw:unknown):string
export declare function normalizeAntigravityToken(raw:unknown):string
export declare function normalizeApiPath(raw?: string): string
export declare function chatRequestUrl(vendor: Partial<Vendor> | null | undefined): string
export declare function modelListUrl(vendor: Partial<Vendor> | null | undefined): string
export declare function vendorAllowsChat(vendor: Partial<Vendor> | null | undefined): boolean
export declare function normalizeVendors(raw: unknown): Vendor[]
export declare function vendorModelProfileId(vendorId: string, modelId: string): string
export declare function syncVendorProfiles(vendors: unknown, profiles: unknown): {
  id: string; name: string; endpoint: string; model: string
  vendor: string; vendorId: string
  inputPrice: string; outputPrice: string; cachedInputPrice: string; usdToCny: string
}[]
export declare function allVendorKeys(vendors: unknown): VendorKeyOption[]
export declare function resolveKeyCandidates(vendors: unknown, keyId: string, fallbackKey?: string, vendorId?: string): string[]
export declare function isRetryableKeyStatus(status: number): boolean
export declare function readKeyCandidates(body: unknown): string[]
export declare function vendorAllowsFunction(vendor: Partial<Vendor> | null | undefined): boolean
export declare function vendorModelUsable(vendor: Partial<Vendor> | null | undefined, modelId: string): boolean
export declare function chatModelBlockReason(vendor: Vendor | null | undefined, modelId: string): string
export declare function reconcileVendorProfiles<T extends {id:string;model?:string;vendorId?:string}>(vendors: Vendor[], profiles: T[]): T[]
export declare const KEY_ORDER_NOTE: string
export declare function validateVendorDraft(input?: {name?:string;endpoint?:string;key?:string;vendors?:Vendor[];excludeId?:string}): {errors:string[];warnings:string[];name:string;endpoint:string}

export declare function resolveChatAccess(vendors: Vendor[], subscriptions: import('./subscriptionChannels.mjs').SubscriptionAccount[], vendorId: string, keyId: string, fallbackKey: string): { apiKeys: string[]; protocol: string; accountId: string; error?: string }
