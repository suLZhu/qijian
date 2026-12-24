// Android 原生系统能力桥的 JS 侧通道（与 AiHomeOAuth 同一套 WebView JS 接口）。
// 桌面浏览器没有原生层：所有调用都安静返回 false / null，绝不伪造权限状态或通知。
// 390×844 探针可以注入同名 mock 桥来验证完整链路。

import { systemSettingTarget } from './systemCapabilities.mjs'
import { genDebug } from './generationDebug.mjs'

const BRIDGE = 'AiHomeSystem'
const CALLBACKS = {
  open: '__aihomeNotificationOpen',
  status: '__aihomeSystemStatusChanged',
}

function bridge() {
  try {
    const b = globalThis[BRIDGE]
    return b && typeof b.status === 'function' ? b : null
  } catch { return null }
}

export function systemBridgeAvailable() { return !!bridge() }

function parse(raw) {
  if (!raw) return null
  if (typeof raw === 'object') return raw
  try { return JSON.parse(String(raw)) } catch { return null }
}

export function readSystemCapabilities() { return parse(bridge()?.status?.()) }

/** 只把「要跳哪个系统页」告诉原生层；目标 token 在 Java 侧有白名单，不接受任意 Intent。 */
export function openSystemSetting(id, ok = false, sdk = 0) {
  const b = bridge()
  if (!b || typeof b.open !== 'function') return false
  const action = systemSettingTarget(id, ok, sdk)
  try { b.open(JSON.stringify({ key: String(id), action, ok: !!ok })); return true } catch { return false }
}

export function nativeHttpStreamAvailable() {
  const b = bridge()
  return !!b && typeof b.modelHttp === 'function'
}

export function directModelFetch(url, options = {}) {
  return bridge() ? fetchThroughBridge('direct', url, options) : fetch(url, options)
}

export function subscriptionModelFetch(url, options = {}) {
  return fetchThroughBridge('subscription', url, options)
}

async function fetchThroughBridge(policy, url, { method = 'GET', headers, body, signal, timeoutMs = 30000 } = {}) {
  const b = bridge()
  if (!nativeHttpStreamAvailable()) throw new Error('需要支持模型网络分流的 App 原生网络桥，请更新 APK 或连接栖间服务器')
  signal?.throwIfAborted()
  const binary = body instanceof ArrayBuffer || ArrayBuffer.isView(body) || body instanceof Blob
  let payload = String(body ?? '')
  if (binary) {
    if (typeof b.modelHttpBinary !== 'function') throw new Error('音频上传需要更新 APK')
    const bytes = body instanceof Blob ? new Uint8Array(await body.arrayBuffer()) : body instanceof ArrayBuffer ? new Uint8Array(body) : new Uint8Array(body.buffer, body.byteOffset, body.byteLength)
    if (bytes.byteLength > 26 * 1024 * 1024) throw new Error('上传文件过大')
    let raw = ''
    for (let i = 0; i < bytes.length; i += 8192) raw += String.fromCharCode(...bytes.subarray(i, i + 8192))
    payload = btoa(raw)
  } else if (body != null && typeof body !== 'string') throw new Error('原生网络桥不支持此请求体类型')
  signal?.throwIfAborted()
  install()
  const id = 'model-' + Date.now() + '-' + Math.random().toString(36).slice(2)
  return new Promise((resolve, reject) => {
    let controller
    let headersReceived = false
    const cleanup = () => {
      streamCallbacks.delete(id)
      if(!streamCallbacks.size&&modelMailboxPoll!==undefined){
        clearTimeout(modelMailboxPoll)
        modelMailboxPoll=undefined
      }
      clearTimeout(timer)
      signal?.removeEventListener('abort', abort)
    }
    const stop = () => {
      cleanup()
      try { b.httpStreamCancel(id) } catch { /* 请求可能已结束 */ }
    }
    const fail = error => {
      stop()
      controller.error(error)
      reject(error)
    }
    const abort = () => fail(signal.reason || new DOMException('请求已取消', 'AbortError'))
    const timer = setTimeout(() => {
      // A throttled WebView timer can run before the native resume wakeup.
      // Check the mailbox first so an already-received response isn't cancelled.
      drainModelStream(id)
      if (!headersReceived && streamCallbacks.has(id)) fail(new Error('等待模型接口响应超时'))
    }, Math.max(1000, Math.min(300000, Number(timeoutMs) || 30000)))
    const stream = new ReadableStream({ start(c) { controller = c }, cancel: stop })
    signal?.addEventListener('abort', abort, { once: true })
    streamCallbacks.set(id, event => {
      try {
        if (event.type === 'start') {
          headersReceived = true
          const status = Number(event.status)
          const noBody = [204, 205, 304].includes(status)
          resolve(new Response(noBody ? null : stream, { status, headers: event.headers }))
          clearTimeout(timer)
        } else if (event.type === 'chunk') {
          controller.enqueue(Uint8Array.from(atob(event.bytes), ch => ch.charCodeAt(0)))
        } else if (event.type === 'done') {
          cleanup()
          controller.close()
        } else if (event.type === 'error') {
          fail(new Error(event.message || '原生网络请求失败'))
        }
      } catch (error) { fail(error) }
    })
    if(typeof b.takeModelStreamEvents==='function')armModelMailboxPoll()
    try {
      const args = [id, policy, method, String(url), JSON.stringify(Object.fromEntries(new Headers(headers))), payload]
      if (binary) b.modelHttpBinary(...args)
      else b.modelHttp(...args)
    } catch (error) { fail(error) }
  })
}

