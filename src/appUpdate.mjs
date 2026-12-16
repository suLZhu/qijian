// 应用内更新（181）：默认只查官方仓库 suLZhu/qijian 的 develop-test-*
// prerelease，比 versionCode。CI 把 versionName/versionCode 写进 release
// 标题与说明（旧 release 没有版本号，无法确认时不误报更新）。
export const OFFICIAL_REPO = 'suLZhu/qijian'
export const OFFICIAL_RELEASES_API = 'https://api.github.com/repos/' + OFFICIAL_REPO + '/releases?per_page=20'

export function isOfficialApkUrl(url) {
  try {
    const parsed = new URL(String(url || ''))
    return parsed.protocol === 'https:' && parsed.hostname === 'github.com'
      && parsed.pathname.startsWith('/' + OFFICIAL_REPO + '/releases/download/')
      && parsed.pathname.toLowerCase().endsWith('.apk')
  } catch { return false }
}

// 从 release 标题/说明/tag 里推断 versionName 与 versionCode。
// CI 格式：标题「栖间 6.30-test (181) 测试包 abc1234」，
// 说明含「versionName: 6.30-test」「versionCode: 181」。
export function parseReleaseVersion(release) {
  const text = [release?.name, release?.body, release?.tag_name].filter(Boolean).join('\n')
  const codeMatch = /versionCode\s*[:：]?\s*(\d+)/i.exec(text) || /\((\d{2,})\)/.exec(String(release?.name || ''))
  const nameMatch = /versionName\s*[:：]?\s*([0-9]+\.[0-9]+(?:-test)?)/i.exec(text)
    || /([0-9]+\.[0-9]+-test)/.exec(text)
  return {
    versionCode: codeMatch ? Number(codeMatch[1]) : 0,
    versionName: nameMatch ? nameMatch[1] : '',
  }
}

export function pickLatestRelease(releases) {
  const candidates = (Array.isArray(releases) ? releases : [])
    .filter(release => release && !release.draft
      && /^develop-test-/.test(String(release.tag_name || ''))
      && (release.assets || []).some(asset => isOfficialApkUrl(asset?.browser_download_url)))
    .sort((a, b) => String(b.published_at || b.created_at || '').localeCompare(String(a.published_at || a.created_at || '')))
  if (!candidates.length) return null
  const release = candidates[0]
  const asset = release.assets.find(item => isOfficialApkUrl(item?.browser_download_url))
  const { versionCode, versionName } = parseReleaseVersion(release)
  return {
    tag: release.tag_name,
    versionCode,
    versionName,
    apkUrl: asset.browser_download_url,
    apkSize: Number(asset.size) || 0,
    notes: String(release.body || '').trim(),
    publishedAt: release.published_at || release.created_at || '',
    htmlUrl: release.html_url || '',
  }
}

// ── 下载状态（195）：进度真实上报、卡住判定、失败原因说人话 ──────────────
// 原生 DownloadManager 在拿到响应头之前 total=-1，旧代码这时什么都不报，
// 前端就一直停在 0% 像卡死。现在每 tick 都报，已下载字节也带上。
export const UPDATE_STALL_MS = 45000
export const UPDATE_MAX_ATTEMPTS = 3

export function formatBytes(bytes) {
  const n = Number(bytes) || 0
  if (n <= 0) return '0 MB'
  if (n < 1024 * 1024) return Math.max(1, Math.round(n / 1024)) + ' KB'
  return (n / 1024 / 1024).toFixed(1) + ' MB'
}

// status 用 DownloadManager 常量值：1 pending / 2 running / 4 paused /
// 8 successful / 16 failed。返回前端要显示的阶段与百分比（未知总量为 -1）。
export function downloadPhase({ status, done = 0, total = 0, reason = 0 } = {}) {
  const percent = total > 0 ? Math.min(99, Math.floor(done * 100 / total)) : -1
  const detail = total > 0
    ? formatBytes(done) + ' / ' + formatBytes(total)
    : (done > 0 ? '已下载 ' + formatBytes(done) : '')
  if (status === 8) return { phase: 'installing', percent: 100, detail }
  if (status === 16) return { phase: 'failed', percent, detail, error: downloadFailureReason(reason) }
  if (status === 4) return { phase: 'paused', percent, detail, error: downloadPausedReason(reason) }
  if (status === 1) return { phase: 'waiting', percent, detail }
  return { phase: 'downloading', percent, detail }
}

export function downloadFailureReason(reason) {
  const map = {
    1000: '下载地址已失效（404）',
    1001: '下载地址无法访问',
    1002: '网络连接中断',
    1004: '服务器返回了错误响应',
    1005: '下载文件校验失败',
    1006: '手机存储空间不足',
    1007: '下载被系统取消',
    1008: '下载文件无法写入',
    1009: '下载地址跳转异常',
  }
  const known = map[Number(reason)]
  return '下载失败：' + (known || '系统下载出错') + '（代码 ' + (Number(reason) || '未知') + '）'
}

export function downloadPausedReason(reason) {
  const map = {
    1: '等待网络恢复',
    2: '等待可用网络',
    3: '已排队等待下载',
    4: '网络不稳定，系统暂停了下载',
  }
  return map[Number(reason)] || '系统暂停了下载'
}

// 卡住判定：字节数长时间没涨就算卡住（排队/暂停也算，用户不该干等）。
// 返回 true 时原生取消本次下载并自动重试，次数用完把原因常驻显示。
export function isDownloadStalled({ done = 0, lastDone = 0, lastProgressAt = 0, now = 0, stallMs = UPDATE_STALL_MS } = {}) {
  if (done > lastDone) return false
  return lastProgressAt > 0 && now - lastProgressAt >= stallMs
}

export function shouldRetryDownload(attempt, maxAttempts = UPDATE_MAX_ATTEMPTS) {
  return Number(attempt) < Number(maxAttempts)
}

// currentCode 未知（网页版/旧桥）时只报告最新包，不判断新旧。
export function evaluateUpdate(releases, currentCode) {
  const latest = pickLatestRelease(releases)
  if (!latest) return { status: 'none', latest: null }
  if (!latest.versionCode) return { status: 'unknown-version', latest }
  if (!Number(currentCode)) return { status: 'unknown-current', latest }
  return { status: latest.versionCode > Number(currentCode) ? 'available' : 'up-to-date', latest }
}
