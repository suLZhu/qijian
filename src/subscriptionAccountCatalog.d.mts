import type { SubscriptionAccount } from './subscriptionChannels.mjs'
import type { Vendor } from './vendors.mjs'
export function accountVendorId(account: SubscriptionAccount): string
export function subscriptionToken(account: SubscriptionAccount, vendors: Vendor[]): string
export function reconcileAccountCatalog(account: SubscriptionAccount, fetched: unknown, initial?: boolean): Pick<SubscriptionAccount, 'availableModels'|'pickedModels'|'modelCount'|'modelSource'>
export function applyAccountCatalog(vendors: Vendor[], account: SubscriptionAccount, token?: string): Vendor[]
export function removeAccountCatalog(vendors: Vendor[], account: SubscriptionAccount, remaining: SubscriptionAccount[]): Vendor[]

export type SubscriptionDevice = {code:string;userCode:string;url:string;expiresAt:number;interval:number;target:string;attempt:string}
export const PENDING_SUBSCRIPTION_DEVICE_KEY: string
export function readPendingSubscriptionDevice(storage?: Storage): SubscriptionDevice | null
