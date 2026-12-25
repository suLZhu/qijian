// 用户设置兼容层（冻结）：只剩每位助手会话里的「我的头像」。
// 称呼/名字/代词等身份字段唯一源是身份卡（memoryCore），此处停写停读；
// 旧存量字段由 ensureIdentityMigrated 一次性迁入身份卡。
import { isAvatarDataUrl, AVATAR_MAX_DATAURL_CHARS } from './avatarImage.mjs'

export const USER_SETTINGS_KEY = 'ai-home.userSettings'
export const BLANK_USER_SETTINGS = { avatar: '' }
export function blankUserSettings() { return { ...BLANK_USER_SETTINGS } }
export function normalizeUserSettings(raw, people) {
  const src = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {}
  const ids = Array.isArray(people) ? people : []
  return Object.fromEntries(ids.map(id => {
    const x = src[id] && typeof src[id] === 'object' && !Array.isArray(src[id]) ? src[id] : {}
    const avatar = String(x.avatar ?? '')
    return [id, { avatar: isAvatarDataUrl(avatar) && avatar.length <= AVATAR_MAX_DATAURL_CHARS ? avatar : '' }]
  }))
}
