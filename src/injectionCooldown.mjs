// 统一注入冷却账本（批3 重复治理）：历史预检/事件/生活线/画像/中期/
// 记忆召回共用同一份本地账本，私聊与群聊相通——群里刚注入过的，
// 私聊不再原样再塞；明确问旧事（昨天/记得/上次…）豁免。
// 自主回合不写账本（不烧用户冷却），由调用方决定。
import { asksExplicitRecall } from './explicitRecall.mjs'

export const INJECTION_COOLDOWN_KEY = 'ai-home.injectionCooldown.v1'
export const INJECTION_COOLDOWN_MS = 2 * 3600000
const KEEP_MS = 7 * 86400000
const CAP = 600

export function readInjectionCooldown(storage) {
  try {
    const store = storage || globalThis.localStorage
    const parsed = JSON.parse(store?.getItem(INJECTION_COOLDOWN_KEY) || 'null')
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {}
    const out = {}
    for (const [id, at] of Object.entries(parsed)) {
      const t = Number(at)
      if (id && Number.isFinite(t) && t > 0) out[id] = t
    }
    return out
  } catch { return {} }
}

// 按助手分账：甲私聊注入过的内容不能挡乙私聊首次召回（群聊共同经历
// 两位都应能召回）。账本键存为 person + '\u0001' + id；读取时还原成
// 各模块期望的无前缀键。旧无前缀键只保留 2 小时量级影响，直接忽略，
// 避免继续跨助手误挡。
const SCOPE_SEP = '\u0001'
export function scopedCooldownIds(person, ids) {
  return (Array.isArray(ids) ? ids : [ids]).filter(id => typeof id === 'string' && id)
    .map(id => String(person) + SCOPE_SEP + id)
}
export function scopedCooldownMap(map, person) {
  const prefix = String(person) + SCOPE_SEP, out = {}
  for (const [id, at] of Object.entries(map || {}))
    if (id.startsWith(prefix)) out[id.slice(prefix.length)] = at
  return out
}
// 群聊读取：全员都冷却才挡——只要有一位没见过，群里就应能浮现。
export function groupCooldownMap(map, members) {
  const list = (members || []).map(String).filter(Boolean)
  if (!list.length) return {}
  const maps = list.map(person => scopedCooldownMap(map, person)), out = {}
  for (const id of Object.keys(maps[0]))
    if (maps.every(m => m[id])) out[id] = Math.min(...maps.map(m => m[id]))
  return out
}

export function coolingSince(map, id, now = Date.now(), windowMs = INJECTION_COOLDOWN_MS) {
  const at = Number(map?.[id]) || 0
  return at > 0 && at <= now && now - at < windowMs ? at : 0
}

// 是否应被冷却挡下：明确问旧事豁免；内容在注入后更新过（updatedAt
// 晚于注入时刻）不挡——新进展不是重复。
export function injectionCooling(map, id, { now = Date.now(), query = '', explicit, windowMs, updatedAt } = {}) {
  if (explicit ?? asksExplicitRecall(query)) return false
  const at = coolingSince(map, id, now, windowMs)
  if (!at) return false
  const updated = Date.parse(updatedAt || '') || 0
  return !(updated > at)
}

// 记账：失败不吞——返回 {ok:false,error}，调用方必须让失败可见
// （诊断记录/提示），不能假装冷却已生效。
export function recordInjectionCooldown(storage, ids, { now = Date.now() } = {}) {
  const list = [...new Set((Array.isArray(ids) ? ids : [ids]).filter(id => typeof id === 'string' && id))]
  if (!list.length) return { ok: true, recorded: 0 }
  try {
    const store = storage || globalThis.localStorage
    if (!store) return { ok: false, recorded: 0, error: '本地存储不可用' }
    const map = readInjectionCooldown(store)
    for (const id of list) map[id] = now
    const entries = Object.entries(map)
      .filter(([, at]) => now - at < KEEP_MS)
      .sort((a, b) => b[1] - a[1]).slice(0, CAP)
    store.setItem(INJECTION_COOLDOWN_KEY, JSON.stringify(Object.fromEntries(entries)))
    return { ok: true, recorded: list.length }
  } catch (error) {
    return { ok: false, recorded: 0, error: error instanceof Error ? error.message : String(error) }
  }
}
