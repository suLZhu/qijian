// 保活无球版（2026-12-30）：删悬浮小窗整套，常驻服务 + 到点精确
// 闹钟拉起执行。JS 状态机真跑开关组合/快速连拨落定/停机失败/
// 被杀/开机空壳；原生静态核串行化、通知划掉重挂、零悬浮引用
// （本机无 Android SDK，Java 未编译，真机未验）。
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { anyMasterEnabled, deriveKeepAliveState, settleKeepAliveStatus } from '../src/keepAlive.mjs'
import { PULSE_STORAGE_PREFIX } from '../src/autonomyPulse.mjs'

const read = p => readFileSync(new URL('../' + p, import.meta.url), 'utf8')
const strip = code => code.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '')

function fakeStorage(entries) {
  const map = new Map(Object.entries(entries))
  return {
    getItem: k => (map.has(k) ? map.get(k) : null),
    key: i => [...map.keys()][i] ?? null,
    get length() { return map.size },
  }
}
const pulse = enabled => JSON.stringify({ enabled, allowMessages: enabled })
const base = { available: true, android: true, enabled: true, masterOn: true, running: true, uiSeen: true, notificationsEnabled: true, batteryUnrestricted: true, exactAlarm: true }

test('总开关四组合：任一开算开、都关算关、删光助手残留不算', () => {
  const list = JSON.stringify([{ id: 'a' }, { id: 'b' }])
  for (const [a, b, want] of [[true, true, true], [true, false, true], [false, true, true], [false, false, false]]) {
    const s = fakeStorage({ 'ai-home.assistants': list, [PULSE_STORAGE_PREFIX + 'a']: pulse(a), [PULSE_STORAGE_PREFIX + 'b']: pulse(b) })
    assert.equal(anyMasterEnabled(s), want, `${a}/${b}`)
  }
  const empty = fakeStorage({ 'ai-home.assistants': '[]', [PULSE_STORAGE_PREFIX + 'gone']: pulse(true) })
  assert.equal(anyMasterEnabled(empty), false)
  const corrupt = fakeStorage({ 'ai-home.assistants': '{坏', [PULSE_STORAGE_PREFIX + 'a']: pulse(true) })
  assert.equal(anyMasterEnabled(corrupt), true)
})

test('状态机开关组合：文案看实际 running，不撒谎全停/在跑', () => {
  assert.equal(deriveKeepAliveState({ ...base, enabled: false, running: false }).kind, 'off')
  assert.equal(deriveKeepAliveState({ ...base, masterOn: false, running: false }).kind, 'master-off')
  assert.match(deriveKeepAliveState({ ...base, masterOn: false, running: false }).message, /唤醒闹钟也撤了/)
  // P1①：总开关关但服务还在跑，不许报「全停」
  const masterOffRunning = deriveKeepAliveState({ ...base, masterOn: false, running: true })
  assert.equal(masterOffRunning.kind, 'stop-failed')
  assert.match(masterOffRunning.message, /还没停下来，还在跑/)
  assert.doesNotMatch(masterOffRunning.message, /跟着停了/)
  // 保活关但服务还在跑同理；带停机失败账时把账说出来
  const offRunning = deriveKeepAliveState({ ...base, enabled: false, running: true, lastError: '保活没停下来，服务还在跑。再关一次；还不行就把这条发我看。' })
  assert.equal(offRunning.kind, 'stop-failed')
  assert.match(offRunning.message, /没停下来/)
  // 刚拨关的短暂态是 stopping，不误报没停下来
  assert.equal(deriveKeepAliveState({ ...base, enabled: false, running: true, pending: 'stopping' }).kind, 'stopping')
  assert.equal(deriveKeepAliveState({ ...base, masterOn: false, running: true, pending: 'stopping' }).kind, 'stopping')
  // 正在起（UI 短暂态与原生 pendingStart 都算）不误报被杀
  for (const extra of [{ pending: 'starting' }, { pendingStart: true }]) {
    const starting = deriveKeepAliveState({ ...base, running: false, ...extra })
    assert.equal(starting.kind, 'starting')
    assert.doesNotMatch(starting.message, /被系统杀了/)
  }
  assert.equal(deriveKeepAliveState({ ...base, running: false }).kind, 'killed')
  assert.match(deriveKeepAliveState({ ...base, running: false }).message, /到点闹钟会试着拉起他干活/)
  assert.equal(deriveKeepAliveState({ ...base, running: false, lastError: '系统拦下了保活启动，打开栖间会自动再试。' }).kind, 'start-failed')
  const running = deriveKeepAliveState(base)
  assert.equal(running.kind, 'running')
  assert.match(running.message, /没有悬浮窗/)
  assert.match(running.message, /到点闹钟会拉起他干活、干完再睡/)
})

