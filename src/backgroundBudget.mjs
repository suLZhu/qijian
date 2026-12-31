// 后台基础设施用量与软上限（模型与账块补28，顾惟按推荐拍板）：
// 夜梦/主页短语/追问判断/查岗晚安/向量/翻译这类后台活有每日
// Token 软上限 + 可见账 + 超限进诊断提醒。软上限只提醒不硬拦，
// 更不碰工作流/随机醒的表达（那些是陪伴对象自己的生活）。
import { readMediaUsage } from './usageLedger.mjs'
import { recordUserNotice } from './safeMode.mjs'
import { centralSet } from './centralWriteGate.mjs'

export const BACKGROUND_BUDGET_KEY = 'ai-home.backgroundBudget.v1'
export const DEFAULT_BACKGROUND_DAILY_TOKENS = 300000

const INFRA_KINDS = new Set(['dream', 'organize', 'vector'])
const INFRA_TRIGGER = /夜梦|主页短语|追问|应用锁|查岗|晚安|推理翻译|向量|整理|画像/

export function isInfrastructureUsage(usage) {
  if (!usage || typeof usage !== 'object') return false
  if (INFRA_KINDS.has(usage.kind)) return true
  return INFRA_TRIGGER.test(String(usage.trigger || ''))
}

export function readBackgroundBudget(storage) {
  try {
    const raw = JSON.parse(storage?.getItem(BACKGROUND_BUDGET_KEY) || 'null')
    const cap = Number(raw?.dailyTokens)
    return {
      dailyTokens: Number.isFinite(cap) && cap > 0 ? Math.floor(cap) : DEFAULT_BACKGROUND_DAILY_TOKENS,
      notifiedDay: typeof raw?.notifiedDay === 'string' ? raw.notifiedDay : '',
    }
  } catch {
    return { dailyTokens: DEFAULT_BACKGROUND_DAILY_TOKENS, notifiedDay: '' }
  }
}

export function writeBackgroundBudget(storage, patch) {
  const next = { ...readBackgroundBudget(storage), ...(patch || {}) }
  centralSet(storage, BACKGROUND_BUDGET_KEY, JSON.stringify(next))
  return next
}

const dayKeyOf = (at, timeZone) => {
  try {
    return new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(at))
  } catch { return new Date(at).toISOString().slice(0, 10) }
}

const nullable = v => v === null || v === undefined || v === '' || !Number.isFinite(Number(v)) ? null : Math.max(0, Number(v))

// 今日后台基础设施账：按触发分类汇总调用/已知 Token/未知条数/估算
// Token（向量估算单列，不混进实报）。只读 media 记录，不另记一本。
export function backgroundUsageToday(storage, person, { now = Date.now(), timeZone } = {}) {
  const today = dayKeyOf(now, timeZone)
  const byTrigger = new Map()
  let calls = 0, tokens = 0, unknownCalls = 0, estimatedTokens = 0, failedCalls = 0
  for (const row of readMediaUsage(storage, person)) {
    const usage = row?.usage && typeof row.usage === 'object' ? row.usage : row
    if (!usage?.at || dayKeyOf(usage.at, timeZone) !== today) continue
    if (!isInfrastructureUsage(usage)) continue
    const label = String(usage.trigger || usage.kind || '后台')
    let bucket = byTrigger.get(label)
    if (!bucket) {
      bucket = { label, calls: 0, tokens: 0, unknownCalls: 0, estimatedTokens: 0, failedCalls: 0 }
      byTrigger.set(label, bucket)
    }
    const prompt = nullable(usage.promptTokens), completion = nullable(usage.completionTokens)
    const estimated = nullable(usage.estimatedTokens)
    const failed = usage.failed === true || usage.ok === false
    for (const target of [bucket, null]) {
      if (!target) continue
      target.calls++
      if (prompt !== null && completion !== null) target.tokens += prompt + completion
      else if (estimated === null) target.unknownCalls++
      if (estimated !== null) target.estimatedTokens += estimated
      if (failed) target.failedCalls++
    }
    calls++
    if (prompt !== null && completion !== null) tokens += prompt + completion
    else if (estimated === null) unknownCalls++
    if (estimated !== null) estimatedTokens += estimated
    if (failed) failedCalls++
  }
  const { dailyTokens } = readBackgroundBudget(storage)
  return {
    day: today, calls, tokens, unknownCalls, estimatedTokens, failedCalls,
    dailyTokens, over: tokens + estimatedTokens >= dailyTokens,
    byTrigger: [...byTrigger.values()].sort((a, b) => b.tokens - a.tokens || b.calls - a.calls),
  }
}

// 超限提醒：每天至多一次进诊断（recordUserNotice 落应用报错记录），
// 不弹窗打断、不拦调用。返回是否本次提醒。
export function noteBackgroundBudget(storage, person, options = {}) {
  try {
    const state = backgroundUsageToday(storage, person, options)
    if (!state.over) return false
    const budget = readBackgroundBudget(storage)
    const marker = state.day + ':' + person
    if (budget.notifiedDay === marker) return false
    writeBackgroundBudget(storage, { notifiedDay: marker })
    recordUserNotice(
      '后台基础设施今日已用约 ' + (state.tokens + state.estimatedTokens).toLocaleString('zh-CN')
      + ' Token，超过软上限 ' + state.dailyTokens.toLocaleString('zh-CN')
      + '（夜梦/短语/追问/查岗/向量等，不含工作流与聊天）。可在 Token 金额页看明细或改上限。',
      '后台用量')
    return true
  } catch { return false }
}
