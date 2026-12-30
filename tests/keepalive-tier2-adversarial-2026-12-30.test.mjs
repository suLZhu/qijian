// 保活档 2 对抗查（2026-12-30）：常驻服务 + 悬浮小窗。
// JS 状态机真跑四组合与悬浮组合；原生静态核全路径口径
// （本机无 Android SDK，Java 未编译，真机未验）。
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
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
const base = { available: true, android: true, enabled: true, masterOn: true, running: true, uiSeen: true, notificationsEnabled: true, batteryUnrestricted: true, overlayEnabled: true, overlayPermission: true, overlayShowing: true }

test('总开关四组合：任一开算开、都关算关、删光助手残留不算', () => {
  const list = JSON.stringify([{ id: 'a' }, { id: 'b' }])
  for (const [a, b, want] of [[true, true, true], [true, false, true], [false, true, true], [false, false, false]]) {
    const s = fakeStorage({ 'ai-home.assistants': list, [PULSE_STORAGE_PREFIX + 'a']: pulse(a), [PULSE_STORAGE_PREFIX + 'b']: pulse(b) })
    assert.equal(anyMasterEnabled(s), want, `${a}/${b}`)
  }
  // 名单空数组 = 一位都没有，删掉的助手残留 pulse 开着也不许算
  const empty = fakeStorage({ 'ai-home.assistants': '[]', [PULSE_STORAGE_PREFIX + 'gone']: pulse(true) })
  assert.equal(anyMasterEnabled(empty), false)
  // 名单读坏才扫键兜底
  const corrupt = fakeStorage({ 'ai-home.assistants': '{坏', [PULSE_STORAGE_PREFIX + 'a']: pulse(true) })
  assert.equal(anyMasterEnabled(corrupt), true)
})

test('状态机：开关/总开关/短暂态不误报被杀', () => {
  assert.equal(deriveKeepAliveState({ ...base, enabled: false, running: false }).kind, 'off')
  assert.equal(deriveKeepAliveState({ ...base, enabled: false, running: true }).kind, 'stopping')
  assert.equal(deriveKeepAliveState({ ...base, masterOn: false, running: false }).kind, 'master-off')
  const starting = deriveKeepAliveState({ ...base, running: false, pending: 'starting' })
  assert.equal(starting.kind, 'starting')
  assert.doesNotMatch(starting.message, /被系统杀了/)
  assert.equal(deriveKeepAliveState({ ...base, pending: 'stopping' }).kind, 'stopping')
  assert.equal(deriveKeepAliveState({ ...base, running: false }).kind, 'killed')
  assert.equal(deriveKeepAliveState({ ...base, running: false, lastError: '系统拦下了保活启动，打开栖间会自动再试。' }).kind, 'start-failed')
})

test('状态机：开机空壳服务不冒充真保活', () => {
  const s = deriveKeepAliveState({ ...base, uiSeen: false })
  assert.equal(s.kind, 'running-no-ui')
  assert.match(s.message, /打开一次栖间/)
  assert.doesNotMatch(s.message, /到点能醒来找你/)
})

test('状态机：悬浮权限没给降档1明示、给了没挂上明示、单独关不报', () => {
  const noPerm = deriveKeepAliveState({ ...base, overlayPermission: false, overlayShowing: false })
  assert.equal(noPerm.kind, 'running')
  assert.match(noPerm.message, /只有常驻服务（档 1）/)
  assert.match(noPerm.message, /不反复催/)
  const notShowing = deriveKeepAliveState({ ...base, overlayShowing: false })
  assert.match(notShowing.message, /小窗没挂上/)
  const showing = deriveKeepAliveState(base)
  assert.match(showing.message, /悬浮小窗挂着/)
  const overlayOff = deriveKeepAliveState({ ...base, overlayEnabled: false, overlayPermission: false, overlayShowing: false })
  assert.doesNotMatch(overlayOff.message, /悬浮/)
  // 组合状态不互相遮：通知看不见 + 悬浮没权限两句都在
  const both = deriveKeepAliveState({ ...base, notificationsEnabled: false, overlayPermission: false, overlayShowing: false })
  assert.equal(both.kind, 'permission-missing')
  assert.match(both.message, /通知/)
  assert.match(both.message, /档 1/)
})

