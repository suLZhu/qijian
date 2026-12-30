// 保活档 1 + 系统备份排除（2026-12-30 设置主题块工人B）。
// JS 侧真测状态机与总开关聚合；原生侧静态核清单/规则/服务口径
// （本机无 Android SDK，Java 未编译，真机未验）。
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { anyMasterEnabled, deriveKeepAliveState } from '../src/keepAlive.mjs'
import { PULSE_STORAGE_PREFIX } from '../src/autonomyPulse.mjs'

const read = p => readFileSync(new URL('../' + p, import.meta.url), 'utf8')

function fakeStorage(entries) {
  const map = new Map(Object.entries(entries))
  return {
    getItem: k => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => map.set(k, String(v)),
    removeItem: k => map.delete(k),
    key: i => [...map.keys()][i] ?? null,
    get length() { return map.size },
  }
}
const pulse = enabled => JSON.stringify({ enabled, allowMessages: enabled })

test('总开关聚合：任一位开着算开，两位都关算关', () => {
  const assistants = JSON.stringify([{ id: 'a' }, { id: 'b' }])
  const both = fakeStorage({ 'ai-home.assistants': assistants, [PULSE_STORAGE_PREFIX + 'a']: pulse(false), [PULSE_STORAGE_PREFIX + 'b']: pulse(true) })
  assert.equal(anyMasterEnabled(both), true)
  const none = fakeStorage({ 'ai-home.assistants': assistants, [PULSE_STORAGE_PREFIX + 'a']: pulse(false), [PULSE_STORAGE_PREFIX + 'b']: pulse(false) })
  assert.equal(anyMasterEnabled(none), false)
})

test('总开关聚合：删掉的助手残留 pulse 不算数，名单读不到才扫键', () => {
  const stale = fakeStorage({ 'ai-home.assistants': JSON.stringify([{ id: 'a' }]), [PULSE_STORAGE_PREFIX + 'a']: pulse(false), [PULSE_STORAGE_PREFIX + 'gone']: pulse(true) })
  assert.equal(anyMasterEnabled(stale), false)
  const noList = fakeStorage({ [PULSE_STORAGE_PREFIX + 'a']: pulse(true) })
  assert.equal(anyMasterEnabled(noList), true)
  assert.equal(anyMasterEnabled(fakeStorage({})), false)
  assert.equal(anyMasterEnabled(null), false)
})

test('保活状态机：关/总开关关/在跑/被杀/权限没给/启动被拦分得清', () => {
  assert.equal(deriveKeepAliveState({ available: false }).kind, 'unavailable')
  assert.equal(deriveKeepAliveState({ available: true, enabled: false, masterOn: true, running: false }).kind, 'off')
  assert.equal(deriveKeepAliveState({ available: true, enabled: true, masterOn: false, running: false }).kind, 'master-off')
  const running = deriveKeepAliveState({ available: true, enabled: true, masterOn: true, running: true, notificationsEnabled: true, batteryUnrestricted: true })
  assert.equal(running.kind, 'running')
  assert.match(running.message, /在跑/)
  const killed = deriveKeepAliveState({ available: true, enabled: true, masterOn: true, running: false, notificationsEnabled: true })
  assert.equal(killed.kind, 'killed')
  assert.match(killed.message, /被系统杀了/)
  assert.match(killed.message, /点开他就醒/)
  const noPermRunning = deriveKeepAliveState({ available: true, enabled: true, masterOn: true, running: true, notificationsEnabled: false })
  assert.equal(noPermRunning.kind, 'permission-missing')
  assert.equal(noPermRunning.running, true)
  const noPermStopped = deriveKeepAliveState({ available: true, enabled: true, masterOn: true, running: false, notificationsEnabled: false })
  assert.equal(noPermStopped.kind, 'permission-missing')
  assert.equal(noPermStopped.running, false)
  const failed = deriveKeepAliveState({ available: true, enabled: true, masterOn: true, running: false, notificationsEnabled: true, lastError: '系统拦下了保活启动，打开栖间会自动再试。' })
  assert.equal(failed.kind, 'start-failed')
  assert.match(failed.message, /系统拦下/)
})

test('保活状态机：电池优化还管着时明示一加可能仍杀，不假装根治', () => {
  const s = deriveKeepAliveState({ available: true, enabled: true, masterOn: true, running: true, notificationsEnabled: true, batteryUnrestricted: false })
  assert.match(s.message, /电池优化/)
})

