export type LedgerPrice = {
  mode: 'perToken' | 'perCall'; price: string
  inputPrice?: string; outputPrice?: string; cachePrice?: string
  amount?: string; currency: string
}
export type LedgerPricing = Record<string, Record<string, LedgerPrice>>
export declare const PRICING_KEY: string
export declare const LEGACY_MODEL_PRICING_KEY: string
export declare const PRICING_GLOBAL_PERSON: string
export declare function priceKeyOf(channelKey: string, model: string, subscription?: boolean): string
export declare function normalizePrice(raw: unknown): LedgerPrice | undefined
export declare function isPriced(price: LedgerPrice | undefined): boolean
export declare function loadLedgerPricing(storage: Storage): { pricing: LedgerPricing; corrupt: boolean }
export declare function lookupLedgerPrice(pricing: LedgerPricing, person: string, channelKey: string, model: string, subscription?: boolean): LedgerPrice | undefined
export declare function saveLedgerPrice(storage: Storage, pricing: LedgerPricing, person: string, channelKey: string, model: string, subscription: boolean, price: LedgerPrice): LedgerPricing
export declare function priceCost(price: LedgerPrice | undefined, row: { calls?: number; promptTokens?: number | null; completionTokens?: number | null; cachedTokens?: number | null; cacheUnknownCalls?: number }): { kind: 'actual' | 'estimate'; cost: number; currency: string } | null
