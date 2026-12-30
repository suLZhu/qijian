import {centralSet} from './centralWriteGate.mjs'
export const NOTIFICATION_PREFS_KEY = 'qijian.notification.preferences.v1'
export const DEFAULT_NOTIFICATION_PREFS = Object.freeze({
  enabled: true, sound: true, vibration: true, proactive: true, autoClear: true,
})
export function readNotificationPrefs(storage = globalThis.localStorage) {
  try {
    const raw = JSON.parse(storage?.getItem(NOTIFICATION_PREFS_KEY) || '{}')
    return { ...DEFAULT_NOTIFICATION_PREFS, ...Object.fromEntries(
      Object.keys(DEFAULT_NOTIFICATION_PREFS).map(key => [key, typeof raw?.[key] === 'boolean' ? raw[key] : DEFAULT_NOTIFICATION_PREFS[key]])
    ) }
  } catch { return { ...DEFAULT_NOTIFICATION_PREFS } }
}
export function saveNotificationPrefs(next, storage = globalThis.localStorage) {
  const prefs = { ...readNotificationPrefs(storage), ...next }
  // 显式标记（设置小件进瘦包合并恢复用）：他亲手改过的字段记下来，
  // 合并恢复时本机显式值优先，旧包冲不回；存量无标记按默认值推断。
  let explicit = {}
  try {
    const raw = JSON.parse(storage?.getItem(NOTIFICATION_PREFS_KEY) || '{}')
    if (raw?._explicit && typeof raw._explicit === 'object') explicit = { ...raw._explicit }
  } catch { /* 原文损坏时 centralSet 守卫会拦落盘 */ }
  for (const key of Object.keys(DEFAULT_NOTIFICATION_PREFS))
    if (typeof next?.[key] === 'boolean') explicit[key] = Date.now()
  if (Object.keys(explicit).length) prefs._explicit = explicit
  // journal 禁写 + 损坏守卫（rescan 82c0 P1-2）：恢复未完成不
  // 落盘拼代，只返回会话内生效值；原文无法保留时不覆盖。
  try { centralSet(storage,NOTIFICATION_PREFS_KEY, JSON.stringify(prefs),
    {validate:v => !!v && typeof v === 'object' && !Array.isArray(v)}) } catch { /* 闸拒/损坏拦/private mode：会话内生效 */ }
  return prefs
}
