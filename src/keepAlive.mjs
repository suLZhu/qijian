// 保活无球版（常驻前台服务 specialUse 型 + 到点精确闹钟拉起执行）
// 的 JS 侧：开关真相在原生 KeepAliveStore（开机不用 JS 就能按开关
// 恢复），这里只做三件事：算总开关聚合（任一位开着）、把闸门写给
// 原生、把原生状态翻成大白话。没有悬浮小窗、没有任何悬浮层。
// 状态如实分：开着在跑 / 正在起 / 正在停 / 没停下来还在跑 /
// 服务起来了但页面还没打开过 / 被系统杀了 / 通知看不见 /
// 总开关关着停了。不拿「开关开着」冒充「服务在跑」，不拿
// 「开关关了」冒充「服务已停」——文案看实际 running 说话。
// 进程被杀不假装复活：到点精确闹钟拉起进程执行（工作流/随机醒/
// 查岗/追问同一条 AutonomyWake 路径），拉不起留通知点开补跑。
import { Capacitor, registerPlugin } from '@capacitor/core'
import { pulseOwnerFromStorageKey, readPulse } from './autonomyPulse.mjs'

const KeepAlive = registerPlugin('KeepAlive')

export function keepAliveAvailable() {
  return Capacitor.getPlatform() === 'android' && Capacitor.isPluginAvailable('KeepAlive')
}

const fallbackStorage = () => { try { return globalThis.localStorage } catch { return undefined } }