test('状态机：开机空壳不冒充真保活，电池/精确闹钟没放行明示', () => {
  const shell = deriveKeepAliveState({ ...base, uiSeen: false })
  assert.equal(shell.kind, 'running-no-ui')
  assert.match(shell.message, /打开一次栖间/)
  const battery = deriveKeepAliveState({ ...base, batteryUnrestricted: false })
  assert.match(battery.message, /电池优化/)
  assert.match(battery.message, /不用重做/)
  assert.match(battery.message, /不保证永不被杀/)
  const exact = deriveKeepAliveState({ ...base, exactAlarm: false })
  assert.match(exact.message, /精确闹钟权限没给/)
})

test('落定等待：快速连拨/停机失败/保存失败不假装落定', async () => {
  const noSleep = async () => {}
  // 开：等 running
  let calls = 0
  const started = await settleKeepAliveStatus({ ...base, running: false, pendingStart: true },
    async () => (++calls >= 2 ? { ...base, running: true } : { ...base, running: false, pendingStart: true }), noSleep)
  assert.equal(started.running, true)
  // 关：等停下
  const stopped = await settleKeepAliveStatus({ ...base, enabled: false, running: true },
    async () => ({ ...base, enabled: false, running: false }), noSleep)
  assert.equal(stopped.running, false)
  // 停不下来：等满仍 running，如实回 stop-failed 快照
  const stuck = await settleKeepAliveStatus({ ...base, enabled: false, running: true },
    async () => ({ ...base, enabled: false, running: true, lastError: '保活没停下来，服务还在跑。' }), noSleep)
  assert.equal(deriveKeepAliveState(stuck).kind, 'stop-failed')
  // 启动失败账在且无在途启动：不空等
  const failed = await settleKeepAliveStatus({ ...base, running: false, lastError: '系统拦下了' },
    async () => { throw new Error('不该再查') }, noSleep)
  assert.equal(failed.lastError, '系统拦下了')
  // commit 没落盘：立刻回，JS 明示保存失败
  const unsaved = await settleKeepAliveStatus({ ...base, saved: false },
    async () => { throw new Error('不该再查') }, noSleep)
  assert.equal(unsaved.saved, false)
})

