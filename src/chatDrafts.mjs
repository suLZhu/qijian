// Chat drafts live outside React state on purpose: typing must not
// re-render the whole app (message list, sidebar, top bar). The composer
// subscribes to exactly its own (assistant, conversation) scope via
// useSyncExternalStore; everyone else reads/writes imperatively at event
// time. Persistence is unchanged: the same localStorage key, written on
// every change, empty strings kept after a send clears the draft.

export const CHAT_DRAFTS_KEY = 'ai-home.chatDrafts'

function readDrafts(storage) {
  try {
    const raw = storage?.getItem(CHAT_DRAFTS_KEY)
    const parsed = raw ? JSON.parse(raw) : {}
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {}
    return Object.fromEntries(Object.entries(parsed).filter(([, value]) => typeof value === 'string'))
  } catch {
    return {}
  }
}

export function createChatDraftStore(storage) {
  let drafts = readDrafts(storage)
  const listeners = new Map()
  const persist = () => {
    try { storage?.setItem(CHAT_DRAFTS_KEY, JSON.stringify(drafts)) } catch { /* quota: draft stays in memory */ }
  }
  const notify = key => {
    for (const listener of [...(listeners.get(key) || [])]) listener()
  }
  const get = key => drafts[key] || ''
  const set = (key, value) => {
    const next = typeof value === 'function' ? value(get(key)) : value
    const text = typeof next === 'string' ? next : ''
    if (get(key) === text && key in drafts) return text
    drafts = { ...drafts, [key]: text }
    persist()
    notify(key)
    return text
  }
  return {
    get,
    set,
    // Clear only if nobody typed something new in the meantime
    // (retry-draft cleanup after a resend).
    setIf(key, expected, value) {
      if (get(key) !== expected) return false
      set(key, value)
      return true
    },
    subscribe(key, listener) {
      let setForKey = listeners.get(key)
      if (!setForKey) { setForKey = new Set(); listeners.set(key, setForKey) }
      setForKey.add(listener)
      return () => {
        setForKey.delete(listener)
        if (!setForKey.size) listeners.delete(key)
      }
    },
    snapshot: () => ({ ...drafts }),
  }
}

let defaultStore = null
function store() {
  if (!defaultStore) {
    let storage = null
    try { storage = typeof localStorage !== 'undefined' ? localStorage : null } catch { storage = null }
    defaultStore = createChatDraftStore(storage)
  }
  return defaultStore
}

export function getChatDraft(key) { return store().get(key) }
export function setChatDraft(key, value) { return store().set(key, value) }
export function setChatDraftIf(key, expected, value) { return store().setIf(key, expected, value) }
export function subscribeChatDraft(key, listener) { return store().subscribe(key, listener) }