export function openNativeWebView(url, title = '') {
  const b = bridge()
  if (!b || typeof b.openWebView !== 'function') return false
  try { return b.openWebView(String(url || ''), String(title || '')) === true } catch { return false }
}

// A browser-owned tab presented over Qijian; does not read or copy cookies.
export function openWidgetBrowser(url) {
  const b=bridge()
  if(!b||typeof b.openWidgetBrowser!=='function')return false
  try{return b.openWidgetBrowser(String(url||''))===true}catch{return false}
}

export function openExternalUrl(url) {
  const b = bridge()
  if (!b || typeof b.openUrl !== 'function') return false
  try { b.openUrl(String(url || '')); return true } catch { return false }
}

export function appVersion() {
  const b = bridge()
  if (b && typeof b.appVersion === 'function') {
    try { const version = String(b.appVersion() || ''); if (version) return version } catch { /* 回退 */ }
  }
  return '网页版'
}

// 当前安装包 versionCode（应用内更新比对用）；旧桥/网页版返回 0。
export function appVersionCode() {
  const b = bridge()
  if (b && typeof b.appVersionCode === 'function') {
    try { const code = Number(b.appVersionCode()) || 0; if (code > 0) return code } catch { /* 回退 */ }
  }
  return 0
}

export async function readClipboardText() {
  const b = bridge()
  if (b && typeof b.readClipboard === 'function') {
    try {
      const text = String(b.readClipboard() || '')
      if (text) return text
    } catch { /* 原生剪贴板不可用，退回 Web API */ }
  }
  try {
    if (typeof navigator !== 'undefined' && navigator.clipboard && typeof navigator.clipboard.readText === 'function') {
      return String(await navigator.clipboard.readText() || '')
    }
  } catch { /* 需要用户手势或权限 */ }
  return ''
}

/** Copy only from a user gesture. Older WebViews fall back without moving the chat. */
export async function writeClipboardText(value) {
  const text=String(value??'')
  if(!text)return false
  const b=bridge()
  try { if(typeof b?.writeClipboard==='function'&&b.writeClipboard(text)===true)return true }catch { /* Try the web APIs. */ }
  try {
    if(typeof navigator!=='undefined'&&navigator.clipboard?.writeText){
      await navigator.clipboard.writeText(text)
      return true
    }
  }catch{ /* Older WebViews may expose, but deny, the async API. */ }
  if(typeof document==='undefined'||typeof document.execCommand!=='function')return false
  const before=document.activeElement
  const field=document.createElement('textarea')
  field.value=text;field.readOnly=true;field.tabIndex=-1
  Object.assign(field.style,{position:'fixed',inset:'0 auto auto 0',width:'1px',height:'1px',opacity:'0',pointerEvents:'none'})
  document.body.append(field)
  try{
    field.focus({preventScroll:true})
    field.select()
    return document.execCommand('copy')
  }catch{return false}
  finally{
    field.remove()
    if(before instanceof HTMLElement&&before.isConnected)before.focus({preventScroll:true})
  }
}

