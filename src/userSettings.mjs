// 用户设置：每位助手单独记住「怎么称呼用户 / 用户是谁 / 有什么偏好 / 我的头像」。
// 纯函数、无 React 依赖；聊天时由 buildUserContext 拼进首条 system 提示，真正影响助手说话。
// 头像只是界面数据，绝不注入提示词，也不重复塞进别的存储。
import { isAvatarDataUrl, AVATAR_MAX_DATAURL_CHARS } from './avatarImage.mjs'

export const USER_SETTINGS_KEY = 'ai-home.userSettings'

export const BLANK_USER_SETTINGS = {
  callName: '', userName: '', identity: '', relationship: '', preferences: '', notes: '', avatar: '',
}

const str = (v) => String(v ?? '').trim()
const cut = (v, n) => { const s = str(v); return s.length > n ? s.slice(0, n) : s }

export function blankUserSettings() {
  return { ...BLANK_USER_SETTINGS }
}

// 归一化：非法的 / 旧版缺字段的数据一律补齐，按助手 id 过滤，字段限长防止把提示词撑爆。
export function normalizeUserSettings(raw, people) {
  const src = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {}
  const ids = Array.isArray(people) ? people : []
  return Object.fromEntries(ids.map(id => {
    const x = src[id] && typeof src[id] === 'object' && !Array.isArray(src[id]) ? src[id] : {}
    const avatar = String(x.avatar ?? '')
    return [id, {
      callName: cut(x.callName, 40),
      userName: cut(x.userName, 40),
      identity: cut(x.identity, 120),
      relationship: cut(x.relationship, 120),
      preferences: cut(x.preferences, 600),
      notes: cut(x.notes, 600),
      avatar: isAvatarDataUrl(avatar) && avatar.length <= AVATAR_MAX_DATAURL_CHARS ? avatar : '',
    }]
  }))
}

// 生成注入聊天的用户设定块；一个字段都没填时返回空串（不污染 system 提示）。
export function buildUserContext(settings, extras = {}) {
  const s = settings && typeof settings === 'object' ? settings : {}
  const call = str(s.callName)
  const name = str(s.userName)
  const identity = str(s.identity)
  const relationship = str(s.relationship)
  const preferences = str(s.preferences)
  const notes = str(s.notes)
  const roomName = str(extras.roomName)
  const lines = []
  if (call) lines.push('请始终称呼用户为「' + call + '」，不要混用其他称呼。')
  if (name) lines.push('用户的名字是「' + name + '」。')
  else if (roomName && roomName !== '用户') lines.push('用户在应用里给自己起的名字是「' + roomName + '」。')
  if (identity) lines.push('用户的身份 / 职业：' + identity + '。')
  if (relationship) lines.push('你与用户的关系：' + relationship + '。')
  if (preferences) lines.push('用户的偏好与忌讳：' + preferences + '。')
  if (notes) lines.push('其他需要记住的用户设定：' + notes + '。')
  if (!lines.length) return ''
  return '【用户设定（请始终遵守）】\n' + lines.join('\n')
}

// 助手只可设置自己的称呼，保留用户已保存的称呼与其他助手数据。
export function chooseAssistantCallName(settings, assistantId, name) {
  const value = typeof name === 'string' ? name.trim() : ''
  if (!assistantId || !value || value.length > 40 || /[\r\n]/.test(value)) throw new Error('称呼需为 1 至 40 个字符的单行文字')
  const current = settings?.[assistantId] || blankUserSettings()
  if (str(current.callName)) return { settings, saved: false, name: str(current.callName) }
  return { settings: { ...(settings || {}), [assistantId]: { ...current, callName: value } }, saved: true, name: value }
}
