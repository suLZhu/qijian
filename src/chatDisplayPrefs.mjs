import { recordUserNotice } from './safeMode.mjs'
import {centralSet} from './centralWriteGate.mjs'
// 聊天展示偏好：勾选哪些内容出现在对话气泡周围（头像 / 名称 / 时间 / Token）。
// 只存本机，不进云端快照；保存后广播事件，聊天窗口即时生效。
export const CHAT_DISPLAY_KEY = 'ai-home.chatDisplay'
export const CHAT_DISPLAY_EVENT = 'aihome:chatdisplay'

export const DEFAULT_CHAT_DISPLAY = {
  fontSize: 12,
  avatarSize: 32,
  avatarShape: 'circle',
  toolsEnabled: true,
  toolMountMode: 'adaptive',
  historyMode: 'lean',
  streamOutput: true,
  timeEnabled: true,
  weatherCity: '',
  lastChatEnabled: false,
  locationEnabled: false,
  locationLabel: '',
  assistantAvatar: true,
  userAvatar: true,
  time: true,
  token: true,
  showReasoning: true,
  autoTranslateReasoning: false,
  showReasoningDuration: true,
  showToolCalls: true,
  mergeSentImages: true,
  toolRoundLimit: 10,
}

export function normalizeChatDisplay(raw) {
  const d = { ...DEFAULT_CHAT_DISPLAY }
  if (!raw || typeof raw !== 'object') return d
  for (const k of ['toolsEnabled', 'streamOutput', 'timeEnabled', 'lastChatEnabled', 'locationEnabled', 'assistantAvatar', 'userAvatar', 'time', 'token', 'showReasoning', 'autoTranslateReasoning', 'showReasoningDuration', 'mergeSentImages']) {
    if (typeof raw[k] === 'boolean') d[k] = raw[k]
  }
  if (raw.toolMountMode === 'full') d.toolMountMode = 'full'
  if (raw.historyMode === 'standard') d.historyMode = 'standard'
  if ([5,10,15,20,30].includes(Number(raw.toolRoundLimit))) d.toolRoundLimit = Number(raw.toolRoundLimit)
  if ([12, 13, 14, 15, 16].includes(Number(raw.fontSize))) d.fontSize = Number(raw.fontSize)
  if ([24, 26, 28, 30, 32, 34, 36, 38].includes(Number(raw.avatarSize))) d.avatarSize = Number(raw.avatarSize)
  if (raw.avatarShape === 'square') d.avatarShape = 'square'
  if (typeof raw.weatherCity === 'string') d.weatherCity = raw.weatherCity.trim().slice(0, 80)
  if (typeof raw.locationLabel === 'string') d.locationLabel = raw.locationLabel.replace(/[\s\p{Cc}\p{Cf}]+/gu,' ').trim().slice(0, 48)
  d.showToolCalls = true // 回复内工具调用默认显示，不再提供开关
  d.time = true // 聊天间隔时间提示常显，不再提供开关
  return d
}

export function loadChatDisplay() {
  try {
    const raw = globalThis.localStorage?.getItem(CHAT_DISPLAY_KEY)
    return normalizeChatDisplay(raw ? JSON.parse(raw) : null)
  } catch {
    return { ...DEFAULT_CHAT_DISPLAY }
  }
}

export function saveChatDisplay(next) {
  // Partial 保存：没传的字段保留现值。旧实现直接 normalize(next)，
  // 部分保存会把 toolMountMode/historyMode 等重置回默认（full 被悄悄
  // 改回 adaptive，工具挂载行为无声变化）。
  const current = loadChatDisplay()
  const value = normalizeChatDisplay({ ...current, ...(next || {}) })
  // 显式标记（设置小件进瘦包合并恢复用）：与现值不同的字段是他
  // 亲手改的，记时间戳随值一起存；合并恢复时本机显式值优先，
  // 旧包冲不回他关掉的开关。存量无标记按默认值推断（见备份合并）。
  let explicit = {}
  try {
    const raw = JSON.parse(globalThis.localStorage?.getItem(CHAT_DISPLAY_KEY) || '{}')
    if (raw?._explicit && typeof raw._explicit === 'object') explicit = { ...raw._explicit }
  } catch { /* 原文损坏时 centralSet 守卫会拦落盘 */ }
  for (const key of Object.keys(DEFAULT_CHAT_DISPLAY))
    if (value[key] !== current[key]) explicit[key] = Date.now()
  if (Object.keys(explicit).length) value._explicit = explicit
  // journal 禁写 + 损坏守卫（rescan 82c0 P1-2）：恢复未完成/原文
  // 无法保留时只在会话内生效，不落盘拼代，诊断明示未保存。
  const store = globalThis.localStorage
  try { centralSet(store,CHAT_DISPLAY_KEY, JSON.stringify(value),
    {validate:v => !!v && typeof v === 'object' && !Array.isArray(v)}) }
  catch (error) {
    if (error?.code) recordUserNotice('上次恢复未完成或展示偏好原文无法保留，聊天展示设置未保存（仅本次会话生效）', '存储落盘')
    /* 无 code = 隐私模式等落盘失败，会话内生效 */
  }
  try { globalThis.dispatchEvent?.(new CustomEvent(CHAT_DISPLAY_EVENT, { detail: value })) } catch { /* 非浏览器环境 */ }
  return value
}

// 消息时间：优先用消息自带的 at，其次用 assistant usage.at；格式化成本地 HH:MM。
export function formatMessageTime(msg) {
  const iso = (msg && (msg.at || (msg.usage && msg.usage.at))) || ''
  if (!iso) return ''
  const t = new Date(iso)
  if (Number.isNaN(t.getTime())) return ''
  const p2 = (n) => String(n).padStart(2, '0')
  return String(t.getFullYear()).slice(-2) + '/' + p2(t.getMonth() + 1) + '/' + p2(t.getDate()) + ' ' + p2(t.getHours()) + ':' + p2(t.getMinutes())
}

const minuteClock = (date) => [date.getHours(), date.getMinutes()].map(n => String(n).padStart(2, '0')).join(':')
const shortDate = (date) => (date.getMonth() + 1) + '月' + date.getDate() + '日'
const dateLabel = (date, now) => (date.getFullYear() !== now.getFullYear() ? date.getFullYear() + '年' : '') + shortDate(date)
const validDate = (value) => {
  if (typeof value !== 'string' || !value.trim()) return null
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? null : date
}
export const messageDate = (message) => validDate(message?.at) ?? validDate(message?.usage?.at)
export function messageDetailTime(date, now = new Date()) {
  return date ? dateLabel(date, now) + ' ' + minuteClock(date) : ''
}
export function chatTimeDivider(date, previous, now = new Date()) {
  if (!date) return ''
  const firstOfDate = !previous || date.getFullYear() !== previous.getFullYear()
    || date.getMonth() !== previous.getMonth() || date.getDate() !== previous.getDate()
  if (!firstOfDate && date - previous < 10 * 60 * 1000) return ''
  return (date.toDateString() === now.toDateString() ? '' : dateLabel(date, now) + ' ') + minuteClock(date)
}