export function setGenerationForeground(payload) {
  const b = bridge()
  if (!b || typeof b.generation !== 'function') return false
  // 真机证据：FGS 请求（实际启动由原生 onStartCommand 记 Log.i "AiHome:gen"）。
  if (payload && payload.action === 'start') genDebug('fgs_requested', { assistantId: payload.assistantId, conversationId: payload.conversationId, messageId: payload.messageId })
  try { return b.generation(JSON.stringify(payload || {})) === true } catch { return false }
}

/** 原生 WebView textZoom：系统字号 × App 内倍数，整站文字等比缩放（微信式「字体大小」）。 */
export function nativeTextZoomAvailable() {
  const b = bridge()
  return !!b && typeof b.textZoom === 'function'
}

export function setAppTextZoom(scalePercent) {
  const b = bridge()
  if (!b || typeof b.textZoom !== 'function') return false
  const factor = Number(scalePercent) / 100
  if (!Number.isFinite(factor) || factor <= 0) return false
  try { return b.textZoom(JSON.stringify({ factor })) === true } catch { return false }
}

// ── 备份文件：固定写手机「下载/栖间/」（原生 MediaStore / 文件） ─────────────
export function backupFilesAvailable() {
  const b = bridge()
  return !!b && typeof b.saveBackup === 'function' && typeof b.listBackups === 'function'
}

export function saveBackupFile(name, content) {
  const b = bridge()
  if (!b || typeof b.saveBackup !== 'function') return { ok: false, cleanupHandled: true, error: '本机备份服务不可用' }
  // 34：失败原因必须透传。旧实现吞异常返回 null，上层只剩一句
  // 「备份写入失败」，468MB/500MB 时根本看不出是空间、配额还是桥断了。
  try {
    const result = parse(b.saveBackup(String(name || ''), String(content || '')))
    // 无响应/桥异常时文件是否已落盘未知，不能假报 cleanupHandled
    // （scan77 P2 假账留孤儿）：报 false，上层按异名尝试删除残文件。
    return result && typeof result === 'object' ? result : { ok: false, cleanupHandled: false, error: '原生备份桥无响应（文件约 ' + Math.round(String(content || '').length / 1048576 * 10) / 10 + 'MB）' }
  } catch (error) {
    return { ok: false, cleanupHandled: false, error: '原生备份桥异常：' + (error instanceof Error ? error.message : String(error)) }
  }
}

// 严格版列目录：失败/返回形状不对就抛错，绝不把「读不到」伪装成空目录。
// 写入路径必须用它——目录状态不明时避重名失效，而 Android 同名写是
// 先删后写，照写会覆盖旧恢复点。展示路径可用下面的宽容版。
export function listBackupFilesStrict() {
  const b = bridge()
  if (!b || typeof b.listBackups !== 'function') throw new Error('无法确认备份目录：本机备份服务不可用')
  let data
  try { data = parse(b.listBackups()) } catch { data = null }
  if (!data || data.ok !== true || !Array.isArray(data.files)) {
    throw new Error('无法确认备份目录' + (data?.error ? '：' + data.error : '：列目录失败'))
  }
  return data.files.filter(f => f && typeof f.name === 'string')
}

export function listBackupFiles() {
  try { return listBackupFilesStrict() } catch { return [] }
}

export function readBackupFile(name) {
  const b = bridge()
  if (!b || typeof b.readBackup !== 'function') return null
  try { return parse(b.readBackup(String(name || ''))) } catch { return null }
}

export function deleteBackupFile(name) {
  const b = bridge()
  if (!b || typeof b.deleteBackup !== 'function') return false
  try { return parse(b.deleteBackup(String(name || '')))?.ok === true } catch { return false }
}

export function showSystemNotification(payload) {
  const b = bridge()
  if (!b || typeof b.notify !== 'function' || !payload || !payload.key) return false
  try { return b.notify(JSON.stringify(payload)) === true } catch { return false }
}

export function clearConversationNotifications(person, conversationId = '') {
  const b = bridge()
  if (!b || typeof b.clearConversationNotifications !== 'function' || !person) return false
  try { b.clearConversationNotifications(String(person), String(conversationId || '')); return true } catch { return false }
}