test('悬浮小窗整套删除：保活相关代码零引用', () => {
  const files = [
    'src/keepAlive.mjs', 'src/keepAlive.d.mts', 'src/PulseControls.tsx',
    'android/app/src/main/java/com/sulzhu/aihome/KeepAliveService.java',
    'android/app/src/main/java/com/sulzhu/aihome/KeepAlivePlugin.java',
    'android/app/src/main/java/com/sulzhu/aihome/KeepAliveReceiver.java',
  ]
  for (const f of files) {
    const code = strip(read(f))
    assert.doesNotMatch(code, /overlay|Overlay|TYPE_APPLICATION_OVERLAY|WindowManager|canDrawOverlays/, f)
  }
  // Store 只剩存量键清理名单，不再有小窗闸门/位置读写
  const store = strip(read('android/app/src/main/java/com/sulzhu/aihome/KeepAliveStore.java'))
  assert.doesNotMatch(store, /overlayEnabled|overlayX\(|overlayY\(|saveOverlayPosition/)
  assert.match(store, /LEGACY_OVERLAY_KEYS/)
  // SYSTEM_ALERT_WINDOW 保留给通话/生成小窗，清单注释写明保活不用
  const manifest = read('android/app/src/main/AndroidManifest.xml')
  assert.match(manifest, /SYSTEM_ALERT_WINDOW/)
  assert.match(manifest, /保活无球版不用它/)
  assert.match(read('android/app/src/main/java/com/sulzhu/aihome/PhoneCallService.java'), /TYPE_APPLICATION_OVERLAY/)
})

test('原生串行化：同锁+代次+在途启动不取消+失败账不清', () => {
  const store = strip(read('android/app/src/main/java/com/sulzhu/aihome/KeepAliveStore.java'))
  assert.match(store, /static final Object LOCK/)
  assert.match(store, /synchronized \(LOCK\)/)
  assert.match(store, /generation\+\+/)
  assert.match(store, /EXTRA_GENERATION, gen/)
  // commit 返回值检查
  assert.match(store, /boolean saved = edit\.commit\(\)/)
  // 投递启动/拨开关不清失败账：applyLocked 与 disable 里无 clearError
  const applyBody = store.slice(store.indexOf('private static void applyLocked'))
  assert.doesNotMatch(applyBody, /clearError/)
  const disableBody = store.slice(store.indexOf('disableFromNotification'), store.indexOf('recordError'))
  assert.doesNotMatch(disableBody, /clearError|remove\(K_LAST_ERROR\)/)
  // 总开关真关撤闹钟保留条目；恢复重挂
  assert.match(store, /cancelAlarmOnly/)
  assert.match(store, /AutonomyWakeStore\.rearm/)
  const service = strip(read('android/app/src/main/java/com/sulzhu/aihome/KeepAliveService.java'))
  assert.match(service, /synchronized \(KeepAliveStore\.LOCK\)/)
  assert.match(service, /pendingGeneration/)
  // 在途启动没送达不在 stopNow 里取消，等送达先升前台再停
  assert.match(service, /if \(!running && pendingGeneration != 0L\) return false/)
  // 过期代次只停自己
  assert.match(service, /generation != KeepAliveStore\.generation\(\)/)
  assert.match(service, /stopSelf\(startId\)/)
  // 停机失败记账保留 running；失败账只在升前台成功后清
  assert.match(service, /保活没停下来，服务还在跑/)
  const onStart = service.slice(service.indexOf('public int onStartCommand'))
  assert.ok(onStart.indexOf('promoteToForeground()') < onStart.indexOf('clearError'))
  // 耗电克制：无 WakeLock、无轮询
  assert.doesNotMatch(service, /WakeLock|PARTIAL_WAKE_LOCK|Handler|postDelayed|Animator/)
})

test('通知划掉重挂：deleteIntent 广播，闸门开着才重发', () => {
  const service = strip(read('android/app/src/main/java/com/sulzhu/aihome/KeepAliveService.java'))
  assert.match(service, /setDeleteIntent\(deleteTap\)/)
  assert.match(service, /ACTION_REASSERT/)
  assert.match(service, /repostNotification/)
  assert.match(service, /if \(!running \|\| !KeepAliveStore\.desired\(context\)\) return/)
  const receiver = read('android/app/src/main/java/com/sulzhu/aihome/KeepAliveReceiver.java')
  assert.match(receiver, /ACTION_REASSERT/)
  assert.match(receiver, /BOOT_COMPLETED/)
  assert.match(receiver, /MY_PACKAGE_REPLACED/)
})

test('到点拉起执行：复用精确闹钟路径，保活开才无头拉起，失败留通知', () => {
  const wake = strip(read('android/app/src/main/java/com/sulzhu/aihome/AutonomyWakeService.java'))
  assert.match(wake, /KeepAliveStore\.apply\(this\)/)
  assert.match(wake, /beginAutonomyWake\(\)/)
  assert.match(wake, /!pagePresent && KeepAliveStore\.desired\(this\)/)
  assert.match(wake, /autonomyWakeHeadless/)
  assert.match(wake, /postFallbackNotification/)
  const main = strip(read('android/app/src/main/java/com/sulzhu/aihome/MainActivity.java'))
  assert.match(main, /moveTaskToBack\(true\)/)
  assert.match(main, /consumeAutonomyWake/)
  assert.match(main, /pendingAutonomyWakeToken\(\)/)
  const app = read('src/App.tsx')
  assert.match(app, /consumeAutonomyWake/)
  // 总开关关：闹钟重排被拦、唤醒不启动（条目保留）
  const wakeStore = strip(read('android/app/src/main/java/com/sulzhu/aihome/AutonomyWakeStore.java'))
  assert.match(wakeStore, /masterKnown\(c\) && !KeepAliveStore\.masterOn\(c\)/)
  assert.match(wakeStore, /cancelAlarmOnly/)
  const wakeReceiver = strip(read('android/app/src/main/java/com/sulzhu/aihome/AutonomyWakeReceiver.java'))
  assert.match(wakeReceiver, /masterKnown/)
})

test('JS 接线：全局总开关对齐、失败进诊断含 stop-failed、电池按钮', () => {
  const app = read('src/App.tsx')
  assert.match(app, /syncKeepAliveMaster/)
  const controls = read('src/PulseControls.tsx')
  assert.match(controls, /recordUserNotice\(state\.message,'保活状态'\)/)
  assert.match(controls, /'stop-failed'/)
  assert.match(controls, /去看电池优化设置/)
  assert.match(controls, /status\.saved===false/)
  assert.doesNotMatch(controls, /悬浮小窗/)
  const plugin = strip(read('android/app/src/main/java/com/sulzhu/aihome/KeepAlivePlugin.java'))
  assert.match(plugin, /openBatterySettings/)
  assert.match(plugin, /"saved", saved/)
  assert.match(plugin, /"pendingStart"/)
  assert.match(plugin, /"exactAlarm"/)
})
