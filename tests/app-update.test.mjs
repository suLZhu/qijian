import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { downloadFailureReason, downloadPhase, evaluateUpdate, formatBytes, isDownloadStalled, isOfficialApkUrl, parseReleaseVersion, pickLatestRelease, shouldRetryDownload, UPDATE_MAX_ATTEMPTS, UPDATE_STALL_MS } from '../src/appUpdate.mjs'

const read = p => readFileSync(new URL('../' + p, import.meta.url), 'utf8')
const release = (over = {}) => ({
  tag_name: 'develop-test-abc1234',
  name: '栖间 6.30-test (181) 测试包 abc1234',
  body: 'versionName: 6.30-test\nversionCode: 181\n覆盖安装，不要卸载。',
  published_at: '2026-12-16T06:00:00Z',
  prerelease: true,
  assets: [{
    browser_download_url: 'https://github.com/suLZhu/qijian/releases/download/develop-test-abc1234/app-debug.apk',
    size: 30_000_000,
  }],
  ...over,
})

test('更新版本比较：官方 release 解析 versionCode，新旧判断', () => {
  assert.deepEqual(parseReleaseVersion(release()), { versionCode: 181, versionName: '6.30-test' })
  assert.equal(evaluateUpdate([release()], 180).status, 'available')
  assert.equal(evaluateUpdate([release()], 181).status, 'up-to-date')
  assert.equal(evaluateUpdate([release()], 182).status, 'up-to-date')
  assert.equal(evaluateUpdate([release()], 0).status, 'unknown-current')
  const legacy = release({ name: '栖间新版测试包 abc1234', body: '新版真实功能接入测试包。' })
  assert.equal(evaluateUpdate([legacy], 180).status, 'unknown-version')
  assert.equal(evaluateUpdate([], 180).status, 'none')
})

test('只认官方仓库：外站/别仓/http 的 APK 不算更新', () => {
  assert.equal(isOfficialApkUrl('https://github.com/suLZhu/qijian/releases/download/develop-test-x/app-debug.apk'), true)
  assert.equal(isOfficialApkUrl('https://github.com/evil/qijian/releases/download/develop-test-x/app-debug.apk'), false)
  assert.equal(isOfficialApkUrl('http://github.com/suLZhu/qijian/releases/download/develop-test-x/app-debug.apk'), false)
  assert.equal(isOfficialApkUrl('https://example.com/app.apk'), false)
  const evil = release({ assets: [{ browser_download_url: 'https://example.com/app.apk', size: 1 }] })
  assert.equal(pickLatestRelease([evil]), null)
  const notTest = release({ tag_name: 'v1.0' })
  assert.equal(pickLatestRelease([notTest]), null)
  const newer = release({ tag_name: 'develop-test-def5678', published_at: '2026-12-17T06:00:00Z' })
  assert.equal(pickLatestRelease([release(), newer]).tag, 'develop-test-def5678')
})

