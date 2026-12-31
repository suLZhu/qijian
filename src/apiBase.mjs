// 统一 API Base URL 机制（Android APP 化）。
// 原则：
// - Web 端默认 ''（同源相对路径），行为与历史版本完全一致；
// - Android WebView 加载的是包内本地资源（https://localhost），相对路径打不到业务服务器，
//   必须补一个 base；优先级：运行时覆盖（本机开发者填的） > 构建时 VITE_API_BASE_URL > ''；
// - 只做「地址前缀」拼接，绝不改变任何 /api/* 的路径、参数与业务语义。

// 本地模式后端垫片：未配置服务器地址时，/api/* 全部由浏览器内 LocalBackend 应答。
// 只依赖 timeContext.mjs，不会与本模块形成循环引用。
import { localHandle, localAttachmentUrl } from './localBackend.mjs'
import { recordUserNotice } from './safeMode.mjs'
import {centralSet,centralRemove,centralWriteError} from './centralWriteGate.mjs'

export const API_BASE_STORAGE_KEY = 'ai-home.apiBaseOverride'
// 显式选择「本机模式」的哨兵值。构建期 VITE_API_BASE_URL 会注入默认服务器地址，
// 单纯清空 override 会被 buildBase 兜底回服务器——用户手动切回本机时改写这个哨兵，
// 让「显式本机」优先级高于 buildBase，且跨重启保留。取值必须是 URL 或这个哨兵。
export const LOCAL_CHOICE = 'local'
// 登录凭证（服务端 /api/login 返回的 token）。Web 同源主要靠 Cookie，
// Android 跨源（局域网 http 地址）收不到 Secure Cookie，改由本 token 承载会话：
// JSON 请求走 Authorization 头，图片/SSE 走 ?token= 查询参数（无法自定义请求头的通道）。
export const SESSION_TOKEN_STORAGE_KEY = 'ai-home.sessionToken'

export function getSessionToken() {
  try {
    return (typeof localStorage !== 'undefined' ? localStorage.getItem(SESSION_TOKEN_STORAGE_KEY) : '') || ''
  } catch { return '' }
}
export function setSessionToken(token) {
  // journal 禁写（rescan 82c0 P1-2 removeItem/凭证路）：恢复未
  // 完成期间会话 token 不落盘拼代，退回仅 Cookie 模式并明示。
  try {
    if (typeof localStorage !== 'undefined' && centralWriteError(localStorage)) {
      recordUserNotice('上次恢复未完成，登录凭证未保存（仅 Cookie 会话），请先完成恢复', '存储落盘')
      return false
    }
    if (token && typeof localStorage !== 'undefined') centralSet(localStorage,SESSION_TOKEN_STORAGE_KEY, String(token))
    return true
  } catch { return false /* 存储不可用则退回仅 Cookie 模式 */ }
}
export function clearSessionToken() {
  try {
    if (typeof localStorage !== 'undefined' && centralWriteError(localStorage)) {
      recordUserNotice('上次恢复未完成，登录凭证未清除，请先完成恢复后重新退出登录', '存储落盘')
      return false
    }
    if (typeof localStorage !== 'undefined') centralRemove(localStorage,SESSION_TOKEN_STORAGE_KEY)
    return true
  } catch { return false }
}

