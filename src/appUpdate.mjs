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

// currentCode 未知（网页版/旧桥）时只报告最新包，不判断新旧。
export function evaluateUpdate(releases, currentCode) {
  const latest = pickLatestRelease(releases)
  if (!latest) return { status: 'none', latest: null }
  if (!latest.versionCode) return { status: 'unknown-version', latest }
  if (!Number(currentCode)) return { status: 'unknown-current', latest }
  return { status: latest.versionCode > Number(currentCode) ? 'available' : 'up-to-date', latest }
}
