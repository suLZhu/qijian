// Android 原生系统能力桥的 JS 侧通道（与 AiHomeOAuth 同一套 WebView JS 接口）。
// 桌面浏览器没有原生层：所有调用都安静返回 false / null，绝不伪造权限状态或通知。
// 390×844 探针可以注入同名 mock 桥来验证完整链路。

import { systemSettingTarget } from './systemCapabilities.mjs'
import { genDebug } from './generationDebug.mjs'
import { assertPublicUrl } from './webRead.mjs'
import { yieldToMain } from './perfYield.mjs'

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

export function publicWebFetch(url,options={}){
  if(typeof bridge()?.publicWebHttp!=='function')throw Error('当前网络桥无法安全读取公开网页，请更新 APK 或连接配置的栖间服务器')
  return fetchThroughBridge('public-web',url,options)
}

export function publicWebFetchAvailable() {
  return typeof bridge()?.publicWebHttp === 'function'
}

export function subscriptionModelFetch(url, options = {}) {
  return fetchThroughBridge('subscription', url, options)
}

// redirect 语义（修1：此前 redirect 选项被丢弃、Java 对 3xx 直接抛错，
// 本地 web_read 读不了会跳转的网页）：
// - 'error'/未指定：旧行为，3xx 抛错（模型接口带凭据，绝不自动跟随）。
// - 'manual'：公开网页读页路。原生桥 modelHttpPublic 把 3xx 原样交回
//   （含 Location）且连接前校验解析地址非内网，JS 逐跳复检再跟随。
// - 'follow'：JS 逐跳 manual 跟随，每跳 assertPublicUrl 校验、跨源剥
//   凭据头；搜索源跳转走这条。
// 旧 APK 没有 modelHttpPublic：manual/follow 退回旧通道，撞上 3xx 时
// 如实报「旧版桥不能跟随跳转，请更新 App」，不假装读到了。
export async function fetchThroughBridge(policy, url, options = {}) {
  const mode = options.redirect || 'error'
  if (mode !== 'manual' && mode !== 'follow') return fetchThroughBridgeOnce(policy, url, options, false)
  if (mode === 'manual') {
    try { return await fetchThroughBridgeOnce(policy, url, options, true) } catch (error) {
      if (/上游返回重定向/.test(String(error?.message || '')))
        throw new Error('这页会跳转，但当前 App 原生桥版本不能跟随跳转（' + String(error.message) + '），请更新 App 后再读')
      throw error
    }
  }
  let target = assertPublicUrl(url).href
  let method = options.method || 'GET'
  let headers = options.headers
  for (let hop = 0; hop <= 5; hop++) {
    const response = await fetchThroughBridgeOnce(policy, target, { ...options, method, headers }, true)
    const location = response.headers?.get?.('location')
    if (!(response.status >= 300 && response.status < 400 && location)) return response
    try { await response.body?.cancel?.() } catch { /* 跳转响应体不要 */ }
    if (hop === 5) throw new Error('重定向次数过多，已停止')
    const next = assertPublicUrl(new URL(location, target).href) // 跳内网在这里拦
    if (next.origin !== new URL(target).origin && headers) {
      const stripped = new Headers(headers)
      stripped.delete('authorization'); stripped.delete('cookie')
      headers = stripped
    }
    if (response.status === 303) method = 'GET'
    target = next.href
  }
  throw new Error('重定向次数过多，已停止')
}

// 域名解析通道（修2）：本地模式 JS 没有 DNS，借原生桥解析，
// 供 web_read 在连接前校验解析地址非内网。无此方法的桥/桌面返回
// null（调用方据此知道没校验通道）；解析失败抛错（调用方 fail-closed）。
export function nativeResolveHostAvailable() {
  const b = bridge()
  return !!b && typeof b.resolveHost === 'function'
}
export async function resolveHostNative(host) {
  const b = bridge()
  if (!b || typeof b.resolveHost !== 'function') throw new Error('当前 App 原生桥没有域名解析通道')
  const raw = b.resolveHost(String(host || ''))
  const data = parse(raw)
  if (!data || data.ok !== true || !Array.isArray(data.addresses))
    throw new Error(data?.error || '域名解析失败：' + String(host || ''))
  return data.addresses.map(String)
}

