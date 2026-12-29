// 主线程让行工具：长任务分片、真 idle 等待、交互感知。
// 后台维护（备份/预载/扫描）只在用户没在操作时跑，交互一来就让行。
let lastInteractionAt = Date.now()
let listening = false
export function noteInteraction() { lastInteractionAt = Date.now() }
export function msSinceInteraction() { return lastInteractionAt ? Date.now() - lastInteractionAt : Infinity }
export function watchInteractions() {
  if (listening || typeof document === 'undefined') return
  listening = true
  for (const type of ['pointerdown','click', 'keydown','input','compositionupdate','touchstart', 'wheel'])
    document.addEventListener(type, noteInteraction, { passive: true, capture: true })
  // 恢复前台本身就是交互：后台经过的安静时间不能授权一回来就扫大库。
  document.addEventListener('visibilitychange', () => { if (!document.hidden) noteInteraction() }, { capture:true })
  globalThis.window?.addEventListener?.('focus', noteInteraction, { passive:true })
}
watchInteractions()
export const yieldToMain = () => new Promise(resolve => {
  if (typeof globalThis.scheduler?.yield === 'function') globalThis.scheduler.yield().then(resolve, resolve)
  else setTimeout(resolve, 0)
})
// 等到真 idle 且距上次交互至少 quietMs；无 requestIdleCallback 时退化为定时检查。
// 不设强制超时：用户一直在操作就一直等（下次启动/下个周期还会再试）。
export async function waitForQuietIdle({ quietMs = 4000, pollMs = 1500, signal, foregroundOnly = false } = {}) {
  watchInteractions()
  for (;;) {
    if (signal?.aborted) return false
    if (typeof document !== 'undefined' && document.hidden) return !foregroundOnly
    const quietFor = msSinceInteraction()
    if (quietFor >= quietMs) {
      if (typeof window !== 'undefined' && typeof window.requestIdleCallback === 'function') {
        const idle = await new Promise(resolve => {
          const win = window
          let timer
          const id = win.requestIdleCallback(deadline => { clearTimeout(timer); resolve(!deadline?.didTimeout) }, { timeout: 2000 })
          timer = setTimeout(() => { win.cancelIdleCallback?.(id); resolve(false) }, 2100)
        })
        if (signal?.aborted || (foregroundOnly && typeof document !== 'undefined' && document.hidden)) return false
        if (idle && msSinceInteraction() >= quietMs) return true
      } else return true
    }
    await new Promise(resolve => setTimeout(resolve, Math.min(pollMs, Math.max(200, quietMs - quietFor))))
  }
}
