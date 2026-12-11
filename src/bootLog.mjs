// 启动分段埋点：定位卡死发生在「读 IndexedDB」还是「读完后的界面初始化」。
// 只打阶段名和耗时，不打任何聊天内容；logcat / DevTools 里搜 [QJBoot]，
// 最后一条就是卡住的位置。
// 大聊天模式下还把最后阶段直接画在屏幕左下角（主线程卡死时画面停在
// 最后完成的阶段），没有电脑抓日志时截图即可定位；启动完成后自动消失。
const startedAt = typeof performance !== 'undefined' ? performance.now() : Date.now()
let overlay = null
let tickTimer = null
function showStage(line) {
  try {
    if (typeof document === 'undefined' || !document.body) return
    // 诊断层默认关闭（5.45 已确认修复）；需要时在 localStorage 置 ai-home.bootDiag=1 再打开。
    if (localStorage.getItem('ai-home.bootDiag') !== '1') return
    if (!overlay) {
      overlay = document.createElement('div')
      overlay.id = 'qj-boot-stage'
      overlay.style.cssText = 'position:fixed;left:8px;bottom:8px;z-index:2147483647;pointer-events:none;'
        + 'font:11px/1.5 monospace;color:#fff;background:rgba(0,0,0,.55);border-radius:6px;padding:4px 8px;max-width:90vw'
      document.body.appendChild(overlay)
      let ticks = 0
      tickTimer = setInterval(() => {
        ticks++
        if (overlay) overlay.dataset.tick = String(ticks)
        render()
      }, 1000)
    }
    overlay.dataset.line = line
    render()
  } catch { /* 诊断层失败不能影响启动 */ }
}
function render() {
  if (!overlay) return
  overlay.textContent = (overlay.dataset.line || '') + ' · 心跳 ' + (overlay.dataset.tick || '0') + 's'
}
function hideStage(delayMs) {
  try {
    setTimeout(() => {
      if (tickTimer) clearInterval(tickTimer)
      tickTimer = null
      overlay?.remove()
      overlay = null
    }, delayMs)
  } catch { /* 忽略 */ }
}
export function bootLog(stage, extra = '') {
  const now = typeof performance !== 'undefined' ? performance.now() : Date.now()
  const line = `[QJBoot] ${stage} +${Math.round(now - startedAt)}ms${extra ? ' ' + extra : ''}`
  try { console.info(line) } catch { /* 日志失败不能影响启动 */ }
  try {
    const g = globalThis
    g.__qjBoot = g.__qjBoot || []
    g.__qjBoot.push(line)
    if (g.__qjBoot.length > 80) g.__qjBoot.shift()
  } catch { /* 忽略 */ }
  showStage(line)
  // 诊断层留到进聊天之后再撤：卡点可能在点卡片时，太早消失就拍不到。
  // apply-snapshot 后先给一个 5 分钟兜底，进聊天渲染完 30 秒后撤掉。
  if (stage === 'apply-snapshot' && !overlay?.dataset.chatSeen) hideStage(300000)
  if (stage === 'chat-first-render') { if (overlay) overlay.dataset.chatSeen = '1'; hideStage(30000) }
}