test('清单：specialUse 型+专用权限+用途声明写全，不用 dataSync', () => {
  const manifest = read('android/app/src/main/AndroidManifest.xml')
  assert.match(manifest, /android:name="\.KeepAliveService"[^>]*android:foregroundServiceType="specialUse"/)
  assert.match(manifest, /android\.app\.PROPERTY_SPECIAL_USE_FGS_SUBTYPE/)
  assert.match(manifest, /FOREGROUND_SERVICE_SPECIAL_USE/)
  assert.match(manifest, /android:name="\.KeepAliveReceiver"/)
  const receiver = manifest.slice(manifest.indexOf('.KeepAliveReceiver'), manifest.indexOf('.KeepAliveReceiver') + 500)
  assert.match(receiver, /BOOT_COMPLETED/)
  assert.match(receiver, /MY_PACKAGE_REPLACED/)
})

test('服务口径：不持 WakeLock、不粘性假复活、迟到启动自停、通知可关', () => {
  const service = read('android/app/src/main/java/com/sulzhu/aihome/KeepAliveService.java')
  const code = service.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '')
  assert.doesNotMatch(code, /WakeLock|PARTIAL_WAKE_LOCK|acquire\(/)
  assert.doesNotMatch(service, /START_STICKY(?!_)/)
  assert.match(service, /START_NOT_STICKY/)
  assert.match(service, /FOREGROUND_SERVICE_TYPE_SPECIAL_USE/)
  assert.match(service, /KeepAliveStore\.desired/)
  assert.match(service, /关掉保活/)
  assert.match(service, /IMPORTANCE_LOW/)
  const store = read('android/app/src/main/java/com/sulzhu/aihome/KeepAliveStore.java')
  assert.match(store, /enabled\(c\) && masterOn\(c\)/)
  assert.match(store, /stopNow/)
})

test('备份排除：allowBackup 关 + 两份规则全域排除，云备份与换机迁移都堵', () => {
  const manifest = read('android/app/src/main/AndroidManifest.xml')
  assert.match(manifest, /android:allowBackup="false"/)
  assert.match(manifest, /android:fullBackupContent="@xml\/backup_rules"/)
  assert.match(manifest, /android:dataExtractionRules="@xml\/data_extraction_rules"/)
  const domains = ['root', 'file', 'database', 'sharedpref', 'external']
  const legacy = read('android/app/src/main/res/xml/backup_rules.xml')
  for (const d of domains) assert.match(legacy, new RegExp(`<exclude domain="${d}" path="\\." />`))
  const modern = read('android/app/src/main/res/xml/data_extraction_rules.xml')
  for (const section of ['cloud-backup', 'device-transfer']) {
    const body = modern.slice(modern.indexOf(`<${section}>`), modern.indexOf(`</${section}>`))
    for (const d of domains) assert.match(body, new RegExp(`<exclude domain="${d}" path="\\." />`), `${section} 缺 ${d}`)
  }
})

test('服务时序：每条停机路径先 startForeground 再停，通知关保活走 getForegroundService', () => {
  const service = read('android/app/src/main/java/com/sulzhu/aihome/KeepAliveService.java')
  const code = service.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '')
  // 通知「关掉保活」后台投递走 getForegroundService（API 26+），低版本才退回 getService
  assert.match(code, /SDK_INT >= 26[\s\S]*?PendingIntent\.getForegroundService/)
  // stopAfterPromoting 内顺序：promoteToForeground → stopForeground → stopSelf
  const stopFn = code.slice(code.indexOf('private int stopAfterPromoting'))
  const promoteAt = stopFn.indexOf('promoteToForeground()')
  const stopFgAt = stopFn.indexOf('stopForeground(')
  const stopSelfAt = stopFn.indexOf('stopSelf(startId)')
  assert.ok(promoteAt >= 0 && promoteAt < stopFgAt && stopFgAt < stopSelfAt)
  // onStartCommand 三条停机分支（通知关/迟到启动/升前台抛错）都走 stopAfterPromoting，
  // 不许再出现绕过升前台的直接 stopSelf
  const onStart = code.slice(code.indexOf('public int onStartCommand'))
  assert.equal((onStart.match(/stopAfterPromoting\(startId\)/g) || []).length, 3)
  assert.doesNotMatch(onStart, /stopSelf\(\)/)
  // 只停自己那一份，快速连拨过期启动不误杀新服务
  assert.match(code, /stopSelf\(startId\)/)
})
