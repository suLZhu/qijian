import type { SubscriptionAccount } from './subscriptionChannels.mjs'
import type { Vendor } from './vendors.mjs'
export function accountVendorId(account: SubscriptionAccount): string
export function subscriptionToken(account: SubscriptionAccount, vendors: Vendor[]): string
export function reconcileAccountCatalog(account: SubscriptionAccount, fetched: unknown, initial?: boolean): Pick<SubscriptionAccount, 'availableModels'|'pickedModels'|'modelCount'|'modelSource'>
export function applyAccountCatalog(vendors: Vendor[], account: SubscriptionAccount, token?: string): Vendor[]
export function removeAccountCatalog(vendors: Vendor[], account: SubscriptionAccount, remaining: SubscriptionAccount[]): Vendor[]

export function matchGrokLogin(subscriptions: SubscriptionAccount[], identity: string, attempt: string): SubscriptionAccount | undefined
export function grokMergeSource(subscriptions: SubscriptionAccount[], owner: SubscriptionAccount): SubscriptionAccount | undefined
export function applyMergedAccountCatalog(vendors: Vendor[], subscriptions: SubscriptionAccount[], account: SubscriptionAccount, token?: string): Vendor[]
export function mergeGrokAccounts(vendors: Vendor[], subscriptions: SubscriptionAccount[], ownerId: string, sourceId: string): {vendors: Vendor[];subscriptions: SubscriptionAccount[]} | undefined

export type SubscriptionDevice = {code:string;userCode:string;url:string;expiresAt:number;interval:number;target:string;attempt:string}
export const PENDING_SUBSCRIPTION_DEVICE_KEY: string
export function readPendingSubscriptionDevice(storage?: Storage): SubscriptionDevice | null
export function reconcileSubscriptionVendors(vendors: Vendor[], subscriptions: SubscriptionAccount[]): Vendor[]
