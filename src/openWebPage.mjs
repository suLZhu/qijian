// 统一的「栖间内打开链接」入口：聊天里的链接、工具返回的链接、工作流里
// 的论坛入口都走这里，不跳外部浏览器。
// 顺序：原生 WebViewActivity（地址栏 / 前进后退 / 刷新 / 双指缩放 / 登录态
// cookie 保留）→ App 内 iframe 浏览器（无原生桥时）→ 外部浏览器兜底。
import { openNativeWebView } from './nativeSystem.mjs'

export const OPEN_WEB_PAGE_EVENT = 'qijian:open-web-page'

export function isOpenableWebUrl(value) {
  try {
    const url = new URL(String(value || '').trim())
    return url.protocol === 'http:' || url.protocol === 'https:'
  } catch { return false }
}

// 返回实际走的通道：'native' | 'inapp' | 'external' | ''（打不开）。
export function openInAppBrowser(url, title = '') {
  const target = String(url || '').trim()
  if (!isOpenableWebUrl(target)) return ''
  if (openNativeWebView(target, String(title || ''))) return 'native'
  if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function') {
    const handled = window.dispatchEvent(new CustomEvent(OPEN_WEB_PAGE_EVENT, {
      detail: { url: target, title: String(title || '') },
      cancelable: true,
    }))
    // App 监听器 preventDefault 表示已接管（弹出 iframe 浏览器）。
    if (!handled) return 'inapp'
  }
  try {
    if (typeof window !== 'undefined' && window.open(target, '_blank', 'noopener,noreferrer')) return 'external'
  } catch { /* 打不开就如实返回空 */ }
  return ''
}