// 总开关聚合：优先按助手名单算（删掉的助手残留 pulse 不算数；名单是
// 空数组就是一位都没有，同样不许扫残留键），名单缺失/读坏才扫 pulse 键。
// 任一位开着保活才有意义；两位都关真停。
export function anyMasterEnabled(storage = fallbackStorage()) {
  if (!storage) return false
  let ids = null
  try {
    const raw = storage.getItem('ai-home.assistants')
    const list = raw ? JSON.parse(raw) : null
    if (Array.isArray(list)) ids = list.map(a => a?.id).filter(id => typeof id === 'string' && id)
  } catch { ids = null }
  if (!ids) {
    ids = []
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
// kind: unavailable | off | master-off | starting | stopping |
//       stop-failed | permission-missing | running | running-no-ui |
//       start-failed | killed
// pending='starting'/'stopping' 是开关刚拨、原生还没落定的短暂态，
// 不许把这一下误报成「被杀了」或「没停下来」；落定后还不一致
// 就如实报 stop-failed / start-failed，不撒谎说全停/在跑。
export function deriveKeepAliveState(status) {
  if (!status || status.available === false)
    return { kind: 'unavailable', message: status?.android
      ? '保活的原生桥没响应，开关现在拨不动。请重试；还不行就把这条发我看（已记进诊断）。'
      : '保活只在安卓 App 里有，网页版没有这一项。' }
  const desired = status.enabled === true && status.masterOn === true
  // 开关/总开关已关但服务实际还在跑：先看实际 running，不许报全停。
  if (status.running === true && !desired) {
    if (status.pending === 'stopping')
      return { kind: 'stopping', running: true, message: '正在关保活：常驻服务停下，到点拉起执行撤掉。' }
    const why = status.enabled !== true ? '保活开关关了' : '自主生活总开关关了'
    return { kind: 'stop-failed', running: true, message: why + '，但保活服务还没停下来，还在跑（通知栏那条也在）。' + (String(status.lastError || '').includes('没停下来') ? status.lastError : '再关一次试试；还停不下来就把这条发我看（已记进诊断）。') }
  }
  if (status.enabled !== true)
    return { kind: 'off', running: false, message: '保活关着：常驻服务停了，到点不再拉起他干活，只留一条通知，点开他才醒。切后台久了栖间可能被系统杀掉。不想他耗电就关着。' }
  if (status.masterOn !== true)
    return { kind: 'master-off', running: false, message: '保活开关开着，但自主生活总开关关着，保活跟着停了，唤醒闹钟也撤了。总开关打开它自己恢复，解锁永远不拦。' }
  if (status.running !== true && (status.pending === 'starting' || status.pendingStart === true))
    return { kind: 'starting', running: false, message: '保活正在起来：常驻服务马上挂上。' }
  if (status.running === true && status.notificationsEnabled !== true)
    return { kind: 'permission-missing', running: true, message: '保活在跑，但通知权限没给或通知被系统收到最下面，常驻那条你看不见。给上权限就能在通知栏看到它、也能在那里关掉。' }
  if (status.running === true && status.uiSeen === false)
    return { kind: 'running-no-ui', running: true, message: '保活服务起来了（多半是开机或更新后自己恢复的），但栖间页面还没打开过，他们还醒不来。打开一次栖间，之后切后台才真保活。' }
  if (status.running === true)
    return { kind: 'running', running: true, message: '保活开着在跑：通知栏常驻一条（可收起），没有悬浮窗。他们到点能醒来找你；万一进程被杀，到点闹钟会拉起他干活、干完再睡。不占 WakeLock、不轮询，耗电很小；不想耗电随时在通知栏或这里关掉。'
      + (status.batteryUnrestricted === false ? '系统电池优化还管着栖间，一加这类杀后台狠的机型可能仍偶尔杀掉它；已设过的后台设置不用重做，放行电池优化只是少被杀一点，不保证永不被杀。' : '')
      + (status.exactAlarm === false ? '精确闹钟权限没给，到点可能延迟或只留通知；给上后到点才准时拉起。' : '') }
  if (status.notificationsEnabled !== true)
    return { kind: 'permission-missing', running: false, message: '保活开着但没跑起来，通知也看不见。先给通知权限，再打开栖间它会自动恢复。' }
  if (status.lastError)
    return { kind: 'start-failed', running: false, message: '保活开着但这次没起来：' + status.lastError }
  return { kind: 'killed', running: false, message: '保活开着，但服务被系统杀了，现在没在跑。打开栖间它会自动恢复；到点闹钟会试着拉起他干活，拉不起只留通知，点开他就醒。' }
}

async function call(method, args) {
  const android = Capacitor.getPlatform() === 'android'
  if (!keepAliveAvailable()) return { available: false, android }
  try { return { available: true, android, ...(await KeepAlive[method](args)) } }
  catch { return { available: false, android } }
}

export function keepAliveStatus() { return call('status') }

// 开关刚拨时原生启停是异步的（startForegroundService 只投递）：
// configure 回来的快照 running 多半还是旧值，直接显示会误报「被杀」。
// 等它落定再回：该跑等 running、该停等 !running，最多等约 1.2 秒，
// 还没落定就如实回当前快照（derive 据此报 stop-failed/start-failed，
// 不假装落定了）。保存失败/启动失败账在就不空等。
export async function settleKeepAliveStatus(status, fetchStatus = keepAliveStatus,
  sleep = ms => new Promise(r => setTimeout(r, ms))) {
  let current = status
  for (let i = 0; i < 4; i++) {
    if (!current || current.available === false) return current
    if (current.saved === false) return current
    const desired = current.enabled === true && current.masterOn === true
    if (desired === (current.running === true)) return current
    if (desired && current.lastError && current.pendingStart !== true) return current
    await sleep(300)
    current = await fetchStatus()
  }
  return current
}

async function configureSettled(args) {
  return settleKeepAliveStatus(await call('configure', args))
}

// 设置页改保活开关：连同当前总开关聚合一起写，原生立刻启停。
export function setKeepAliveEnabled(enabled, storage = fallbackStorage()) {
  return configureSettled({ enabled: enabled === true, masterOn: anyMasterEnabled(storage) })
}

// 总开关变化/进设置页/App 启动时对齐：只写总开关聚合这一道闸，
// 不动保活开关本身。
export function syncKeepAliveMaster(storage = fallbackStorage()) {
  return configureSettled({ masterOn: anyMasterEnabled(storage) })
}

export function openKeepAliveNotificationSettings() { return call('openNotificationSettings') }
export function openKeepAliveBatterySettings() { return call('openBatterySettings') }
