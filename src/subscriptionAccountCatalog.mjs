import { channelById, SUBSCRIPTION_CHANNELS } from './subscriptionChannels.mjs'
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

const identityKey = value => String(value || '').trim().toLowerCase()

// Auth attempts are idempotent. A new Grok login may reuse one exact known identity,
// but never guesses that an unnamed legacy record belongs to the browser login.
export function matchGrokLogin(subscriptions, identity, attempt) {
  const rows = subscriptions.filter(a => a.channelId === 'grok' && !a.mergedInto)
  const key = identityKey(identity)
  const compatible = a => !key || !a.identity || identityKey(a.identity) === key
  const replay = attempt && rows.find(a => a.lastAuthAttempt === attempt && compatible(a))
  if (replay) return replay
  const matches = key ? rows.filter(a => identityKey(a.identity) === key) : []
  return matches.length === 1 ? matches[0] : undefined
}

export function grokMergeSource(subscriptions, owner) {
  const rows = subscriptions.filter(a => a.channelId === 'grok' && !a.mergedInto)
  if (rows.length !== 2 || !owner.identity || !owner.loggedIn || !owner.vendorKeyId || !rows.includes(owner)) return
  const other = rows.find(a => a.id !== owner.id)
  if (!other || owner.vendorId === other.vendorId ||
      (other.identity && identityKey(other.identity) !== identityKey(owner.identity)) ||
      (other.username && identityKey(other.username) !== identityKey(owner.identity)) ||
      (other.accountId && owner.accountId && other.accountId !== owner.accountId)) return
  if (subscriptions.some(a => a.id !== owner.id && a.id !== other.id &&
      (a.vendorId === owner.vendorId || a.vendorId === other.vendorId))) return
  return other
}

// Keep the old vendor and key IDs for chats and routes already bound there. Its
// models stay on that vendor rather than appearing twice in the chat picker.
export function applyMergedAccountCatalog(vendors, subscriptions, account, token) {
  if (account.channelId !== 'grok' || account.mergedInto) return applyAccountCatalog(vendors, account, token)
  const aliases = subscriptions.filter(a => a.channelId === 'grok' && a.mergedInto === account.id && a.vendorKeyId)
  const aliasModels = new Set(aliases.flatMap(a => a.pickedModels))
  const previousLocal = new Set(vendors.find(v => v.id === account.vendorId)?.models.filter(m => m.selected).map(m => m.id) || [])
  const local = {...account,pickedModels:account.pickedModels.filter(id => !aliasModels.has(id) || previousLocal.has(id))}
  let next = applyAccountCatalog(vendors, local, token)
  for (const alias of aliases) {
    next = applyAccountCatalog(next, {...alias,accountId:account.accountId,
      availableModels:normalizeModelIds([...alias.pickedModels,...alias.availableModels]),
      pickedModels:alias.pickedModels.filter(id => account.pickedModels.includes(id))}, token)
  }
  return next
}

export function mergeGrokAccounts(vendors, subscriptions, ownerId, sourceId) {
  const owner = subscriptions.find(a => a.id === ownerId)
  if (!owner) return
  const source = grokMergeSource(subscriptions, owner)
  if (!source || source.id !== sourceId) return
  const token = subscriptionToken(owner, vendors)
  if (!token) return
  const pickedModels = normalizeModelIds([...source.pickedModels,...owner.pickedModels])
  const next = {...owner,pickedModels,modelCount:pickedModels.length,
    availableModels:normalizeModelIds([...pickedModels,...owner.availableModels,...source.pickedModels]),
    manualModels:normalizeModelIds([...(owner.manualModels || []),...(source.manualModels || [])])}
  const alias = {...source,mergedInto:owner.id,loggedIn:true,accountId:owner.accountId,
    apiKey:'',password:'',refreshToken:'',tokenExpiresAt:'',lastAuthAttempt:''}
  const rows = subscriptions.map(a => a.id === owner.id ? next : a.id === source.id ? alias : a)
  return {subscriptions:rows,vendors:applyMergedAccountCatalog(vendors, rows, next, token)}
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

// 35：旧版订阅槽位（如 Grok 的 sub-xai）可能没带 subscription 标记，
// 或账号移除/合并时标记被清掉，于是同一订阅在供应商列表里又冒出一行
// 「Grok / xAI 启用」。启动归一：订阅仍在时，把其槽位供应商标记回订阅
// （只改标记，Key/模型/勾选原样保留），列表只剩订阅行。普通供应商
// id 不以 sub- 开头，不受影响；GPT 复用的 openai 内置行也不动。
export function reconcileSubscriptionVendors(vendors, subscriptions) {
  const rows = (subscriptions || []).filter(a => a && !a.mergedInto)
  if (!rows.length) return vendors
  const legacyByChannel = new Map(SUBSCRIPTION_CHANNELS.map(c => [c.vendorId, c.id]))
  let changed = false
  const next = vendors.map(vendor => {
    if (!vendor || vendor.subscription || vendor.subscriptionChannel || vendor.subscriptionAccountId) return vendor
    if (!String(vendor.id || '').startsWith('sub-')) return vendor
    const owner = rows.find(a => a.vendorId === vendor.id)
      || rows.find(a => legacyByChannel.get(vendor.id) === a.channelId)
    if (!owner) return vendor
    changed = true
    return { ...vendor, subscription: true, subscriptionChannel: owner.channelId,
      subscriptionAccountId: owner.accountId || '' }
  })
  return changed ? next : vendors
}
