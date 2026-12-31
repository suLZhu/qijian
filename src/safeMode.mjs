// 安全模式与崩溃自救：启动守卫记尝试次数，界面成功挂载才清零；
// 10 分钟内连崩 3 次自动进安全模式，也可从错误页手动进。
// 安全模式不加载主界面与大聊天预热，只给导出备份/恢复快照/正常打开。

export const SAFE_MODE_KEY = 'qijian.safeMode.v1'
export const BOOT_GUARD_KEY = 'qijian.bootGuard.v1'
export const LAST_CRASH_KEY = 'qijian.lastCrash.v1'
const BOOT_WINDOW_MS = 10 * 60 * 1000
const BOOT_MAX_ATTEMPTS = 3

const readJson = (storage, key) => {
  try { return JSON.parse(storage?.getItem(key) || 'null') } catch { return null }
}
const writeJson = (storage, key, value) => {
  try { storage?.setItem(key, JSON.stringify(value)) } catch { /* 存储不可用时不阻塞启动 */ }
}

// 每次冷启动记一次；返回是否已构成崩溃循环。
export function recordBootAttempt(storage, now = Date.now()) {
  const guard = readJson(storage, BOOT_GUARD_KEY)
  const attempts = (Array.isArray(guard?.attempts) ? guard.attempts : [])
    .filter(at => Number.isFinite(at) && now - at < BOOT_WINDOW_MS)
  attempts.push(now)
  writeJson(storage, BOOT_GUARD_KEY, { attempts })
  return { attempts: attempts.length, crashLoop: attempts.length >= BOOT_MAX_ATTEMPTS }
}

// 主界面成功挂载后调用：这一次启动算活过来了。
export function markBootOk(storage) {
  try { storage?.removeItem(BOOT_GUARD_KEY) } catch { /* ignore */ }
}

export function enterSafeMode(storage, reason = '') {
  writeJson(storage, SAFE_MODE_KEY, { reason: String(reason || ''), at: Date.now() })
}

export function exitSafeMode(storage) {
  try { storage?.removeItem(SAFE_MODE_KEY) } catch { /* ignore */ }
  markBootOk(storage)
}

export function safeModeState(storage) {
  const state = readJson(storage, SAFE_MODE_KEY)
  return state ? { active: true, reason: String(state.reason || ''), at: Number(state.at) || 0 } : { active: false, reason: '', at: 0 }
}

// 应用报错日志（31）：全局 error/unhandledrejection 与各处 recordCrash
// 统一进这里，诊断页可查可复制，重启不丢。只存最近 30 条；同一错误
// 1 分钟内重复只累计次数，不刷屏也不反复写存储。键不在 ai-home.*
// 备份白名单内，不进常规备份。
export const ERROR_LOG_KEY = 'qijian.errorLog.v1'
export const ERROR_LOG_EVENT = 'qijian:error-logged'
const ERROR_LOG_MAX = 30

// Local UI already shows these notices. Preserve diagnostic history without replaying
// a sticker/import/form warning as a persistent global banner on every launch.
export const globalErrorNotice = entry => !!entry?.message && !/^(提示弹窗|横幅提示|聊天报错|短暂提示)/.test(entry.source||'')

export function loadErrorLog(storage) {
  const raw = readJson(storage, ERROR_LOG_KEY)
  if (!Array.isArray(raw)) return []
  return raw.filter(e => e && typeof e === 'object' && e.message)
    .map(e => ({
      message: String(e.message).slice(0, 500),
      stack: String(e.stack || '').slice(0, 2000),
      source: String(e.source || ''),
      page: String(e.page || ''),
      at: Number(e.at) || 0,
      count: Math.max(1, Number(e.count) || 1),
    }))
}

export function recordError(storage, error, { source = '', page = '', now = Date.now() } = {}) {
  const message = String(error?.message || error || '未知错误').slice(0, 500)
  const stack = String(error?.stack || '').slice(0, 2000)
  const log = loadErrorLog(storage)
  const head = log[0]
  let entry
  if (head && head.message === message && now - head.at < 60000) {
    head.count += 1
    head.at = now
    entry = head
  } else {
    entry = { message, stack, source: String(source || ''), page: String(page || ''), at: now, count: 1 }
    log.unshift(entry)
  }
  writeJson(storage, ERROR_LOG_KEY, log.slice(0, ERROR_LOG_MAX))
  try {
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent(ERROR_LOG_EVENT, { detail: entry }))
    }
  } catch { /* 通知失败不影响记录 */ }
  return entry
}

// 35：所有用户可见的报错/失败提示（弹窗、横幅、短暂 toast）统一进
// 应用报错记录，闪过去也能在 设置 → 诊断 → 应用报错 找到原文。
// source 前缀区分通道：提示弹窗/横幅提示 本身常驻，界面横幅不重复弹。
export function recordUserNotice(message, source = '界面提示') {
  try {
    const text = String(message || '').trim()
    if (!text || typeof localStorage === 'undefined') return null
    let page = ''
    try { page = location.pathname + location.hash } catch { /* ignore */ }
    return recordError(localStorage, text, { source: String(source || '界面提示'), page })
  } catch { return null }
}

export function clearErrorLog(storage) {
  try { storage?.removeItem(ERROR_LOG_KEY) } catch { /* ignore */ }
}

export function formatErrorEntry(entry) {
  if (!entry) return ''
  const when = entry.at ? new Date(entry.at).toLocaleString('zh-CN', { hour12: false }) : '时间未知'
  return [
    `[${when}] ${entry.message}${entry.count > 1 ? `（重复 ${entry.count} 次）` : ''}`,
    entry.source ? `来源：${entry.source}` : '',
    entry.page ? `页面：${entry.page}` : '',
    entry.stack ? `堆栈：\n${entry.stack}` : '',
  ].filter(Boolean).join('\n')
}

export function recordCrash(storage, error, now = Date.now(), meta = {}) {
  const message = String(error?.message || error || '未知错误').slice(0, 500)
  const stack = String(error?.stack || '').slice(0, 2000)
  writeJson(storage, LAST_CRASH_KEY, { message, stack, at: now })
  recordError(storage, error, { ...meta, now })
  return { message, stack, at: now }
}

export function lastCrash(storage) {
  const crash = readJson(storage, LAST_CRASH_KEY)
  return crash?.message ? { message: String(crash.message), stack: String(crash.stack || ''), at: Number(crash.at) || 0 } : null
}
