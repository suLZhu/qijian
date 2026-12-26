// 后台唤醒桥：JS 把下次醒来时间交给原生 AlarmManager 保管。
// App 被杀/锁屏/Doze 时系统准点唤醒短时前台服务，只发通知并轻推 JS，绝不把界面拉到前台。
import { Capacitor, registerPlugin } from '@capacitor/core'

const AutonomyWake = registerPlugin('AutonomyWake')

export function autonomyWakeAvailable() {
  return Capacitor.getPlatform() === 'android' && Capacitor.isPluginAvailable('AutonomyWake')
}

// schedule: [{assistantId, wakeAt, reason}] 取最早一个排精确闹钟，其余原生层保存供开机重排。
export async function scheduleAutonomyWake(entries) {
  if (!autonomyWakeAvailable()) return { scheduled: false, reason: 'unavailable' }
  const clean = (Array.isArray(entries) ? entries : [])
    .filter(e => e && typeof e.assistantId === 'string' && Number.isFinite(e.wakeAt) && e.wakeAt > Date.now())
    .map(e => ({ assistantId: e.assistantId.slice(0, 180), wakeAt: Math.trunc(e.wakeAt), reason: String(e.reason || '').slice(0, 200) }))
    .sort((a, b) => a.wakeAt - b.wakeAt)
  try {
    if (!clean.length) { await AutonomyWake.cancel(); return { scheduled: false, reason: 'empty' } }
    return await AutonomyWake.schedule({ entries: clean })
  } catch { return { scheduled: false, reason: 'error' } }
}

export async function autonomyWakeStatus() {
  if (!autonomyWakeAvailable()) return { available: false }
  try { return { available: true, ...(await AutonomyWake.status()) } } catch { return { available: false } }
}

export async function openExactAlarmSettings() {
  if (!autonomyWakeAvailable()) return false
  try { await AutonomyWake.openExactAlarmSettings(); return true } catch { return false }
}

// JS 回合结束通知原生停服务（复扫 P1）：不再硬撑 40 分钟 WakeLock+
// 通知。token 与轻推一致才停，避免误停后一次唤醒的服务；闸关/无事
// 的 tick 同样 finish，服务立刻释放。长回合靠 renew 续期。
export async function finishAutonomyWake(token) {
  if (!autonomyWakeAvailable() || !token) return false
  try { const r = await AutonomyWake.finishWake({ token }); return !!r?.stopped } catch { return false }
}
export async function renewAutonomyWake(token) {
  if (!autonomyWakeAvailable() || !token) return false
  try { const r = await AutonomyWake.renewWake({ token }); return !!r?.renewed } catch { return false }
}
