// 用户设置：每位助手单独记住「怎么称呼用户 / 用户是谁 / 有什么偏好 / 我的头像」。
// 纯函数、无 React 依赖；聊天时由 buildUserContext 拼进首条 system 提示，真正影响助手说话。
// 头像只是界面数据，绝不注入提示词，也不重复塞进别的存储。
import { isAvatarDataUrl, AVATAR_MAX_DATAURL_CHARS } from './avatarImage.mjs'

export const USER_SETTINGS_KEY = 'ai-home.userSettings'

export const BLANK_USER_SETTINGS = {
  callName: '', userName: '', pronoun: '', identity: '', relationship: '', preferences: '', notes: '', avatar: '',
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
      // 代词只认结构化确认资料：空 = 未确认，生成侧不默认他/她。
      pronoun: cut(x.pronoun, 8),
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
  const pronoun = str(s.pronoun)
  const roomName = str(extras.roomName)
  const lines = []
  if (call) lines.push('请始终称呼用户为「' + call + '」，不要混用其他称呼。')
  if (name) lines.push('用户的名字是「' + name + '」。')
  else if (roomName && roomName !== '用户') lines.push('用户在应用里给自己起的名字是「' + roomName + '」。')
  if (pronoun) lines.push('用户确认的代词是「' + pronoun + '」，提及用户时用这个代词或名字。')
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

// 记忆生成身份规则（整理/画像共用）：不默认性别，摘要用人名。
export const MEMORY_IDENTITY_RULES = '【身份与代词】不默认任何人的性别：结构化资料确认了代词才用代词，没确认就用人名或「用户」「助手」，不要用他/她猜。摘要与事实里用人名指人。分清发送者（谁说的）、执行者（谁做的）、对象（说的是谁），不要把助手说的话记成用户做的事，也不要反过来。分清原话、已确认事实、推测、计划、玩笑、虚构：推测/计划/玩笑/虚构不当已发生事实写，计划写成计划、玩笑标玩笑。证据冲突时高可信优先：用户亲口确认与手动纠正 > 新证据 > 旧摘要；已有摘要里被纠正过的内容不要被重新生成覆盖回去。代词或称呼写错只逐条核对原话改当前条，不要全局替换（引用原话、第三人称转述里的代词可能本来就对）。'
export const confirmedPronoun = settings => str(settings?.pronoun)
