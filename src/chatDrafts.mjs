// Chat drafts live outside React state on purpose: typing must not
// re-render the whole app (message list, sidebar, top bar). The composer
// subscribes to exactly its own (assistant, conversation) scope via
// useSyncExternalStore; everyone else reads/writes imperatively at event
// time. Persistence is unchanged: the same localStorage key, written on
// every change, empty strings kept after a send clears the draft.

import { readStoredJsonGuarded } from './corruptBackup.mjs'
import {centralSet} from './centralWriteGate.mjs'

export const CHAT_DRAFTS_KEY = 'ai-home.chatDrafts'
// 形状校验（rescan P1-1/2）：存成数组/标量/值非字符串算损坏，
// 原文保留到 .corrupt-backup，首个击键不再整包抹掉全部草稿。
export const validChatDraftsShape = value =>
  !!value && typeof value === 'object' && !Array.isArray(value) &&
  // 非字符串条目算形状损坏（P2）：此前读侧滤掉后首写整包覆盖，
  // 原文无保留地丢；现在整包按损坏保留原文再回退。
  Object.values(value).every(v => typeof v === 'string')
function readDrafts(storage) {
  const parsed = readStoredJsonGuarded(storage, CHAT_DRAFTS_KEY, {}, validChatDraftsShape).value
  return Object.fromEntries(Object.entries(parsed).filter(([, value]) => typeof value === 'string'))
}

export function createChatDraftStore(storage) {
  let drafts = readDrafts(storage)
  const listeners = new Map()
  let persistError = ''
  const persist = () => {
    // journal 禁写（rescan P1-4）+ 损坏守卫：打字不抛错打断输入，
    // 草稿留内存，persistError 明示未落盘（界面/诊断可读）。
    try {
      let notice = ''
      centralSet(storage,CHAT_DRAFTS_KEY, JSON.stringify(drafts),
        {validate:validChatDraftsShape, onNotice:message=>{notice=message}})
      persistError = notice
      return true
    } catch (error) { /* 闸拒/损坏拦/配额：草稿留内存，明示未落盘 */
      persistError = (error?.code === 'CORRUPT_OVERWRITE_BLOCKED'
        ? '已存草稿损坏且原文无法保留，本次草稿暂未落盘以免抹掉原文'
        : '草稿未落盘（' + String(error?.message || error) + '），仍保留在本页内存')
      return false
    }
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
    // 删窗清孤儿：真删键，不留空串占位累积。
    remove(key) {
      if (!(key in drafts)) return false
      const next = { ...drafts }
      delete next[key]
      drafts = next
      persist()
      notify(key)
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
    persistError: () => persistError,
    // journal 解禁/空间释放后重试落盘。
    flush: () => persist(),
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
export function removeChatDraft(key) { return store().remove(key) }
export function subscribeChatDraft(key, listener) { return store().subscribe(key, listener) }