export function syncSystemChannels(channels) {
  const b = bridge()
  if (!b || typeof b.syncChannels !== 'function') return false
  try { b.syncChannels(JSON.stringify({ channels: Array.isArray(channels) ? channels : [] })); return true } catch { return false }
}

export function consumePendingOpen() {
  if (unhandledOpen) {
    const payload = unhandledOpen
    unhandledOpen = null
    return payload
  }
  const b = bridge()
  if (!b || typeof b.pendingOpen !== 'function') return null
  try { return parse(b.pendingOpen()) } catch { return null }
}

export function readNativeDelivered() {
  const b = bridge()
  if (!b || typeof b.deliveredKeys !== 'function') return []
  try {
    const value = parse(b.deliveredKeys())
    return Array.isArray(value) ? value.map(String) : []
  } catch { return [] }
}

// ── 原生 → JS 的三个回调：允许多个订阅者（App 与设置页各注册一份） ───────────
const handlers = new Set()
const streamCallbacks = new Map()
let installed = false
// 原生 onResume 可能早于 React 挂载：没人接住的通知点击先存在这里，
// App 挂载时 consumePendingOpen() 会优先取走，绝不丢一次点击。
let unhandledOpen = null

function emit(type, payload) {
  let handled = false
  for (const h of [...handlers]) {
    try {
      if (type === 'open') { if (h.onOpen) { h.onOpen(payload); handled = true } }
      else h.onStatusChanged?.()
    } catch { /* 单个订阅者出错不影响其它 */ }
  }
  if (type === 'open' && !handled && payload) unhandledOpen = payload
}

// Android may drop a WebView wakeup without pausing all JavaScript. Keep a
// single low-frequency fallback only while a mailbox-backed request is live.
let modelMailboxPoll
function armModelMailboxPoll(){
  if(modelMailboxPoll!==undefined||!streamCallbacks.size)return
  modelMailboxPoll=setTimeout(()=>{
    modelMailboxPoll=undefined
    resumeModelStreams()
    armModelMailboxPoll()
  },1000)
}

// Older Android builds push raw events directly; newer ones expose a mailbox.
// If a wakeup is ignored while the renderer is suspended, pull the same request
// on resume. Pulling consumes its ordered data exactly once, never resubmits it.
function drainModelStream(id) {
  const key = String(id || '')
  const b = bridge()
  if (!streamCallbacks.has(key) || typeof b?.takeModelStreamEvents !== 'function') return
  try {
    // One wakeup can represent many Java-side batches after a lock screen.
    // Don't depend on another callback to consume the second batch.
    for(let remaining=6;remaining>0&&streamCallbacks.has(key);remaining--){
      const batch = parse(b.takeModelStreamEvents(key))
      if (!Array.isArray(batch)||!batch.length) break
      for (const value of batch) {
        const event = parse(value)
        if (event) streamCallbacks.get(key)?.(event)
      }
    }
  } catch { /* The stream can complete or be cancelled while resuming. */ }
}

function resumeModelStreams() {
  for (const id of streamCallbacks.keys()) drainModelStream(id)
}

function install() {
  if (installed) return
  installed = true
  try {
    globalThis[CALLBACKS.open] = (payload) => emit('open', parse(payload) || payload)
    globalThis[CALLBACKS.status] = () => emit('status')
    globalThis.__aihomeHttpStream = (id, payload) => {
      const callback = streamCallbacks.get(String(id || ''))
      if (callback) callback(parse(payload) || payload)
    }
    globalThis.__aihomeModelStreamReady = drainModelStream
    globalThis.document?.addEventListener('visibilitychange', () => {
      if (!globalThis.document.hidden) resumeModelStreams()
    })
    // 部分 ROM 从通知回前台不派发 visibilitychange：onResume 由原生补调一次，
    // 这里主动取走冷启动 / 热启动期间攒下的通知点击，只路由一次。
    globalThis.__aihomeSystemResume = () => {
      resumeModelStreams()
      const pending = consumePendingOpen()
      if (pending) emit('open', pending)
    }
  } catch { /* 桌面无 window 时忽略 */ }
}

export function registerSystemHandlers(handler) {
  install()
  handlers.add(handler)
  return () => handlers.delete(handler)
}


export function requestWebCacheClear() {
  const b = bridge()
  if (typeof b?.clearWebCache !== 'function') return false
  try { b.clearWebCache(); return true } catch { return false }
}
