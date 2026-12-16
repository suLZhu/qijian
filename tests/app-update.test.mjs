import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { evaluateUpdate, isOfficialApkUrl, parseReleaseVersion, pickLatestRelease } from '../src/appUpdate.mjs'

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