async function fetchThroughBridgeOnce(policy, url, { method = 'GET', headers, body, signal, timeoutMs = 30000 } = {}, publicManual = false) {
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
      // 公开读页独立通道 publicWebHttp（PublicWebNetwork：DNS 校验地址即连接地址、3xx 交回逐跳）优先；
      // 旧桥无此方法时 publicManual 走 modelHttpPublic（3xx 交回 + 连接前解析校验），再旧退回 modelHttp 撞 3xx 如实报更新。
      if(policy==='public-web')b.publicWebHttp(id,String(url),JSON.stringify(Object.fromEntries(new Headers(headers))))
      else if (binary) b.modelHttpBinary(...args)
      else if (publicManual && typeof b.modelHttpPublic === 'function') b.modelHttpPublic(...args)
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
// 分块流式桥：整串过桥在 212MB 真机上 Java 侧 String+byte[] 双份 OOM
// 且 Error 逃逸只剩笼统 Java exception。JS 按 ≤512K 字符切片逐块过桥
// （不切开代理对），Java 会话持有流增量写；读回 base64 分块 +
// TextDecoder 流式解码。签名不变，上层无感知。
export const BACKUP_CHUNK_CHARS = 512 * 1024
// 旧桥没有分块方法时只许小文件整串回退，大文件明确报错，绝不整串硬塞。
export const BACKUP_LEGACY_MAX_CHARS = 4 * 1024 * 1024

const chunkWriteBridge = b => !!b && ['saveBackupBegin', 'saveBackupChunk', 'saveBackupCommit', 'saveBackupAbort']
  .every(method => typeof b[method] === 'function')
const chunkReadBridge = b => !!b && ['readBackupBegin', 'readBackupChunk', 'readBackupEnd']
  .every(method => typeof b[method] === 'function')

export function backupFilesAvailable() {
  const b = bridge()
  return !!b && (chunkWriteBridge(b) || typeof b.saveBackup === 'function') && typeof b.listBackups === 'function'
}

function bridgeError(error, cleanupHandled = false) {
  const message = error instanceof Error ? error.message : String(error)
  return {
    ok: false, cleanupHandled,
    errorCode: /OutOfMemory/i.test(message) ? 'oom' : 'bridge',
    error: '原生备份桥异常：' + message,
  }
}

function normalizeSaveResult(result, contentLength) {
  if (!result || typeof result !== 'object')
    return { ok: false, cleanupHandled: false, errorCode: 'bridge', error: '原生备份桥无响应（文件约 ' + Math.round(contentLength / 1048576 * 10) / 10 + 'MB）' }
  if (result.ok) return result
  return {
    ...result, ok: false,
    cleanupHandled: result.cleanupHandled === true,
    errorCode: result.errorCode || (result.collision ? 'collision' : 'io'),
    error: result.error || '备份写入失败',
  }
}

export function saveBackupFile(name, content) {
  const b = bridge()
  const text = String(content || '')
  if (!b || (!chunkWriteBridge(b) && typeof b.saveBackup !== 'function'))
    return { ok: false, cleanupHandled: true, errorCode: 'unavailable', error: '本机备份服务不可用' }
  if (!chunkWriteBridge(b)) {
    if (text.length > BACKUP_LEGACY_MAX_CHARS) return {
      ok: false, cleanupHandled: true, errorCode: 'bridge_outdated',
      error: '旧版原生桥不支持分块备份，大文件（约 ' + Math.round(text.length / 1048576 * 10) / 10 + 'MB）未写入，请更新 App 后重试',
    }
    try {
      return normalizeSaveResult(parse(b.saveBackup(String(name || ''), text)), text.length)
    } catch (error) { return bridgeError(error) }
  }
  let id = ''
  const abort = () => {
    if (!id) return null
    try { return parse(b.saveBackupAbort(id)) } catch { return null }
  }
  try {
    const begin = parse(b.saveBackupBegin(String(name || ''), utf8ByteLength(text))) // 预检按字节算（修14），中文不低估
    if (!begin?.ok) return normalizeSaveResult(begin, text.length)
    id = String(begin.id || '')
    if (!id) return { ok: false, cleanupHandled: false, errorCode: 'bridge', error: '原生备份桥未返回写入会话' }
    for (let offset = 0; offset < text.length;) {
      let end = Math.min(offset + BACKUP_CHUNK_CHARS, text.length)
      // 不切开代理对：块尾落在高代理上就退一字符，逐块 UTF-8 编码
      // 拼回与整串编码逐字一致（emoji/生僻字不坏）。
      if (end < text.length) {
        const code = text.charCodeAt(end - 1)
        if (code >= 0xd800 && code <= 0xdbff) end--
      }
      const chunk = parse(b.saveBackupChunk(id, text.slice(offset, end)))
      if (!chunk?.ok) {
        const aborted = abort()
        const failed = normalizeSaveResult(chunk, text.length)
        // Java 块失败已自清理时 cleanupHandled 以它为准；abort 补清理
        // 成功同样算数，两边都说没清掉才报 false 让上层按名删残文件。
        failed.cleanupHandled = failed.cleanupHandled || aborted?.cleanupHandled === true
        return failed
      }
      offset = end
    }
    const committed = parse(b.saveBackupCommit(id))
    if (!committed?.ok) {
      const aborted = abort()
      const failed = normalizeSaveResult(committed, text.length)
      failed.cleanupHandled = failed.cleanupHandled || aborted?.cleanupHandled === true
      return failed
    }
    return committed
  } catch (error) {
    const aborted = abort()
    return bridgeError(error, aborted?.cleanupHandled === true)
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
  if (!b || (!chunkReadBridge(b) && typeof b.readBackup !== 'function')) return null
  if (!chunkReadBridge(b)) {
    // 旧桥只有整串读：保留兼容（旧 Java 侧已限小文件），失败带
    // errorCode 供上层区分 unknown，不再吞成 null。
    try {
      const result = parse(b.readBackup(String(name || '')))
      return result && typeof result === 'object' ? result
        : { ok: false, errorCode: 'bridge', error: '原生备份桥无响应' }
    } catch (error) { return bridgeError(error, true) }
  }
  let id = ''
  const endSession = () => { if (id) try { b.readBackupEnd(id) } catch { /* 会话可能已结束 */ } }
  try {
    const begin = parse(b.readBackupBegin(String(name || '')))
    if (!begin?.ok) return {
      ok: false,
      errorCode: begin?.errorCode || 'io',
      error: begin?.error || '读取备份失败',
    }
    id = String(begin.id || '')
    if (!id) return { ok: false, errorCode: 'bridge', error: '原生备份桥未返回读取会话' }
    const decoder = new TextDecoder('utf-8')
    let content = '' // 绳串累积，避免 parts+join 两份整串并存峰值
    let emptyChunks = 0
    for (;;) {
      const chunk = parse(b.readBackupChunk(id))
      if (!chunk?.ok) {
        endSession()
        return { ok: false, errorCode: chunk?.errorCode || 'io', error: chunk?.error || '读取备份失败' }
      }
      const data = String(chunk.data || '')
      if (data) {
        emptyChunks = 0
        const binary = atob(data)
        const bytes = new Uint8Array(binary.length)
        for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i)
        content += decoder.decode(bytes, { stream: true })
      } else if (!chunk.eof && ++emptyChunks > 3) {
        endSession()
        return { ok: false, errorCode: 'bridge', error: '原生备份桥读取无进展' }
      }
      if (chunk.eof) break
    }
    content += decoder.decode()
    return { ok: true, name: begin.name || String(name || ''), content }
  } catch (error) {
    endSession()
    return bridgeError(error, true)
  }
}

export function utf8ByteLength(text) {
  let bytes = 0
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i)
    if (code < 0x80) bytes += 1
    else if (code < 0x800) bytes += 2
    else if (code >= 0xd800 && code <= 0xdbff) { bytes += 4; i++ }
    else bytes += 3
  }
  return bytes
}