test('原生桥与 CI 接线：versionCode 暴露、官方校验、安装权限、进度、release 带版本号', () => {
  const java = read('android/app/src/main/java/com/sulzhu/aihome/SystemBridge.java')
  assert.match(java, /public int appVersionCode\(\)/)
  assert.match(java, /installAppUpdate/)
  assert.match(java, /https:\/\/github\.com\/suLZhu\/qijian\/releases\/download\//)
  assert.match(java, /canRequestPackageInstalls/)
  assert.match(java, /ACTION_MANAGE_UNKNOWN_APP_SOURCES/)
  assert.match(java, /__aihomeUpdateProgress/)
  assert.match(read('android/app/src/main/AndroidManifest.xml'), /REQUEST_INSTALL_PACKAGES/)
  const ci = read('.github/workflows/build-qijian-debug.yml')
  assert.match(ci, /versionCode: \$\{VERSION_CODE\}/)
  assert.match(ci, /versionName: \$\{VERSION_NAME\}/)
  const app = read('src/App.tsx')
  assert.match(app, /OFFICIAL_RELEASES_API/)
  assert.match(app, /高级更新配置/)
  assert.match(app, /update-progress/)
})

test('195 下载进度真实上报：总量未知也报字节，不假卡 0%', () => {
  // GitHub 跳转后 DownloadManager 先给 total=-1：百分比未知但已下载字节要显示
  assert.deepEqual(downloadPhase({ status: 2, done: 3 * 1024 * 1024, total: -1 }),
    { phase: 'downloading', percent: -1, detail: '已下载 3.0 MB' })
  assert.deepEqual(downloadPhase({ status: 2, done: 15 * 1024 * 1024, total: 30 * 1024 * 1024 }),
    { phase: 'downloading', percent: 50, detail: '15.0 MB / 30.0 MB' })
  assert.equal(downloadPhase({ status: 1, done: 0, total: -1 }).phase, 'waiting')
  assert.equal(downloadPhase({ status: 8, done: 30, total: 30 }).phase, 'installing')
  assert.equal(formatBytes(512), '1 KB')
})

test('195 下载失败/暂停原因说人话，带代码可复制', () => {
  const failed = downloadPhase({ status: 16, done: 0, total: -1, reason: 1002 })
  assert.equal(failed.phase, 'failed')
  assert.match(failed.error, /网络连接中断/)
  assert.match(failed.error, /1002/)
  assert.match(downloadFailureReason(1006), /存储空间不足/)
  assert.match(downloadFailureReason(9999), /代码 9999/)
  const paused = downloadPhase({ status: 4, done: 1024, total: -1, reason: 2 })
  assert.equal(paused.phase, 'paused')
  assert.match(paused.error, /等待可用网络/)
})

test('195 卡住判定与自动重试：45 秒字节没涨算卡住，最多 3 次', () => {
  const t0 = 1_000_000
  assert.equal(isDownloadStalled({ done: 100, lastDone: 100, lastProgressAt: t0, now: t0 + UPDATE_STALL_MS - 1 }), false)
  assert.equal(isDownloadStalled({ done: 100, lastDone: 100, lastProgressAt: t0, now: t0 + UPDATE_STALL_MS }), true)
  // 字节还在涨就不算卡住
  assert.equal(isDownloadStalled({ done: 200, lastDone: 100, lastProgressAt: t0, now: t0 + UPDATE_STALL_MS * 3 }), false)
  assert.equal(shouldRetryDownload(1), true)
  assert.equal(shouldRetryDownload(UPDATE_MAX_ATTEMPTS), false)
})

test('195 原生与前端接线：阶段回报、超时重试、报错常驻可复制、按钮有反馈', () => {
  const java = read('android/app/src/main/java/com/sulzhu/aihome/SystemBridge.java')
  assert.match(java, /UPDATE_STALL_MS = 45000/)
  assert.match(java, /failOrRetryDownload/)
  assert.match(java, /notifyUpdateProgress\(-1, "waiting"/)
  assert.match(java, /notifyUpdateProgress\(0, "confirming"/)
  assert.doesNotMatch(java, /notifyUpdateProgress\(0, "backing-up"/) // 199 更新不触发备份
  assert.match(java, /public void cancelAppUpdate\(\)/)
  assert.match(java, /无法拉起安装器：" \+ e\.getMessage\(\) \+ "。安装包已下载/)
  assert.doesNotMatch(java, /if \(cursor == null \|\| !cursor\.moveToFirst\(\)\) return;/)
  const app = read('src/App.tsx')
  assert.match(app, /update-error/)
  assert.match(app, /复制报错/)
  assert.match(app, /重新下载并安装/)
  assert.match(app, /status:'confirming'/)
  assert.match(app, /下载超过 1 分钟没有任何进度回报/)
  assert.match(read('src/AppLayoutLayers.css'), /\.update-error\{/)
})
