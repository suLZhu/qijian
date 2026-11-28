// 所有图标使用同一份主题状态，切换和恢复默认时同步通知渲染器。
let icons = Object.freeze({})
const listeners = new Set()
export function getThemeIcons() { return icons }
export function subscribeThemeIcons(listener) { listeners.add(listener); return () => listeners.delete(listener) }
export function setThemeIcons(next) {
  icons = Object.freeze({ ...(next || {}) })
  for (const listener of listeners) listener()
}