// ── 图片池：下载/栖间/图片/ 二进制分块桥（.nomedia 不进相册） ──
const poolBridge = b => !!b && ['savePoolBegin', 'savePoolChunk', 'savePoolCommit', 'savePoolAbort',
  'listPool', 'readPoolBegin', 'readPoolChunk', 'readPoolEnd', 'deletePool', 'ensurePoolNomedia']
  .every(method => typeof b[method] === 'function')
export function poolFilesAvailable() { return poolBridge(bridge()) }
export function listPoolFilesStrict() {
  const b = bridge()
  if (!poolBridge(b)) throw new Error('无法确认图片池：需要新版 App 的原生桥')
  let data
  try { data = parse(b.listPool()) } catch { data = null }
  if (!data || data.ok !== true || !Array.isArray(data.files))
    throw new Error('无法确认图片池' + (data?.error ? '：' + data.error : '：列目录失败'))
  return data.files.filter(f => f && typeof f.name === 'string')
}
export function listPoolFiles() { try { return listPoolFilesStrict() } catch { return [] } }
export function ensurePoolNomedia() {
  const b = bridge()
  if (!poolBridge(b)) return { ok: false, error: '需要新版 App 的原生桥' }
  try { return parse(b.ensurePoolNomedia()) || { ok: false, error: '原生桥无响应' } }
  catch (error) { return bridgeError(error, true) }
}
const POOL_CHUNK_BYTES = 384 * 1024
function bytesToBase64Chunk(bytes) {
  let binary = ''
  for (let i = 0; i < bytes.length; i += 8192) binary += String.fromCharCode(...bytes.subarray(i, i + 8192))
  return btoa(binary)
}
export async function savePoolFile(name, bytes, mime) {
  const b = bridge()
  if (!poolBridge(b)) return { ok: false, cleanupHandled: true, errorCode: 'unavailable', error: '图片池不可用，需要新版 App' }
  let id = ''
  const abort = () => { if (!id) return null; try { return parse(b.savePoolAbort(id)) } catch { return null } }
  try {
    const begin = parse(b.savePoolBegin(String(name || ''), String(mime || 'application/octet-stream'), bytes.length))
    if (!begin?.ok) return normalizeSaveResult(begin, bytes.length)
    if (begin.exists) return { ok: true, name: begin.name || name, exists: true }
    id = String(begin.id || '')
    if (!id) return { ok: false, cleanupHandled: false, errorCode: 'bridge', error: '原生图片池桥未返回写入会话' }
    for (let offset = 0; offset < bytes.length; offset += POOL_CHUNK_BYTES) {
      await yieldToMain()
      const chunk = parse(b.savePoolChunk(id, bytesToBase64Chunk(bytes.subarray(offset, Math.min(offset + POOL_CHUNK_BYTES, bytes.length)))))
      if (!chunk?.ok) {
        const aborted = abort()
        const failed = normalizeSaveResult(chunk, bytes.length)
        failed.cleanupHandled = failed.cleanupHandled || aborted?.cleanupHandled === true
        return failed
      }
    }
    const committed = parse(b.savePoolCommit(id))
    if (!committed?.ok) {
      const aborted = abort()
      const failed = normalizeSaveResult(committed, bytes.length)
      failed.cleanupHandled = failed.cleanupHandled || aborted?.cleanupHandled === true
      return failed
    }
    return committed
  } catch (error) {
    const aborted = abort()
    return bridgeError(error, aborted?.cleanupHandled === true)
  }
}
export async function readPoolFile(name) {
  const b = bridge()
  if (!poolBridge(b)) return { ok: false, errorCode: 'unavailable', error: '图片池不可用，需要新版 App' }
  let id = ''
  const endSession = () => { if (id) try { b.readPoolEnd(id) } catch { /* 会话可能已结束 */ } }
  try {
    const begin = parse(b.readPoolBegin(String(name || '')))
    if (!begin?.ok) return { ok: false, errorCode: begin?.errorCode || 'io', error: begin?.error || '读取图片池文件失败' }
    id = String(begin.id || '')
    if (!id) return { ok: false, errorCode: 'bridge', error: '原生图片池桥未返回读取会话' }
    const parts = []
    let total = 0, emptyChunks = 0
    for (;;) {
      await yieldToMain()
      const chunk = parse(b.readPoolChunk(id))
      if (!chunk?.ok) { endSession(); return { ok: false, errorCode: chunk?.errorCode || 'io', error: chunk?.error || '读取图片池文件失败' } }
      const data = String(chunk.data || '')
      if (data) {
        emptyChunks = 0
        const binary = atob(data)
        const bytes = new Uint8Array(binary.length)
        for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i)
        parts.push(bytes); total += bytes.length
      } else if (!chunk.eof && ++emptyChunks > 3) {
        endSession(); return { ok: false, errorCode: 'bridge', error: '原生图片池桥读取无进展' }
      }
      if (chunk.eof) break
    }
    const out = new Uint8Array(total)
    let offset = 0
    for (const part of parts) { out.set(part, offset); offset += part.length }
    return { ok: true, name: begin.name || String(name || ''), bytes: out }
  } catch (error) {
    endSession()
    return bridgeError(error, true)
  }
}
export function deletePoolFile(name) {
  const b = bridge()
  if (!poolBridge(b)) return false
  try { return parse(b.deletePool(String(name || '')))?.ok === true } catch { return false }
}
async function verifyPoolFile(name,hash){
  const b=bridge()
  if(typeof b?.beginPoolVerification!=='function'||typeof b?.takePoolVerification!=='function')return null
  try{
    const started=parse(b.beginPoolVerification(String(name),String(hash)))
    if(!started?.ok||!started.id)return started||{ok:false,error:'原生图片校验未启动'}
    const deadline=Date.now()+180000
    while(Date.now()<deadline){
      const result=parse(b.takePoolVerification(started.id))
      if(!result?.pending)return result||{ok:false,error:'原生图片校验回执丢失'}
      await new Promise(resolve=>setTimeout(resolve,20))
    }
    return {ok:false,error:'原生图片校验超时'}
  }catch(error){return bridgeError(error,true)}
}
export function nativePoolOps() {
  return {
    available: poolFilesAvailable,
    list: listPoolFilesStrict,
    save: savePoolFile,
    read: readPoolFile,
    verify: verifyPoolFile,
    remove: deletePoolFile,
    ensureNomedia: ensurePoolNomedia,
  }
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
