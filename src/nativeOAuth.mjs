// Android starts the official browser flow. PKCE verifier, callback and result
// remain in the native protected store until the settings page saves the account.
const POLL_MS = 600
const DEVICE_SUFFIXES = ['x.ai','grok.com']

export function nativeOAuthAvailable() {
  try {
    const bridge = globalThis.AiHomeOAuth
    return bridge?.systemOAuthAvailable?.() === true && typeof bridge.login === 'function'
  } catch { return false }
}

function nativeBridge() {
  if (!nativeOAuthAvailable()) throw new Error('此网页登录需使用支持系统浏览器授权的最新版 Android App')
  return globalThis.AiHomeOAuth
}

function parse(raw) { try { return raw ? JSON.parse(raw) : null } catch { return null } }

export function resumeOAuthLogin() {
  if (!nativeOAuthAvailable()) return null
  try { return parse(nativeBridge().pending()) } catch { return null }
}

function check(error) {
  if (typeof error === 'string' && error) throw new Error(error)
}

export function submitOAuthCallback(state, raw) {
  const value = String(raw || '').trim()
  if (!value) throw new Error('请先粘贴官方回调链接或授权码')
  check(nativeBridge().submit(state, value))
}

export function reopenOAuthLogin(state) { check(nativeBridge().reopen(state)) }
export function completeOAuthLogin(state) { nativeBridge().complete(state) }
export function cancelOAuthLogin(state) { nativeBridge().cancel(state) }

function wait(ms, signal) {
  if (signal?.aborted) return Promise.reject(signal.reason || new DOMException('已取消等待','AbortError'))
  return new Promise((resolve,reject)=>{
    const abort=()=>{
      clearTimeout(timer)
      signal.removeEventListener('abort',abort)
      reject(signal.reason || new DOMException('已取消等待','AbortError'))
    }
    const timer=setTimeout(()=>{signal?.removeEventListener('abort',abort);resolve()},ms)
    signal?.addEventListener('abort',abort,{once:true})
  })
}

export async function waitForOAuthLogin(state, signal) {
  const bridge = nativeBridge()
  for (;;) {
    if (signal?.aborted) throw signal.reason || new DOMException('已取消等待','AbortError')
    const current = parse(bridge.pending())
    if (!current || current.state !== state || current.expiresAt <= Date.now()) {
      throw new Error('授权已取消或过期，请重新登录')
    }
    const result = (current.status === 'success' || current.status === 'error') ? parse(bridge.result(state)) : null
    if (result) {
      if (result.ok && result.token) return {
        token: String(result.token), refreshToken: String(result.refreshToken || ''),
        expiresIn: Number(result.expiresIn || 0), idToken: String(result.idToken || ''),
      }
      throw new Error(String(result.error || '授权未完成，请重新登录'))
    }
    await wait(POLL_MS, signal)
  }
}

export async function startOAuthLogin(config, signal) {
  if (!config?.url || !config?.state) throw new Error('登录地址为空，请重新点一次')
  if (signal?.aborted) throw signal.reason || new DOMException('已取消等待','AbortError')
  check(nativeBridge().login(JSON.stringify(config)))
  return waitForOAuthLogin(config.state, signal)
}

export async function openDeviceAuthorization(value, _userCode) {
  let url
  try {
    const parsed = new URL(value)
    const allowed = DEVICE_SUFFIXES.some(suffix=>parsed.hostname === suffix || parsed.hostname.endsWith('.'+suffix))
    if (parsed.protocol !== 'https:' || parsed.username || parsed.password || (parsed.port && parsed.port !== '443') || !allowed) throw new Error()
    url = parsed.href
  } catch { throw new Error('xAI 验证地址无效') }
  if (nativeOAuthAvailable()) {
    check(nativeBridge().openDevice(url))
  } else if (globalThis.AiHomeOAuth || globalThis.AiHomeSystem) {
    throw new Error('请更新 APK 以使用系统浏览器授权')
  } else {
    // A noopener popup can return null even when opened; the visible URL/device
    // code remain the manual fallback if the browser blocks this popup.
    globalThis.open?.(url,'_blank','noopener,noreferrer')
  }
}
