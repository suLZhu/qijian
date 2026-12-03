import { channelById } from './subscriptionChannels.mjs'
import { buildSubscriptionModels, mergeAvailableModels, normalizeModelIds } from './subscriptionModels.mjs'

// Newly added accounts never share a vendor slot/token with another account.
// Previously saved vendor and key IDs remain stable for legacy bindings.
export function accountVendorId(account) {
  return 'sub-' + account.channelId + '-' + account.id
}

export function subscriptionToken(account, vendors) {
  const vendor = vendors.find(v => v.id === account.vendorId)
  return vendor?.keys.find(k => k.id === account.vendorKeyId)?.value || account.apiKey || ''
}

export function reconcileAccountCatalog(account, fetched, initial = false) {
  const confirmed = normalizeModelIds(fetched)
  const old = normalizeModelIds(account.availableModels)
  const picked = normalizeModelIds(account.pickedModels)
  const availableModels = confirmed.length
    ? normalizeModelIds([...confirmed, ...picked, ...normalizeModelIds(account.manualModels)])
    : normalizeModelIds([...old, ...picked, ...(old.length ? [] : mergeAvailableModels([], account.channelId))])
  // Sync never changes deliberate selections, including an explicitly empty list.
  const pickedModels = initial && !old.length && !picked.length ? [] : picked
  return {
    availableModels, pickedModels, modelCount: pickedModels.length,
    modelSource: confirmed.length ? 'account' : account.modelSource || (availableModels.length ? 'candidate' : ''),
  }
}

export function applyAccountCatalog(vendors, account, token = undefined) {
  const vendorIndex = vendors.findIndex(v => v.id === account.vendorId)
  const previous = vendors[vendorIndex]
  const channel = channelById(account.channelId)
  if (!previous && !token) return vendors
  const base = previous || {
    id: account.vendorId, name: (channel?.short || account.channelId) + ' · ' + (account.identity || account.label),
    endpoint: account.endpoint || channel?.endpoint || '', builtin: false, enabled: true, keys: [], models: [],
  }
  const keys = token === undefined ? base.keys : [
    ...base.keys.filter(k => k.id !== account.vendorKeyId),
    ...(token ? [{ id: account.vendorKeyId, value: token, role: 'primary', label: account.identity || account.label }] : []),
  ]
  const models = buildSubscriptionModels(base.models, account.availableModels, account.pickedModels)
  const next = {
    ...base, keys, models, subscription: true, subscriptionChannel: account.channelId,
    subscriptionAccountId: account.accountId || '',
  }
  return previous ? vendors.map((vendor, index) => index === vendorIndex ? next : vendor) : [...vendors, next]
}

export function removeAccountCatalog(vendors, account, remaining) {
  const sibling = remaining.find(a => a.vendorId === account.vendorId && a.vendorKeyId && a.vendorKeyId !== account.vendorKeyId)
  return vendors.flatMap(v => {
    if (v.id !== account.vendorId) return [v]
    // Unlink the exact key only. Preserve any separately configured API keys/models.
    const keys = v.keys.filter(k => k.id !== account.vendorKeyId)
    const models = sibling
      ? buildSubscriptionModels(v.models, sibling.availableModels, sibling.pickedModels)
      : v.models.filter(m => m.source !== 'subscription')
    if (!v.builtin && !keys.length && !models.length && v.id === accountVendorId(account)) return []
    return [{ ...v, keys, models, subscription: !!sibling,
      subscriptionChannel: sibling?.channelId || '', subscriptionAccountId: sibling?.accountId || '' }]
  })
}

export const PENDING_SUBSCRIPTION_DEVICE_KEY = 'ai-home.subscription.devicePending'
export function readPendingSubscriptionDevice(storage = globalThis.localStorage) {
  try {
    const row = JSON.parse(storage.getItem(PENDING_SUBSCRIPTION_DEVICE_KEY) || 'null')
    if (!row || typeof row.code !== 'string' || !row.code || typeof row.userCode !== 'string' ||
      !row.userCode || !Number.isFinite(row.expiresAt) || row.expiresAt <= Date.now() ||
      !Number.isFinite(row.interval) || row.interval < 2000 || row.interval > 60000) return null
    const url = new URL(row.url)
    if (url.protocol !== 'https:' || url.username || url.password || (url.port && url.port !== '443') ||
      !['x.ai', 'grok.com'].some(host => url.hostname === host || url.hostname.endsWith('.' + host))) return null
    return { ...row, url: url.href }
  } catch { return null }
}