test('状态机：安卓桥没响应与网页版分开说', () => {
  assert.match(deriveKeepAliveState({ available: false, android: true }).message, /原生桥没响应/)
  assert.match(deriveKeepAliveState({ available: false, android: false }).message, /网页版/)
})

test('落定等待：该跑等 running、该停等停、失败不空等', async () => {
  const noSleep = async () => {}
  let calls = 0
  const settled = await settleKeepAliveStatus(
    { ...base, running: false },
    async () => (++calls >= 2 ? { ...base, running: true } : { ...base, running: false }),
    noSleep)
  assert.equal(settled.running, true)
  const failed = await settleKeepAliveStatus(
    { ...base, running: false, lastError: '系统拦下了' },
    async () => { throw new Error('不该再查') },
    noSleep)
  assert.equal(failed.lastError, '系统拦下了')
  const stopped = await settleKeepAliveStatus(
    { ...base, enabled: false, running: true },
    async () => ({ ...base, enabled: false, running: false }),
    noSleep)
  assert.equal(stopped.running, false)
})

test('原生：三闸真相、commit 落盘、失败记账、运行中重挂', () => {
  const store = read('android/app/src/main/java/com/sulzhu/aihome/KeepAliveStore.java')
  assert.match(store, /enabled\(c\) && masterOn\(c\)/)
  assert.match(store, /K_OVERLAY/)
  assert.match(store, /edit\.commit\(\)/)
  assert.match(store, /recordError/)
  assert.match(store, /reassert/)
  assert.match(store, /clearError/)
  const service = read('android/app/src/main/java/com/sulzhu/aihome/KeepAliveService.java')
  const code = strip(service)
  assert.match(code, /recordError\(this, "系统没让保活升到前台/)
  assert.match(code, /markUiSeen|uiSeen/)
  assert.match(code, /static void reassert/)
  // 耗电克制：无 WakeLock、无 Handler 轮询、无动画
  assert.doesNotMatch(code, /WakeLock|PARTIAL_WAKE_LOCK|acquire\(|Handler|postDelayed|Animator|Animation/)
})

test('原生悬浮窗：权限闸、静态小窗、拖动记位、点开进栖间、停时摘窗', () => {
  const service = strip(read('android/app/src/main/java/com/sulzhu/aihome/KeepAliveService.java'))
  assert.match(service, /Settings\.canDrawOverlays/)
  assert.match(service, /overlayEnabled\(this\)/)
  assert.match(service, /TYPE_APPLICATION_OVERLAY/)
  assert.match(service, /FLAG_NOT_FOCUSABLE/)
  assert.match(service, /saveOverlayPosition/)
  assert.match(service, /removeOverlay\(\)/)
  // stopAfterPromoting 与 onDestroy 都摘窗
  assert.ok((service.match(/removeOverlay\(\)/g) || []).length >= 4)
  const plugin = read('android/app/src/main/java/com/sulzhu/aihome/KeepAlivePlugin.java')
  assert.match(plugin, /ACTION_MANAGE_OVERLAY_PERMISSION/)
  assert.match(plugin, /overlayPermission/)
  assert.match(plugin, /overlayShowing/)
  assert.match(plugin, /"opened"/)
  // 渠道收到 MIN 同没权限明示
  assert.match(plugin, /IMPORTANCE_MIN/)
  const manifest = read('android/app/src/main/AndroidManifest.xml')
  assert.match(manifest, /SYSTEM_ALERT_WINDOW/)
  assert.match(manifest, /foregroundServiceType="specialUse"/)
})

test('JS 接线：全局总开关对齐、初始失败进诊断、悬浮单独开关与权限按钮', () => {
  const app = read('src/App.tsx')
  assert.match(app, /syncKeepAliveMaster/)
  assert.match(app, /keepAliveAssistantIds/)
  const controls = read('src/PulseControls.tsx')
  assert.match(controls, /recordUserNotice\(state\.message,'保活状态'\)/)
  assert.match(controls, /悬浮小窗（关了只留常驻服务）/)
  assert.match(controls, /去开悬浮小窗权限/)
  assert.match(controls, /pending:on\?'starting':'stopping'/)
  const main = read('android/app/src/main/java/com/sulzhu/aihome/MainActivity.java')
  assert.match(main, /KeepAliveService\.markUiSeen\(\);\s*\n\s*KeepAliveStore\.apply\(this\);/)
})