// 规范化：去空白、去尾部斜杠；必须 http(s):// 开头，否则视为未配置（回退同源）。
export function normalizeApiBase(raw) {
  const s = String(raw == null ? '' : raw).trim()
  if (!s) return ''
  if (!/^https?:\/\//i.test(s)) return ''
  return s.replace(/\/+$/, '')
}

// 解析最终生效的 base：显式本机 > 运行时覆盖(服务器地址) > 构建时注入 > 同源。
// override 为 LOCAL_CHOICE 哨兵时强制本机模式，忽略 buildBase——用户手动切回本机
// 后这个选择跨重启保留，不会被构建期默认服务器地址兜底回云端。
export function resolveApiBase(input) {
  const override = input && input.override
  if (override === LOCAL_CHOICE) return ''
  const normalizedOverride = normalizeApiBase(override)
  if (normalizedOverride) return normalizedOverride
  return normalizeApiBase(input && input.buildBase)
}

// 读取持久化的 override 原值（可能是 URL、LOCAL_CHOICE 哨兵或 null）。
// UI 展示服务器地址时用这个：哨兵值映射为空串，避免输入框出现 "local" 字样。
export function readApiBaseOverride(storage) {
  try {
    const v = storage && storage.getItem(API_BASE_STORAGE_KEY)
    return v === LOCAL_CHOICE ? '' : (v || '')
  } catch { return '' }
}

// URL 拼接：base 为空时原样返回 path（同源相对路径，保持旧行为）。
export function apiUrl(path, base) {
  const p = String(path == null ? '' : path)
  if (!base) return p
  return base + (p.startsWith('/') ? p : '/' + p)
}

// 附件/图片地址：只重写我们自己的相对 /api/ 路径；
// data:/blob:/http(s):// 绝对地址原样返回（不碰 base64 与外部 URL）。
// 跨源（有 base）时附带 ?token=：浏览器 <img> 不会自动带 Authorization 头，
// 也没有跨源 Cookie（SameSite），只能走查询参数；同源仍走 Cookie，不改历史行为。
export function assetUrl(preview, base) {
  const p = String(preview == null ? '' : preview)
  if (!p.startsWith('/api/')) return p
  // 未显式传 base 时回退到模块级当前 base：跨源（Android 服务器模式）下
  // <img> 也能拿到完整地址与 ?token=（历史上这里漏传 base，图片必失效）。
  const effectiveBase = base === undefined ? currentBase : base
  // 本地模式：附件字节在 IndexedDB，注册表里换成本会话有效的 objectURL。
  // 显式传了 base（测试/服务器语义）则不拦截，保持云端行为。
  if (base === undefined && !effectiveBase && isLocalMode() && p.startsWith('/api/attachments/')) return localAttachmentUrl(p)
  const resolved = apiUrl(p, effectiveBase)
  if (!effectiveBase) return resolved
  const token = getSessionToken()
  if (!token) return resolved
  return resolved + (resolved.includes('?') ? '&' : '?') + 'token=' + encodeURIComponent(token)
}

// 模块级当前 base（App 启动时 setApiBase 一次；开发者设置页修改后再 set 一次）。
let currentBase = ''
export function setApiBase(base) { currentBase = normalizeApiBase(base) }
export function getApiBase() { return currentBase }

// 数据模式：没有配置任何服务器地址 = 本地模式（开箱即用，数据存本机）；
// 配置了地址（设置页可选云同步 / 构建期 VITE_API_BASE_URL）= 云端代理模式。
// 两者切换只看当前 base，无需额外开关。
export function isLocalMode() { return !currentBase }

// 统一 fetch 包装：默认 credentials:'include'（跨源时 Cookie 必须显式 include；
// 同源请求下 'include' 与 'same-origin' 行为一致，故统一设置不改变既有语义）。
// init 透传，绝不改写 body/method —— 请求业务语义零变化。
// 本机存有登录 token 时附加 Authorization: Bearer（服务端三通道之一：Cookie/Bearer/查询参数），
// 覆盖 Android 跨源收不到 Cookie 的场景；无 token 时请求与历史版本逐字节一致。
export async function apiFetch(path, init, fetchImpl) {
  // 本地模式：/api/* 直接交给浏览器内 LocalBackend（不发网络请求）。
  // 测试传入 fetchImpl（桩）时保持旧行为，永远走桩，不受数据模式影响。
  if (!fetchImpl && isLocalMode() && String(path == null ? '' : path).startsWith('/api/')) {
    return localHandle(String(path), init || {})
  }
  const doFetch = fetchImpl || (typeof fetch === 'function' ? fetch : null)
  if (!doFetch) throw new Error('fetch 不可用')
  const opts = Object.assign({}, init || {})
  if (opts.credentials === undefined) opts.credentials = 'include'
  const token = getSessionToken()
  if (token && !hasAuthorization(opts.headers)) {
    const headers = new Headers(opts.headers || undefined)
    headers.set('Authorization', 'Bearer ' + token)
    opts.headers = headers
  }
  return doFetch(apiUrl(path, currentBase), opts)
}

function hasAuthorization(headers) {
  if (!headers) return false
  if (typeof Headers !== 'undefined' && headers instanceof Headers) return headers.has('Authorization')
  if (Array.isArray(headers)) return headers.some(([k]) => String(k).toLowerCase() === 'authorization')
  return Object.keys(headers).some(k => k.toLowerCase() === 'authorization')
}
