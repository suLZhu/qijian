export const OFFICIAL_REPO: string
export const OFFICIAL_RELEASES_API: string
export function isOfficialApkUrl(url: string): boolean
export function parseReleaseVersion(release: any): { versionCode: number; versionName: string }
export function pickLatestRelease(releases: any[]): any
export function evaluateUpdate(releases: any[], currentCode: number): { status: string; latest: any }
