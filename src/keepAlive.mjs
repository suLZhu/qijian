// 保活档 1（常驻前台服务 specialUse 型）的 JS 侧：开关真相在原生
// KeepAliveStore（开机不用 JS 就能按开关恢复），这里只做三件事：
// 算总开关聚合（任一位开着）、把闸门写给原生、把原生状态翻成大白话。
// 状态如实分：开着在跑 / 被系统杀了 / 通知权限没给 / 总开关关着停了，
// 不拿「开关开着」冒充「服务在跑」。进程被杀不假装复活：被杀期间
// 到点仍是现有「点开栖间他就醒」口径，打开栖间原生按开关恢复。
import { Capacitor, registerPlugin } from '@capacitor/core'
import { pulseOwnerFromStorageKey, readPulse } from './autonomyPulse.mjs'

const KeepAlive = registerPlugin('KeepAlive')

export function keepAliveAvailable() {
  return Capacitor.getPlatform() === 'android' && Capacitor.isPluginAvailable('KeepAlive')
}

const fallbackStorage = () => { try { return globalThis.localStorage } catch { return undefined } }

// 总开关聚合：优先按助手名单算（删掉的助手残留 pulse 不算数），
// 名单读不到才扫 pulse 键。任一位开着保活才有意义；两位都关真停。
export function anyMasterEnabled(storage = fallbackStorage()) {
  if (!storage) return false
  let ids = []
  try {
    const raw = storage.getItem('ai-home.assistants')
    const list = raw ? JSON.parse(raw) : null
    if (Array.isArray(list)) ids = list.map(a => a?.id).filter(id => typeof id === 'string' && id)
  } catch { ids = [] }
  if (!ids.length) {
    try {
      for (let i = 0; i < storage.length; i++) {
        const owner = pulseOwnerFromStorageKey(storage.key(i) || '')
        if (owner) ids.push(owner)
      }
    } catch { /* 扫不到就按没开处理，保活停，不误开 */ }
  }
  return ids.some(id => readPulse(id, storage).enabled === true)
}

// 纯状态机（可测）：输入原生状态，输出给设置页看的大白话。
// kind: unavailable | off | master-off | permission-missing |
//       running | start-failed | killed
export function deriveKeepAliveState(status) {
  if (!status || status.available === false)
    return { kind: 'unavailable', message: '保活只在安卓 App 里有，网页版没有这一项。' }
  if (status.enabled !== true)
    return { kind: 'off', message: '保活关着：切后台久了栖间可能被系统杀掉，到点只留一条通知，点开他才醒。' }
  if (status.masterOn !== true)
    return { kind: 'master-off', message: '保活开关开着，但自主生活总开关关着，保活跟着停了。总开关打开它自己恢复，解锁永远不拦。' }
  if (status.running === true && status.notificationsEnabled !== true)
    return { kind: 'permission-missing', running: true, message: '保活在跑，但通知权限没给，常驻那条通知你看不见。给上权限就能在通知栏看到它、也能在那里关掉。' }
  if (status.running === true)
    return { kind: 'running', running: true, message: '保活开着在跑：通知栏常驻一条（可收起），他们到点能醒来找你。不占 WakeLock，耗电很小。' + (status.batteryUnrestricted === false ? '系统电池优化还管着栖间，一加这类杀后台狠的机型可能仍偶尔杀掉它。' : '') }
  if (status.notificationsEnabled !== true)
    return { kind: 'permission-missing', running: false, message: '保活开着但没跑起来，通知权限也没给。先给通知权限，再打开栖间它会自动恢复。' }
  if (status.lastError)
    return { kind: 'start-failed', running: false, message: '保活开着但这次没起来：' + status.lastError }
  return { kind: 'killed', running: false, message: '保活开着，但服务被系统杀了，现在没在跑。打开栖间它会自动恢复；被杀期间到点只留通知，点开他就醒。' }
}

async function call(method, args) {
  if (!keepAliveAvailable()) return { available: false }
  try { return { available: true, ...(await KeepAlive[method](args)) } }
  catch { return { available: false } }
}

export function keepAliveStatus() { return call('status') }

// 设置页改保活开关：连同当前总开关聚合一起写，原生立刻启停。
export function setKeepAliveEnabled(enabled, storage = fallbackStorage()) {
  return call('configure', { enabled: enabled === true, masterOn: anyMasterEnabled(storage) })
}

// 总开关变化/进设置页时对齐：只写总开关聚合这一道闸，不动保活开关本身。
export function syncKeepAliveMaster(storage = fallbackStorage()) {
  return call('configure', { masterOn: anyMasterEnabled(storage) })
}

export function openKeepAliveNotificationSettings() { return call('openNotificationSettings') }
