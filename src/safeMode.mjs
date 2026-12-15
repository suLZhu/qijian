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

export function recordCrash(storage, error, now = Date.now()) {
  const message = String(error?.message || error || '未知错误').slice(0, 500)
  const stack = String(error?.stack || '').slice(0, 2000)
  writeJson(storage, LAST_CRASH_KEY, { message, stack, at: now })
  return { message, stack, at: now }
}

export function lastCrash(storage) {
  const crash = readJson(storage, LAST_CRASH_KEY)
  return crash?.message ? { message: String(crash.message), stack: String(crash.stack || ''), at: Number(crash.at) || 0 } : null
}
