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
// 群聊读取（旧语义，保留兼容）：全员都冷却才挡。注意它与「写全员」
// 配套时是 230 回归的来源——第一位发言注入的内容记到两人名下，第二位
// 调用时全员冷却四路全挡，像没记忆；另一位私聊也被误烧。群聊新接线
// 应改用下面的 groupTurn* 按发言者分账，不要再写全员。
export function groupCooldownMap(map, members) {
  const list = (members || []).map(String).filter(Boolean)
  if (!list.length) return {}
  const maps = list.map(person => scopedCooldownMap(map, person)), out = {}
  for (const id of Object.keys(maps[0]))
    if (maps.every(m => m[id])) out[id] = Math.min(...maps.map(m => m[id]))
  return out
}

// 群聊按发言者分账（P1-7）：一轮群聊回复的注入只进发言者自己的提示
// 词，另一位没看见注入原文（只看见回复），所以读冷却、记账都只认
// 发言者。ids 本身可带归属（如 midterm:<owner>:<date>、另一位的
// memory:<id>），作用域仍是发言者——烧的是「谁的上下文里塞过」，
// 不是「记忆归谁」。同轮两位顺序回复各自独立，第二位不被第一位挡；
// 发言者私聊刚注入过的内容，群里同一位仍冷却（相通不变）。
export function groupTurnCooldownMap(map, speaker) {
  return scopedCooldownMap(map, speaker)
}
export function groupTurnCooldownIds(speaker, ids) {
  return scopedCooldownIds(speaker, ids)
}
export function recordGroupTurnInjection(storage, speaker, ids, options = {}) {
  return recordInjectionCooldown(storage, groupTurnCooldownIds(speaker, ids), options)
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

// ── 记账后移（P1-11）──────────────────────────────────────────────
// 组装期记账的毛病：请求失败/中止/预算截掉的内容照记冷却，越重试越
// 没记忆。正确时序：组装期只 collect，请求真发出且成功（或至少真进
// 了最终请求文本）后 commit；失败 discard 不落账。
//
// 用法（每轮/每次尝试一个 collector，重新生成新建一个）：
//   const acct = createDeferredInjectionAccounting({ storage, person: target, onError })
//   acct.collect(ids, { surface: 'midterm', content: midTermContext })
//   ...组装、预算裁剪、发送...
//   acct.commit({ success, sentText })  // sentText 为最终请求拼接文本
//   // 或失败时 acct.discard()
// collect 的 content/marker 用于 commit 时核对「真进了请求」：预算把
// 整段截掉时 sentText 里找不到 marker，该段 ids 不记账。marker 默认取
// content 的首个实质片段；不给 content 的 ids 只受 success 门控。
// person 给了就按该助手分账（群聊传发言者，见 groupTurn*）；不给则
// ids 原样落账（调用方已 scoped 时用）。commit 幂等，重复调用不重记；
// discard 后 commit 不落账。记账失败走 onError({surface,ids,error})
// 并在返回值里明示，不吞。
const markerOf = (content, marker) => {
  if (typeof marker === 'string' && marker.trim()) return marker.trim().slice(0, 80)
  const text = String(content || '').replace(/\s+/gu, ' ').trim()
  if (!text) return ''
  // 跳过【标题】行取正文片段：标题可能被裁剪逻辑保留而正文被截，
  // 拿标题核对会误记。取最长的一段实质文本的前 40 字。
  const parts = String(content || '').split('\n').map(s => s.trim()).filter(s => s.length >= 8)
  const body = parts.sort((a, b) => b.length - a.length)[0] || text
  return body.slice(0, 40)
}
export function createDeferredInjectionAccounting({ storage, person, onError, now } = {}) {
  const pending = new Map() // id -> {surface, marker}
  let settled = null // 'committed' | 'discarded'
  const collect = (ids, { surface = '', content, marker } = {}) => {
    if (settled) return 0
    const list = (Array.isArray(ids) ? ids : [ids]).filter(id => typeof id === 'string' && id)
    const mark = markerOf(content, marker)
    let added = 0
    for (const id of list) if (!pending.has(id)) { pending.set(id, { surface, marker: mark }); added++ }
    return added
  }
  const commit = ({ success = true, sentText, at } = {}) => {
    if (settled) return { ok: true, recorded: 0, skipped: [...pending.keys()], alreadySettled: settled }
    settled = 'committed'
    if (!success) return { ok: true, recorded: 0, skipped: [...pending.keys()], discarded: true }
    const haystack = typeof sentText === 'string' ? sentText.replace(/\s+/gu, ' ') : null
    const keep = [], skipped = []
    for (const [id, meta] of pending) {
      if (haystack !== null && meta.marker && !haystack.includes(meta.marker.replace(/\s+/gu, ' '))) skipped.push(id)
      else keep.push(id)
    }
    if (!keep.length) return { ok: true, recorded: 0, skipped }
    const scoped = person ? scopedCooldownIds(person, keep) : keep
    const result = recordInjectionCooldown(storage, scoped, { now: at ?? now ?? Date.now() })
    if (!result.ok) {
      const surfaces = [...new Set(keep.map(id => pending.get(id)?.surface).filter(Boolean))]
      try { onError?.({ surface: surfaces.join('+'), ids: keep, error: result.error }) } catch { /* 回调异常不掩盖记账结果 */ }
    }
    return { ...result, recordedIds: result.ok ? keep : [], skipped }
  }
  const discard = () => {
    if (!settled) settled = 'discarded'
    return { ok: true, recorded: 0, skipped: [...pending.keys()], discarded: true }
  }
  return {
    collect, commit, discard,
    get pendingIds() { return [...pending.keys()] },
    get settled() { return settled },
  }
}

// 重新生成不越重试越没记忆（P1-11 后半）：原轮已记账的 ids 在重新
// 生成选召回时应从冷却图里剔除（同一轮的重试不是新一轮重复注入），
// 否则原轮注入的记忆被自己的账本挡下。map 为 scopedCooldownMap 的
// 输出（无前缀键），previousIds 同口径。返回新对象，不改原图。
export function cooldownMapExcluding(map, ids) {
  const drop = new Set((Array.isArray(ids) ? ids : [ids]).filter(Boolean))
  const out = {}
  for (const [id, at] of Object.entries(map || {})) if (!drop.has(id)) out[id] = at
  return out
}
