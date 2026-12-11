// 启动分段埋点：定位卡死发生在「读 IndexedDB」还是「读完后的界面初始化」。
// 只打阶段名和耗时，不打任何聊天内容；logcat / DevTools 里搜 [QJBoot]，
// 最后一条就是卡住的位置。
const startedAt = typeof performance !== 'undefined' ? performance.now() : Date.now()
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
}
