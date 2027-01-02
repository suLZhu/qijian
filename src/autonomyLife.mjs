// 自主生活改版核心：哨兵 + 自定闹钟 + own-time。
// 原则：AI 的事交给 AI。用户只划边界（安静时段只管随机醒、每日上限只停随机消息、紧急应用不锁、说别查立即停），
// 闸内助手自己定下次醒来时间、自己决定探索/分享/查岗。纯逻辑模块，不联网不写记忆。
import { parseStoredJson, preserveCorruptRaw, preserveCorruptRawOk } from './corruptBackup.mjs'
import { lockPermissions } from './appLockPlay.mjs'
import { backgroundRetryGate } from './backgroundOutput.mjs'
import {centralSet,centralWriteError} from './centralWriteGate.mjs'
export const LIFE_STORAGE_PREFIX = 'qijian.autonomyLife.v1.'
export const LIFE_EVENT = 'qijian:autonomy-life-changed'
const MIN = 60_000, HOUR = 60 * MIN
const clean = (v, max) => typeof v === 'string' ? v.replace(/[\p{Cc}\p{Cf}]/gu, ' ').replace(/\s+/g, ' ').trim().slice(0, max) : ''
const stamp = x => Number.isFinite(x) && x > 0 ? Math.trunc(x) : 0
const clamp = (x, max) => Math.max(0, Math.min(max, Number.isFinite(x) ? x : 0))
const keyOf = id => typeof id === 'string' && id.trim() && id.length <= 180 ? LIFE_STORAGE_PREFIX + encodeURIComponent(id) : ''
const fallbackStorage = () => { try { return globalThis.localStorage } catch { return undefined } }
// 追问 seen 上限：30 条太小，淘汰后同一问句可重新烧判断；放宽到
// 120 且淘汰时优先保留 decisions 达上限的墓碑（见 pruneFollowupSeen）。
export const FOLLOWUP_SEEN_MAX = 120
export const FOLLOWUP_DECISION_MAX = 6

// 紧急/系统类应用永不锁：电话、支付、导航、闹钟、设置、桌面。
export const NEVER_LOCK_HINTS = Object.freeze(['电话', '拨号', '支付', '支付宝', '微信支付', '银行', '导航', '地图', '闹钟', '时钟', '设置', '桌面', '相机', '短信', '紧急'])
export function isNeverLockApp(label = '', pkg = '') {
  const text = `${label} ${pkg}`.toLowerCase()
  return NEVER_LOCK_HINTS.some(h => text.includes(h.toLowerCase())) ||
    /(dialer|telecom|payment|bank|maps|navigation|alarm|clock|settings|launcher|camera|messaging|emergency)/.test(text)
}

export const SENTINEL_STATES = Object.freeze(['daily', 'watching', 'chaining', 'resolved', 'sleeping'])
function initial() {
  return {
    checkpoint: null, // {goal,state,stopCondition,wakeAt,reason,setAt}
    sentinel: { state: 'daily', goodnightAt: 0, checks: 0, lastCheckAt: 0, nextCheckAt: 0, lockedApps: [], stoppedByUser: false, stoppedAt: 0 },
    drives: { care: 0, jealousy: 0, control: 0 }, // 牵挂/醋意/控制欲
    proactive: { unanswered: 0, pausedUntil: 0, lastSentAt: 0, lastReplyAt: 0 },
    executions: [], // 独立执行账本；任务自删也不删除记录
    traces: [], // 探索痕迹回流：{at,kind,text}
    routines: [], // 每日自定闹钟（旧工作流迁移/助手自定）：{id,name,instruction,time,days,lastFiredDay,retryAt,sourceWorkflowId}
    workflows: [], // 助手自己定的生活工作流（哨兵内核执行）：{id,name,steps,trigger,nextWakeAt,nextWakeReason,paused,lastRunAt,runs}
    followup: { afterMinutes: 180, maxTimes: 2, seen: {}, userLocked: false, restoreMaxTimes: 0 }, // 追问（独立机制）：间隔/次数助手自定，用户关掉则锁定助手不能自开
    planNote: { text: '', updatedAt: 0 }, // 助手自己的计划便签（旧 proactive plan_note 迁入）
    // 存量暂停归属迁移标记：标记上线前的 paused=true / 追问 maxTimes=0
    // 没有归属字段，一律按他暂停/他关掉处理（助手解不开、面板可恢复）；
    // 标记落盘后新暂停各记各的归属（连败/总开关/恢复过期不冒充他暂停）。
    pauseOwnershipMigrated: false,
  }
}
function normalized(raw) {
  const p = initial(), a = raw && typeof raw === 'object' ? raw : {}
  // 存量归属迁移（复扫 P1）：旧数据没有标记时，paused=true 按他暂停、
  // 追问 maxTimes=0 按他关掉锁定；连败暂停（pausedByFailure）有自己的
  // 标记不算他暂停。读侧即生效，下一次落盘把标记与归属一起写回。
  const legacyPauseOwnership = a.pauseOwnershipMigrated !== true
  p.pauseOwnershipMigrated = true
  const c = a.checkpoint
  if (c && stamp(c.wakeAt)) p.checkpoint = { goal: clean(c.goal, 200), state: clean(c.state, 200), stopCondition: clean(c.stopCondition, 200), wakeAt: stamp(c.wakeAt), reason: clean(c.reason, 200), setAt: stamp(c.setAt), pausedMs: stamp(c.pausedMs), failures: Math.floor(clamp(c.failures, 99)), deferred: c.deferred === true, deferStreak: Math.floor(clamp(c.deferStreak, 99)) }
  const s = a.sentinel || {}
  p.sentinel = {
    state: SENTINEL_STATES.includes(s.state) ? s.state : 'daily',
    goodnightAt: stamp(s.goodnightAt), checks: Math.floor(clamp(s.checks, 99)),
    lastCheckAt: stamp(s.lastCheckAt), nextCheckAt: stamp(s.nextCheckAt),
    lockedApps: Array.isArray(s.lockedApps) ? s.lockedApps.filter(x => typeof x === 'string').slice(-10) : [],
    stoppedByUser: s.stoppedByUser === true, stoppedAt: stamp(s.stoppedAt), pausedMs: stamp(s.pausedMs),
  }
  for (const d of ['care', 'jealousy', 'control']) p.drives[d] = clamp(a.drives?.[d], 100)
  const pr = a.proactive || {}
  p.proactive = { unanswered: Math.floor(clamp(pr.unanswered, 99)), pausedUntil: stamp(pr.pausedUntil), lastSentAt: stamp(pr.lastSentAt), lastReplyAt: stamp(pr.lastReplyAt) }
  p.traces = Array.isArray(a.traces) ? a.traces.filter(t => t && stamp(t.at) && clean(t.text, 200)).slice(-20)
    .map(t => ({ at: stamp(t.at), kind: clean(t.kind, 40) || 'explore', text: clean(t.text, 200) })) : []
  p.executions = Array.isArray(a.executions) ? a.executions.map(normalizeExecution).filter(Boolean).slice(-100) : []
  p.routines = Array.isArray(a.routines) ? a.routines.filter(r => r && /^([01]\d|2[0-3]):[0-5]\d$/.test(r.time || '') && clean(r.instruction, 600)).slice(0, 20)
    .map(r => ({ id: clean(r.id, 120), name: clean(r.name, 80), instruction: clean(r.instruction, 600), time: r.time,
      days: Array.isArray(r.days) ? [...new Set(r.days.filter(d => Number.isInteger(d) && d >= 0 && d <= 6))].sort() : [],
      lastFiredDay: /^\d{4}-\d{2}-\d{2}$/.test(r.lastFiredDay || '') ? r.lastFiredDay : '', retryAt: stamp(r.retryAt),
      sourceWorkflowId: clean(r.sourceWorkflowId, 120), paused: r.paused === true, resumeAfter: stamp(r.resumeAfter), failures: Math.floor(clamp(r.failures, 99)), deferred: r.deferred === true, deferStreak: Math.floor(clamp(r.deferStreak, 99)), deferAt: stamp(r.deferAt) })) : []
  p.workflows = Array.isArray(a.workflows) ? a.workflows.filter(w => w && clean(w.name, 80)).slice(0, 100).map(w => ({
    id: clean(w.id, 120) || ('life-wf-' + Math.random().toString(36).slice(2, 10)),
    name: clean(w.name, 80),
    steps: Array.isArray(w.steps) && w.steps.length ? w.steps.slice(0, 8).map(st => ({
      kind: ['wake', 'free', 'report'].includes(st?.kind) ? st.kind : 'free', text: clean(st?.text, 600),
    })).filter(st => st.text) : defaultWorkflowSteps(w),
    trigger: normalizeWorkflowTrigger(w.trigger),
    nextWakeAt: stamp(w.nextWakeAt), nextWakeReason: clean(w.nextWakeReason, 300),
    paused: w.paused === true,
    pausedByUser: w.pausedByUser === true ||
      (legacyPauseOwnership && w.paused === true && w.pausedByFailure !== true),
    lastRunAt: stamp(w.lastRunAt), createdAt: stamp(w.createdAt), updatedAt: stamp(w.updatedAt),
    description: clean(w.description, 600), source: ['assistant','user','migrated'].includes(w.source) ? w.source : 'assistant',
    // 唯一源 ID（收敛②）：旧工作流/routine/checkpoint 直迁时写入，
    // 重复迁移与双轨抑制都按它认人，不靠名字/时间猜。
    sourceId: clean(w.sourceId, 180),
    deleteAfterRun: w.deleteAfterRun === true,
    // 认领租约（P1-6）：claim 时落盘，运行中被杀靠租约过期恢复，
    // 一次性/daily 不再静默丢失。failureStreak 同步持久化。
    claimedAt: stamp(w.claimedAt), claimExpiresAt: stamp(w.claimExpiresAt),
    claimedWakeAt: stamp(w.claimedWakeAt),
    // 认领令牌：迟到的旧回合 release/finish 带旧令牌不得清新认领。
    claimToken: clean(w.claimToken, 80), claimRequiresReceipt: w.claimRequiresReceipt === true,
    // 运行中被他暂停清掉的认领令牌（残留 P1-B）：回合迟到结算靠它
    // 认人落账，不与新认领混；pendingToolConfirmation 是工具已执行
    // 待他处理的标记，恢复不整条重跑。
    interruptedClaimToken: clean(w.interruptedClaimToken, 80),
    interruptedClaimExpiresAt: stamp(w.interruptedClaimExpiresAt),
    interruptedClaimedWakeAt: stamp(w.interruptedClaimedWakeAt),
    pendingToolConfirmation: w.pendingToolConfirmation && stamp(w.pendingToolConfirmation.at) ? {
      at: stamp(w.pendingToolConfirmation.at),
      toolCalls: Math.floor(clamp(w.pendingToolConfirmation.toolCalls, 999)),
      summary: clean(w.pendingToolConfirmation.summary, 400),
      claimedWakeAt: stamp(w.pendingToolConfirmation.claimedWakeAt),
      nextWakeAt: stamp(w.pendingToolConfirmation.nextWakeAt),
    } : null,
    gateDeferStreak: Math.floor(clamp(w.gateDeferStreak, 99)), gateDeferAt: stamp(w.gateDeferAt),
    failureStreak: Math.floor(clamp(w.failureStreak, 99)),
    // 连败自动暂停与用户手动暂停分开记：手动恢复时前者要立刻重排，
    // 后者保留「暂停期间错过不补跑」语义（P1-11）。
    pausedByFailure: w.pausedByFailure === true,
    // 过期一次性终局标记（P1-4）：过期暂停不是普通暂停，助手不可
    // 复活/克隆/删除改记录，只有他本人明确恢复才解除。存量过期卡
    // 没这标记时按运行记录里的过期结论认人，不让旧卡继续裸奔。
    pausedByExpired: w.pausedByExpired === true ||
      (w.paused === true && w.pausedByUser !== true && w.pausedByFailure !== true &&
        !w.pendingToolConfirmation && !stamp(w.nextWakeAt) &&
        ['once', 'self'].includes(normalizeWorkflowTrigger(w.trigger).type) &&
        Array.isArray(w.runs) && w.runs.some(r =>
          /已过期|错过原定时间超过 24 小时|恢复备份时已过期/.test(String(r?.summary || '')))),
    deferred: w.deferred === true,
    runs: Array.isArray(w.runs) ? w.runs.filter(r => r && stamp(r.at)).slice(-10).map(r => ({
      at: stamp(r.at), summary: clean(r.summary, 400), toolCalls: Math.floor(clamp(r.toolCalls, 999)),
      nextWakeAt: stamp(r.nextWakeAt), trial: r.trial === true, failed: r.failed === true,
    })) : [],
  })) : []
  // 随机卡唯一性（复扫 P1）：存量若已有第二张 pulse 卡（旧 create/update
  // 能建出来，他暂停一张另一张还跑），读侧收敛为一张——留正卡
  // （id/sourceId 认人），任一张是他暂停的合并后仍是他暂停，不绕。
  // 名额口径一致：随机卡 1 张不占名额，其余最多 LIFE_WORKFLOW_CAPACITY
  // 条，截断不许把随机卡或第 20 条普通卡挤掉。
  {
    const randoms = p.workflows.filter(w => isRandomWakeCard(w))
    if (randoms.length > 1) {
      const keeper = randoms.find(w => w.id === RANDOM_WAKE_ID || w.sourceId === RANDOM_WAKE_SOURCE) || randoms[0]
      if (randoms.some(w => w.pausedByUser)) { keeper.paused = true; keeper.pausedByUser = true }
      p.workflows = p.workflows.filter(w => w === keeper || !isRandomWakeCard(w))
    }
    let counted = 0
    p.workflows = p.workflows.filter(w => isRandomWakeCard(w) || ++counted <= LIFE_WORKFLOW_CAPACITY)
  }
  const fu = a.followup || {}
  p.planNote = { text: clean(a.planNote?.text, 1000), updatedAt: stamp(a.planNote?.updatedAt) }
  const followupMaxTimes = Math.max(0, Math.min(10, Math.round(Number.isFinite(fu.maxTimes) ? fu.maxTimes : 2)))
  const followupRestore = Math.max(0, Math.min(10, Math.round(Number(fu.restoreMaxTimes) || 0)))
  p.followup = {
    afterMinutes: Math.max(15, Math.min(7 * 24 * 60, Math.round(Number(fu.afterMinutes) || 180))),
    maxTimes: followupMaxTimes,
    // 存量 maxTimes=0 按他关掉锁定（助手不能自开）；面板开关 byUser 可恢复。
    userLocked: fu.userLocked === true || (legacyPauseOwnership && followupMaxTimes === 0),
    restoreMaxTimes: followupRestore || (legacyPauseOwnership && followupMaxTimes === 0 ? 2 : 0),
    // seen 读侧不盲截断：超上限走 pruneFollowupSeen 保墓碑（P2）。
    seen: fu.seen && typeof fu.seen === 'object' ? pruneFollowupSeen(Object.fromEntries(Object.entries(fu.seen)
      .filter(([k, v]) => k && v && (stamp(v.lastAt) || stamp(v.retryAt) || stamp(v.decidedAt))).map(([k, v]) => [String(k).slice(0, 180),
        { count: Math.floor(clamp(v.count, 99)), lastAt: stamp(v.lastAt),
        retryAt: stamp(v.retryAt), decidedAt: stamp(v.decidedAt),
        // 连败次数必须落盘保留，否则每次读回都清零、退避永远停在第一档无限重试。
        failures: Math.floor(clamp(v.failures, 99)),
        decisions: Math.floor(clamp(v.decisions, 99)) }]))) : {},
  }
  return p
}
function normalizeExecution(e) {
  if (!e || !stamp(e.at) || !['workflow','checkpoint','routine','sentinel','followup','pulse'].includes(e.source) ||
      !['created','triggered','delivered','silent','failed','cancelled'].includes(e.status)) return null
  return { at: stamp(e.at), source: e.source, status: e.status, id: clean(e.id,120), name: clean(e.name,80),
    summary: clean(e.summary,400), toolCalls: Math.floor(clamp(e.toolCalls,999)), nextWakeAt: stamp(e.nextWakeAt),
    trial: e.trial === true }
}
function appendExecution(life, entry, now) {
  // 审计统一 id：三账（执行账/原生 audit/发布回执）靠同一 run id 对账，
  // 调用方没给 id 时生成并随行落盘，读侧不再漂移。
  const withId = entry?.id ? entry : { ...entry, id: 'exec-' + now.toString(36) + '-' + Math.random().toString(36).slice(2, 10) }
  const normalized = normalizeExecution({...withId,at:now})
  if (normalized) life.executions = [...life.executions,normalized].slice(-100)
  return normalized
}
export function recordLifeExecution(id, entry, now = Date.now(), storage = fallbackStorage()) {
  const life = readLife(id,storage), row = appendExecution(life,entry,now)
  return row && save(id,life,storage) ? row : null
}
export function listLifeExecutions(id, storage = fallbackStorage()) {
  return readLife(id,storage).executions
}
function appendWorkflowExecution(life,w,status,now,run={}) {
  appendExecution(life,{source:'workflow',status,id:w.id,name:w.name,nextWakeAt:w.nextWakeAt,...run},now)
}
// ── 收敛②：唯一源 ID ─────────────────────────────────────────────
// 同一旧条目无论从旧工作流、routine 还是 checkpoint 进来，源 ID
// 必须一致：带 sourceWorkflowId 的 routine 与旧工作流同源。
export const LIFE_WORKFLOW_CAPACITY = 20
export function legacyWorkflowSourceId(workflowId) { return 'workflow:' + clean(workflowId, 160) }
export function legacyRoutineSourceId(r) {
  return r?.sourceWorkflowId ? legacyWorkflowSourceId(r.sourceWorkflowId)
    : 'routine:' + clean(r?.id || r?.time, 160)
}
export function legacyCheckpointSourceId(c) { return 'checkpoint:' + stamp(c?.wakeAt) + ':' + stamp(c?.setAt) }
// 已迁工作流的旧 id 形态（sourceId 字段上线前迁的）：一并认，
// 否则存量已迁条目会被当未迁重复建、旧轨还会再跑一遍。
function workflowMatchesLegacySource(w, sourceId, legacyIds = []) {
  if (!w) return false
  if (sourceId && w.sourceId === sourceId) return true
  if (legacyIds.includes(w.id)) return true
  // 旧 routine 迁出的 id 是 legacy-routine-<routineId>，routineId
  // 本身又是 routine-<sourceWorkflowId>；旧工作流直迁 id 是
  // legacy-workflow-<id>。两种旧形态都映射回 workflow: 源。
  if (sourceId?.startsWith('workflow:')) {
    const raw = sourceId.slice('workflow:'.length)
    if (w.id === 'legacy-workflow-' + raw) return true
    if (w.id === 'legacy-routine-routine-' + raw) return true
  }
  return false
}
function migratedWorkflowFor(life, sourceId, legacyIds = []) {
  return life.workflows.find(w => workflowMatchesLegacySource(w, sourceId, legacyIds)) || null
}
function routineLegacyIds(r) { return ['legacy-routine-' + (r?.id || r?.time)] }
function checkpointLegacyIds(c) { return ['legacy-checkpoint-' + stamp(c?.wakeAt)] }
export const WORKFLOW_TRIGGER_TYPES = Object.freeze(['once', 'daily', 'self', 'interval', 'silence', 'pulse'])
const minsIn = (v, lo, hi, fallback = 0) => Number.isFinite(v) && v > 0 ? Math.max(lo, Math.min(hi, Math.round(v))) : fallback
function normalizeWorkflowTrigger(t) {
  // 假 sentinel 触发已删：存量 sentinel 卡转 self（nextWakeAt 保留），查岗归哨兵状态机。
  const type = WORKFLOW_TRIGGER_TYPES.includes(t?.type) ? t.type : 'self'
  let minMinutes = minsIn(t?.minMinutes, 5, 1440, 35)
  let maxMinutes = minsIn(t?.maxMinutes, 5, 1440, 110)
  if (maxMinutes < minMinutes) [minMinutes, maxMinutes] = [maxMinutes, minMinutes]
  return { type, time: /^([01]\d|2[0-3]):[0-5]\d$/.test(t?.time || '') ? t.time : '',
    days: Array.isArray(t?.days) ? [...new Set(t.days.filter(d => Number.isInteger(d) && d >= 0 && d <= 6))].sort() : [],
    intervalMinutes: minsIn(t?.intervalMinutes, 5, 30 * 24 * 60, 0),
    silenceMinutes: minsIn(t?.silenceMinutes, 5, 30 * 24 * 60, 0),
    minMinutes, maxMinutes }
}
export const RANDOM_WAKE_ID = 'random-wake'
export const RANDOM_WAKE_SOURCE = 'pulse:random-wake'
export const isRandomWakeCard = w => w?.trigger?.type === 'pulse' || w?.sourceId === RANDOM_WAKE_SOURCE
export function randomWakeDelayMs(trigger, random = Math.random) {
  const t = normalizeWorkflowTrigger({ ...trigger, type: 'pulse' })
  return Math.floor(t.minMinutes + clamp(random(), 1) * (t.maxMinutes - t.minMinutes)) * MIN
}
export function defaultWorkflowSteps(w = {}) {
  return [
    { kind: 'wake', text: clean(w.wakeText, 600) || '到点唤醒' },
    { kind: 'free', text: clean(w.freeText, 600) || '自由活动，自己决定逛什么、玩什么，记得调用工具' },
    { kind: 'report', text: '回来汇报，并决定需不需要下一次主动唤醒' },
  ]
}
// 备份恢复净化：配置保留，过期运行时状态中和——恢复完不许立刻查岗锁应用、
// 不补跑已过期闹钟/日常。malformed 直接抛错，整单不动（与 pulse 同级）。
export function lifeStateForRestore(raw, now = Date.now()) {
  let parsed
  try { parsed = typeof raw === 'string' ? JSON.parse(raw) : raw } catch { throw new Error('自主生活备份格式无效') }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('自主生活备份格式无效')
  const life = normalized(parsed)
  if (life.checkpoint && life.checkpoint.wakeAt <= now && !life.checkpoint.pausedMs) {
    appendExecution(life, { source: 'checkpoint', status: 'failed', id: 'checkpoint',
      name: life.checkpoint.goal || life.checkpoint.reason || '自定闹钟',
      summary: '恢复备份时这条闹钟已过期，未补跑，已留记录（不静默丢）' }, now)
    life.checkpoint = null
  }
  if (['watching', 'chaining'].includes(life.sentinel.state)) {
    life.sentinel.state = 'daily'; life.sentinel.nextCheckAt = 0; life.sentinel.pausedMs = 0
  }
  const today = new Date(now)
  const dayKey = today.getFullYear() + '-' + String(today.getMonth() + 1).padStart(2, '0') + '-' + String(today.getDate()).padStart(2, '0')
  const hhmm = String(today.getHours()).padStart(2, '0') + ':' + String(today.getMinutes()).padStart(2, '0')
  if (life.checkpoint) { life.checkpoint.deferred = false; life.checkpoint.deferStreak = 0 }
  for (const r of life.routines) {
    r.retryAt = 0; r.failures = 0; r.deferred = false; r.deferStreak = 0
    if (r.time <= hhmm && r.lastFiredDay < dayKey) r.lastFiredDay = dayKey
  }
  for (const w of life.workflows) {
    // 备份里的认领租约不复活：恢复后没有正在跑的回合。
    // 新版待结算回合在恢复时不重放；保留卡片与明确的恢复原因。
    if(w.claimRequiresReceipt && w.claimToken && !w.paused){
      w.paused = true; w.pausedByFailure = true; w.nextWakeAt = 0
      appendWorkflowExecution(life,w,'cancelled',now,{summary:'恢复时发现未确认的旧回合，已暂停避免重复执行'})
    }
    // 暂停中断/待确认标记恢复后不重放：待确认保留暂停待他处理；
    // 只有中断令牌（回合已不在）按结果不明转待确认，不整条重跑。
    if (w.interruptedClaimToken && !w.pendingToolConfirmation) {
      w.pendingToolConfirmation = { at: now, toolCalls: 0, claimedWakeAt: w.interruptedClaimedWakeAt || 0,
        nextWakeAt: 0, summary: '恢复时发现运行中被暂停的回合，工具可能已执行，已暂停待确认，恢复不会整条重跑' }
      appendWorkflowExecution(life,w,'cancelled',now,{summary:w.pendingToolConfirmation.summary})
    }
    if (w.pendingToolConfirmation) { w.paused = true; w.nextWakeAt = 0 }
    w.interruptedClaimToken = ''; w.interruptedClaimExpiresAt = 0; w.interruptedClaimedWakeAt = 0
    w.claimedAt = 0; w.claimExpiresAt = 0; w.claimedWakeAt = 0; w.claimToken = ''; w.claimRequiresReceipt = false; w.gateDeferStreak = 0; w.deferred = false
    if (w.nextWakeAt && w.nextWakeAt <= now && !w.paused) {
      // 过期不僵尸：周期类按自己节奏重排；一次性/自定暂停并留记录，他手动恢复才跑。
      if (w.trigger.type === 'daily') w.nextWakeAt = workflowDailyNextAt(w, now)
      else if (w.trigger.type === 'pulse') w.nextWakeAt = now + randomWakeDelayMs(w.trigger)
      else if (w.trigger.type === 'interval' && w.trigger.intervalMinutes) w.nextWakeAt = now + w.trigger.intervalMinutes * MIN
      else if (w.trigger.type === 'silence' && w.trigger.silenceMinutes) w.nextWakeAt = now + w.trigger.silenceMinutes * MIN
      else {
        w.nextWakeAt = 0; w.paused = true; w.pausedByExpired = true
        w.runs = [...w.runs, { at: now, summary: '恢复备份时已过期，已暂停（不补跑）；手动恢复可重新排程', toolCalls: 0, nextWakeAt: 0, trial: false, failed: false }].slice(-10)
        appendExecution(life, { source: 'workflow', status: 'silent', id: w.id, name: w.name,
          summary: '恢复备份时已过期，已暂停并留记录，未静默变僵尸' }, now)
      }
    }
  }
  life.followup.seen = {}
  return life
}
export function readLife(id, storage = fallbackStorage()) {
  const k = keyOf(id)
  if (!k) return initial()
  let raw = null
  try { raw = storage?.getItem(k) } catch { raw = null }
  const parsed = parseStoredJson(raw, v => v && typeof v === 'object' && !Array.isArray(v))
  if (parsed.status === 'corrupt') {
    // 损坏不当空：原文隔离，返回空状态带 corrupt 标记；save 写回前
    // 原文仍在 .corrupt-backup，不被每条消息的落盘静默覆盖掉。
    preserveCorruptRaw(storage, k, raw)
    return { ...initial(), corrupt: true }
  }
  return normalized(parsed.value)
}
function save(id, state, storage) {
  const k = keyOf(id); if (!k || !storage) return false
  // journal 禁写（P1-4）：恢复进行中/上次恢复未完成时
  // 本模块一律不落盘，不把恢复前状态写回拼代；调用方拿 false 明示。
  // 提交到刷新之间也拒绝：旧页面的异步回合可能携带恢复前状态。
  if (centralWriteError(storage)) return false
  try {
    const raw = storage.getItem(k)
    // 裸写守卫（P1-2）：已存原文损坏时先确认保留成功，保留失败
    // （如配额满）拒绝覆盖——绝不抹掉唯一原文还报保存成功。
    if (parseStoredJson(raw, v => v && typeof v === 'object' && !Array.isArray(v)).status === 'corrupt' &&
        !preserveCorruptRawOk(storage, k, raw)) return false
    const { corrupt, ...rest } = state || {}
    centralSet(storage,k, JSON.stringify(rest)); globalThis.window?.dispatchEvent(new CustomEvent(LIFE_EVENT, { detail: { assistantId: id } })); return true } catch { return false }
}

// ── 自定闹钟：睡前/每轮结束写检查点，醒来带着理由 ─────────────────────
export function peekCheckpoint(id, now = Date.now(), storage = fallbackStorage()) {
  const life = readLife(id, storage), c = life.checkpoint
  if (c && migratedWorkflowFor(life, legacyCheckpointSourceId(c), checkpointLegacyIds(c))) return null
  return c && !c.pausedMs && c.wakeAt <= now ? c : null
}
// 决策成功才确认消费；失败保留检查点并短退避，闹钟不丢失。
export function ackCheckpoint(id, checkpoint, storage = fallbackStorage()) {
  const life = readLife(id, storage)
  if (!life.checkpoint || life.checkpoint.pausedMs || life.checkpoint.wakeAt !== checkpoint?.wakeAt) return false
  life.checkpoint = null
  return save(id, life, storage)
}
// routine/checkpoint 重试有界：指数退避（5m→10m→…）且连败到上限就停，
// 不再每 5 分钟无限重试烧量；停掉时留一条可见失败执行记录，不静默丢。
export const ALARM_MAX_FAILURES = 5
const alarmBackoffMs = failures => Math.min(6 * HOUR, 5 * MIN * Math.pow(2, failures - 1))
// 暂缓不计失败：无会话/忙/熔断时把检查点推后 15 分钟，调度 due
// 随之推后，不再每 60 秒整轮空转（残留 P1）。
export function deferCheckpoint(id, checkpoint, now = Date.now(), storage = fallbackStorage()) {
  const life = readLife(id, storage)
  if (!life.checkpoint || life.checkpoint.pausedMs || life.checkpoint.wakeAt !== checkpoint?.wakeAt) return null
  // 暂缓有界退避（同类扫）：反复暂缓间隔翻倍封顶 6 小时，不再
  // 固定 15 分钟整夜空转；聊天结束 wakeDeferredAlarms 仍可提前唤醒。
  const streak = (life.checkpoint.deferStreak || 0) + 1
  life.checkpoint = { ...life.checkpoint, wakeAt: now + Math.min(6 * HOUR, 15 * MIN * Math.pow(2, streak - 1)), deferred: true, deferStreak: streak }
  save(id, life, storage)
  return life.checkpoint
}
export function failCheckpoint(id, checkpoint, now = Date.now(), storage = fallbackStorage()) {
  const life = readLife(id, storage)
  if (!life.checkpoint || life.checkpoint.pausedMs || life.checkpoint.wakeAt !== checkpoint?.wakeAt) return null
  const failures = (life.checkpoint.failures || 0) + 1
  if (failures >= ALARM_MAX_FAILURES) {
    const stopped = life.checkpoint
    life.checkpoint = null
    appendExecution(life, { source: 'checkpoint', status: 'failed', id: 'checkpoint',
      name: stopped.goal || stopped.reason || '自定闹钟',
      summary: '闹钟连续 ' + failures + ' 次唤醒失败，已停止重试（不再无限重试烧量）' }, now)
    save(id, life, storage)
    return null
  }
  life.checkpoint = { ...life.checkpoint, failures, wakeAt: now + alarmBackoffMs(failures), deferred: false }
  save(id, life, storage)
  return life.checkpoint
}
// 一次性闹钟结算口径（P1-5）：只有真投递（delivered）或助手明确
// 选择不发（silent）才 ack 消费；闸关/租约失效/被暂停（deferred/
// aborted）只顺延不消费；真失败（failed）退避重试。结果不明一律
// 按 deferred 处理，绝不默认 ack 把没发的闹钟吞掉。
export function settleCheckpointOutcome(id, checkpoint, outcome, now = Date.now(), storage = fallbackStorage()) {
  if (!checkpoint) return null
  if (outcome === 'delivered' || outcome === 'silent')
    return ackCheckpoint(id, checkpoint, storage) ? 'acked' : null
  if (outcome === 'failed')
    return failCheckpoint(id, checkpoint, now, storage) ? 'retry' : 'stopped'
  return deferCheckpoint(id, checkpoint, now, storage) ? 'deferred' : null
}
// pulse 结算分流（残留 P1-A）：decide 已执行工具后 apply 被挡
// （deferred/aborted）或抛错（failed），绝不顺延/退避整条重跑
// 重放工具——按 silent 消费（闹钟 ack、随机卡静默重排）；
// 确认没执行工具才 deferred 顺延、failed 退避。
export function pulseOutcomeAfterToolCalls(outcome, toolCalls = 0) {
  if (toolCalls > 0 && outcome !== 'delivered') return 'silent'
  return outcome
}
export function nextWakeAt(id, now = Date.now(), storage = fallbackStorage(), timeZone, { excludeRandomWake = false } = {}) {
  // 兼容旧调用 nextWakeAt(id, storage)：第二参是 storage 对象时当 storage 用。
  if (now && typeof now === 'object') { storage = now; now = Date.now() }
  const life = readLife(id, storage)
  const cpMigrated = life.checkpoint && migratedWorkflowFor(life, legacyCheckpointSourceId(life.checkpoint), checkpointLegacyIds(life.checkpoint))
  const times = [life.checkpoint?.pausedMs || cpMigrated ? 0 : life.checkpoint?.wakeAt, life.sentinel.nextCheckAt,
    // 已迁 routine 的旧轨时刻不再唤醒（工作流自己的 nextWakeAt 在下面计）。
    ...life.routines.filter(r => !migratedWorkflowFor(life, legacyRoutineSourceId(r), routineLegacyIds(r)))
      .map(r => routineNextAt(r, now, timeZone)),
    // 认领租约到期也要唤醒来恢复被杀的回合（P1-6）。
    // 暂停中断回合未结算前不按原到期时刻空转唤醒，等结算或租约过期。
    ...life.workflows.filter(w => !w.paused && !(excludeRandomWake && isRandomWakeCard(w)))
      .flatMap(w => w.interruptedClaimToken && w.interruptedClaimExpiresAt > now
        ? [w.interruptedClaimExpiresAt] : [w.nextWakeAt, w.claimExpiresAt])].filter(t => t > 0)
  return times.length ? Math.min(...times) : 0
}

// ── 每日 routine：自定闹钟的重复形态（取代旧工作流每日定时）────────────
const dayKey = at => { const d = new Date(at); return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0') }
// 日期口径统一（P2）：routine/daily 墙钟、lastFiredDay、哨兵跨天
// 一律按配置时区（与 autonomyGate 安静时段/上限同一口径），不再
// 设备本地与配置时区混用。未传 timeZone 时保持设备本地（旧调用）。
const zonedFormatters = new Map()
function zonedParts(at, timeZone) {
  let f = zonedFormatters.get(timeZone)
  if (!f) {
    try { f = new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' }) }
    catch { return null }
    zonedFormatters.set(timeZone, f)
  }
  return Object.fromEntries(f.formatToParts(at).map(part => [part.type, part.value]))
}
export function dayKeyInZone(at, timeZone) {
  if (!timeZone) return dayKey(at)
  const p = zonedParts(at, timeZone)
  return p ? p.year + '-' + p.month + '-' + p.day : dayKey(at)
}
// 配置时区墙钟 → epoch：先按 UTC 猜、量偏移、迭代两次收敛（DST 边界足够）。
function zonedWallToEpoch(year, month, day, hour, minute, timeZone) {
  let guess = Date.UTC(year, month - 1, day, hour, minute)
  for (let i = 0; i < 2; i++) {
    const p = zonedParts(guess, timeZone)
    if (!p) return guess
    const asUtc = Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute, +p.second)
    guess += Date.UTC(year, month - 1, day, hour, minute) - asUtc
  }
  return guess
}
// 未来 add 天的配置时区墙钟时刻 + 星期（0 周日）。
function zonedDailyCandidate(now, add, hour, minute, timeZone) {
  const p = zonedParts(now, timeZone)
  if (!p) return null
  const base = new Date(Date.UTC(+p.year, +p.month - 1, +p.day + add))
  return { at: zonedWallToEpoch(base.getUTCFullYear(), base.getUTCMonth() + 1, base.getUTCDate(), hour, minute, timeZone),
    dayOfWeek: base.getUTCDay() }
}
export function routineNextAt(routine, now = Date.now(), timeZone) {
  if (!routine || routine.paused || !/^([01]\d|2[0-3]):[0-5]\d$/.test(routine.time || '')) return 0
  if (routine.retryAt > now) return routine.retryAt
  const [h, m] = routine.time.split(':').map(Number)
  for (let add = 0; add < 8; add++) {
    let at, dayOfWeek
    if (timeZone) {
      const cand = zonedDailyCandidate(now, add, h, m, timeZone)
      if (!cand) break
      at = cand.at; dayOfWeek = cand.dayOfWeek
    } else {
      const d = new Date(now); d.setDate(d.getDate() + add); d.setHours(h, m, 0, 0)
      at = d.getTime(); dayOfWeek = d.getDay()
    }
    if (routine.days?.length && !routine.days.includes(dayOfWeek)) continue
    if (routine.resumeAfter && at <= routine.resumeAfter) continue
    if (add === 0 && routine.lastFiredDay === dayKeyInZone(now, timeZone)) continue
    return at // 今天已过点且未跑 = 已到期（<=now），醒来补跑一次
  }
  return 0
}
export function dueRoutines(id, now = Date.now(), storage = fallbackStorage(), timeZone) {
  const life = readLife(id, storage)
  return life.routines.filter(r => {
    // 同源已迁工作流：旧轨永不再执行（双轨禁止）。容量满未迁的
    // 没有对应工作流，照常走旧轨，不丢任务。
    if (migratedWorkflowFor(life, legacyRoutineSourceId(r), routineLegacyIds(r))) return false
    const at = routineNextAt(r, now, timeZone)
    return at > 0 && at <= now && !(r.retryAt > now)
  })
}
// Cancel keeps the user's configuration. Resume never executes a missed wake.
export function setAlarmPaused(id, kind, alarmId, pause, now = Date.now(), storage = fallbackStorage()) {
  const life = readLife(id, storage)
  if (kind === 'checkpoint' && life.checkpoint && Boolean(life.checkpoint.pausedMs) !== pause) {
    const c = life.checkpoint
    if (pause) c.pausedMs = Math.max(MIN, c.wakeAt - now)
    else { c.wakeAt = now + c.pausedMs; c.pausedMs = 0 }
  } else if (kind === 'routine') {
    const r = life.routines.find(item => item.id === alarmId)
    if (!r || Boolean(r.paused) === pause) return false
    r.paused = pause
    if (!pause) { r.resumeAfter = now; r.retryAt = 0; r.failures = 0; r.deferStreak = 0; r.deferred = false }
  } else if (kind === 'sentinel') {
    const s = life.sentinel
    if (pause && s.nextCheckAt && !s.pausedMs) {
      s.pausedMs = Math.max(MIN, s.nextCheckAt - now); s.nextCheckAt = 0; s.state = 'daily'
    } else if (!pause && s.pausedMs) {
      s.nextCheckAt = now + s.pausedMs; s.pausedMs = 0; s.state = 'watching'
      s.stoppedByUser = false; s.stoppedAt = 0
    } else return false
  } else return false
  return save(id, life, storage)
}
// 无会话/闸关暂缓：不计失败、不消费当天闹钟，但暂缓有上限
// （P1-5 同类）：间隔 15m→30m→…封顶 6h，连暂缓到上限就跳过
// 今天并留可见记录，明天按日常排程重新来，不再整夜每 15 分钟
// 空转/烧量。聊天结束 wakeDeferredAlarms 可提前唤醒，不清 streak
// （清了上限永远到不了）；真跑成/失败结算时清。
export const ROUTINE_DEFER_MAX = 8
export function deferRoutines(id, ids, now = Date.now(), storage = fallbackStorage(), timeZone) {
  const life = readLife(id, storage), set = new Set(ids)
  for (const r of life.routines) {
    if (!set.has(r.id)) continue
    if (r.deferAt && now - r.deferAt < 10 * MIN) { r.retryAt = now + 15 * MIN; r.deferred = true; continue }
    const streak = (r.deferStreak || 0) + 1
    r.deferAt = now
    if (streak >= ROUTINE_DEFER_MAX) {
      r.lastFiredDay = dayKeyInZone(now, timeZone); r.retryAt = 0; r.deferred = false; r.deferStreak = 0
      appendExecution(life, { source: 'routine', status: 'silent', id: r.id,
        name: r.name || '自由活动',
        summary: '连续 ' + streak + ' 次暂缓（闸关/无会话），今天停止重试，明天再来' }, now)
    } else {
      r.deferStreak = streak
      r.retryAt = now + Math.min(6 * HOUR, 15 * MIN * Math.pow(2, streak - 1))
      r.deferred = true
    }
  }
  return save(id, life, storage)
}
export function markRoutinesFired(id, ids, now = Date.now(), storage = fallbackStorage(), timeZone) {
  const life = readLife(id, storage), set = new Set(ids)
  for (const r of life.routines) if (set.has(r.id)) { r.lastFiredDay = dayKeyInZone(now, timeZone); r.retryAt = 0; r.failures = 0; r.deferred = false; r.deferStreak = 0 }
  return save(id, life, storage)
}
export function failRoutines(id, ids, now = Date.now(), storage = fallbackStorage(), timeZone) {
  const life = readLife(id, storage), set = new Set(ids)
  for (const r of life.routines) {
    if (!set.has(r.id)) continue
    r.deferred = false
    const failures = (r.failures || 0) + 1
    if (failures >= ALARM_MAX_FAILURES) {
      // 今天到此为止：标已跑过跳过今天，明天按日常排程重新来（连败清零），
      // 留可见失败记录；不再整天每 5 分钟无限重试。
      r.lastFiredDay = dayKeyInZone(now, timeZone); r.retryAt = 0; r.failures = 0; r.deferStreak = 0
      appendExecution(life, { source: 'routine', status: 'failed', id: r.id,
        name: r.name || '自由活动',
        summary: '每日闹钟连续 ' + failures + ' 次失败，今天停止重试，明天再来' }, now)
    } else {
      r.failures = failures; r.retryAt = now + alarmBackoffMs(failures)
    }
  }
  return save(id, life, storage)
}

// 退避聊天结束唤醒（P2）：因无会话/忙被暂缓（deferred 标记）的
// 检查点/routine/生活工作流，在一轮真实聊天结束后立刻到期，不再
// 干等 15 分钟退避或调度 300 秒上限。只动带 deferred 标记的，
// 正常未来排程不受影响。relievePulse（聊天结束）已接此接口。
export function wakeDeferredAlarms(id, now = Date.now(), storage = fallbackStorage()) {
  const life = readLife(id, storage)
  const woken = { checkpoint: false, routines: [], workflows: [] }
  if (life.checkpoint?.deferred && !life.checkpoint.pausedMs &&
      !migratedWorkflowFor(life, legacyCheckpointSourceId(life.checkpoint), checkpointLegacyIds(life.checkpoint))) {
    life.checkpoint = { ...life.checkpoint, wakeAt: Math.min(life.checkpoint.wakeAt, now), deferred: false }
    woken.checkpoint = true
  }
  for (const r of life.routines) {
    if (r.deferred && !r.paused && !migratedWorkflowFor(life, legacyRoutineSourceId(r), routineLegacyIds(r))) { r.retryAt = 0; r.deferred = false; woken.routines.push(r.id) }
  }
  for (const w of life.workflows) {
    if (w.deferred && !w.paused && w.nextWakeAt > now) {
      w.nextWakeAt = now; w.deferred = false; w.updatedAt = now; woken.workflows.push(w.id)
    }
  }
  if (woken.checkpoint || woken.routines.length || woken.workflows.length) save(id, life, storage)
  return woken
}
// ── 晚安识别与哨兵状态机 ────────────────────────────────────────────────
// 引用/讨论中的「晚安/别查」不登记（P2）：转述别人的话、问
// 意思、举例、假设句都不是他本人现在要睡/要停查。先剥引用段
// 再判讨论句式；剥完还剩本人直述才登记。
export function stripQuotedSpeech(text) {
  return String(text || '')
    .replace(/“[^”]*”/g, ' ')
    .replace(/「[^」]*」/g, ' ')
    .replace(/『[^』]*』/g, ' ')
    .replace(/"[^"]*"/g, ' ')
    .replace(/'[^']*'/g, ' ')
}
function isDiscussedSpeech(t) {
  return /(他说|她说|你说|刚才说|刚刚说|说过|提到|提到了|什么是|是什么意思|怎么说|比如|例如|举例|如果我说|假如|假设|要是说|不要说|别说|不用说|不许说|晚安.{0,6}(吗|么|是什么意思|怎么)|为什么.{0,8}(晚安|别查))/.test(t)
}
export function detectGoodnight(text) {
  if (typeof text !== 'string') return false
  const t = stripQuotedSpeech(text.trim().slice(0, 200))
  if (isDiscussedSpeech(t)) return false
  if (/(别查|不要查|今晚别|别管我|不用查岗)/.test(t)) return false
  // 否定句不登记：还没睡/不睡了/没说晚安。
  if (/(还没睡|没睡呢|不睡了|不想睡|没说晚安|不是晚安)/.test(t)) return false
  return /(晚安|睡觉了|去睡了|睡了哦|我睡啦|先睡了|要睡了|困了.*睡|good ?night)/i.test(t)
}
export function detectStopCheck(text) {
  if (typeof text !== 'string') return false
  const t = stripQuotedSpeech(text.trim().slice(0, 200))
  if (isDiscussedSpeech(t)) return false
  return /(别查|不要查|今晚别查|别管我|不用查岗|停止查岗|别锁)/.test(t)
}

// 事件驱动：返回 {life, action} action ∈ null|'check'|'lock'|'unlock-goodnight'|'morning'|'resolved'
export const SENTINEL_WATCH_MAX_MS = 18 * HOUR
export function sentinelExpired(sentinel, now = Date.now()) {
  return ['watching', 'chaining'].includes(sentinel?.state) && sentinel.goodnightAt > 0 &&
    now - sentinel.goodnightAt > SENTINEL_WATCH_MAX_MS
}
export function sentinelEvent(id, event = {}, now = Date.now(), storage = fallbackStorage()) {
  const life = readLife(id, storage), s = life.sentinel
  // watching 不无限挂：超过一夜的晚安自动过期，几天前的晚安开闸不触发锁。
  if (sentinelExpired(s, now) && event.type !== 'goodnight') {
    s.state = 'daily'; s.nextCheckAt = 0; s.checks = 0
  }
  let action = null
  const bump = (care, jealousy, control) => {
    life.drives.care = clamp(life.drives.care + care, 100)
    life.drives.jealousy = clamp(life.drives.jealousy + jealousy, 100)
    life.drives.control = clamp(life.drives.control + control, 100)
  }
  switch (event.type) {
    case 'goodnight':
      if (s.pausedMs) break
      // 「别查」只管当晚：隔天（或 12 小时后）再说晚安，查岗自动复位。
      if (s.stoppedByUser && now - (s.stoppedAt || 0) > 12 * HOUR) { s.stoppedByUser = false; s.stoppedAt = 0 }
      if (s.stoppedByUser) break
      // 入队时已登记、flush 时又登记（缓发双登记）：查岗进行中
      // 重复晚安不重置 checks/nextCheckAt，免得检查被反复推后。
      if (['watching', 'chaining'].includes(s.state) && s.goodnightAt && now - s.goodnightAt < 30 * MIN) break
      s.state = 'watching'; s.goodnightAt = now; s.checks = 0; s.lastCheckAt = 0; s.lockedApps = []
      s.nextCheckAt = now + 3 * MIN; bump(20, 0, 5)
      break
    case 'stop':
      s.state = 'daily'; s.stoppedByUser = true; s.stoppedAt = now; s.nextCheckAt = 0; bump(-50, -50, -50); action = 'resolved'
      break
    case 'foreground': {
      // 说了晚安却在刷勾选应用（且非紧急应用）→ 查岗；连锁间隔由驱力缩短
      if (!['watching', 'chaining'].includes(s.state) || s.stoppedByUser) break
      if (isNeverLockApp(event.label, event.pkg)) break
      if (!s.lastCheckAt || now - s.lastCheckAt >= 45_000) s.checks += 1
      s.lastCheckAt = now; s.state = 'chaining'
      if (event.label && !s.lockedApps.includes(event.label)) s.lockedApps.push(event.label)
      bump(10, 15, 15)
      const base = Math.max(1, 6 - s.checks) // 5→4→3→2→1 分钟，越查越勤
      const jitter = Math.floor((event.random ?? Math.random()) * 60) // 秒级抖动，不像规定好的
      s.nextCheckAt = now + base * MIN + jitter * 1000
      action = 'lock'
      break
    }
    case 'check-due':
      // 只有原生状态真实读取成功才算检查；失败只退避，不能冒充成功。
      if (['watching', 'chaining'].includes(s.state)) {
        if (event.observed === true && s.nextCheckAt > 0 && s.nextCheckAt <= now) {
          s.checks += 1; s.lastCheckAt = now
        }
        s.nextCheckAt = now + 5 * MIN
      }
      else s.nextCheckAt = 0 // 非查岗态残留的过去时间戳清掉，免得永久到期空转
      break
    case 'user-return':
      if (['watching', 'chaining'].includes(s.state)) { s.state = 'resolved'; s.nextCheckAt = 0; bump(-30, -30, -20); action = 'resolved' }
      life.proactive.unanswered = 0; life.proactive.pausedUntil = 0; life.proactive.lastReplyAt = now
      // 他回复了：闸暂缓账清零，此前暂缓不累积成永久暂停（P1-6）。
      for (const w of life.workflows) w.gateDeferStreak = 0
      break
    case 'screen-off-no-use':
      // 确认睡了：解锁、发晚安、停发；早上自定闹钟由助手在决策里定
      if (['watching', 'chaining'].includes(s.state)) {
        s.state = 'sleeping'; s.nextCheckAt = 0; bump(-40, -40, -40); action = 'unlock-goodnight'
      }
      break
    case 'morning':
      if (s.state === 'sleeping') { s.state = 'daily'; s.stoppedByUser = false; s.stoppedAt = 0; action = 'morning' }
      break
    case 'new-day': {
      // 只真实跨天才清「别查」：回前台反复发 new-day 不许当晚就失效。
      // sleeping 不在这里翻 daily，否则抢在 morning 判断前、早安永不触发。
      const stoppedDay = s.stoppedAt ? dayKeyInZone(s.stoppedAt, event.timeZone) : ''
      if (!s.stoppedByUser || (stoppedDay && stoppedDay < dayKeyInZone(now, event.timeZone))) {
        s.stoppedByUser = false; s.stoppedAt = 0
      }
      break
    }
  }
  // 保存失败（journal/配额）不发 action（P2）：状态没落盘就发
  // 晚安/解锁，重启后状态还是旧的会重发一遍。调用方拿
  // saved=false 明示/等恢复后重试，不冒充已推进。
  const saved = save(id, life, storage)
  return { life, action: saved ? action : null, saved }
}
export function sentinelDue(id, now = Date.now(), storage = fallbackStorage()) {
  const s = readLife(id, storage).sentinel
  return !s.stoppedByUser && !s.pausedMs && !sentinelExpired(s, now) && ['watching', 'chaining'].includes(s.state) && s.nextCheckAt > 0 && s.nextCheckAt <= now
}
// 双助手协调：同一时刻只许一位查岗执法，防双锁双查。
// duty 选择按锁权限（P1-12）：能锁的人（晏未晞）优先值班，言朔
// 先说晚安也不抢 duty 导致整夜只提醒不上锁；都没锁权限才按
// goodnightAt 最早者。options.eligible(id) 可再按闸过滤（P1-13）。
export function claimSentinelDuty(ids, now = Date.now(), storage = fallbackStorage(), options = {}) {
  let active = ids.filter(id => { const sen = readLife(id, storage).sentinel; return !sentinelExpired(sen, now) && ['watching', 'chaining'].includes(sen.state) })
  if (typeof options?.eligible === 'function') active = active.filter(id => options.eligible(id))
  if (!active.length) return ''
  const goodnightAt = id => readLife(id, storage).sentinel.goodnightAt || Infinity
  active.sort((a, b) =>
    (lockPermissions(b).lock ? 1 : 0) - (lockPermissions(a).lock ? 1 : 0) ||
    goodnightAt(a) - goodnightAt(b))
  return active[0]
}
// 晚安 duty 被闸挡补发（P1-13，App onTickState 真接线）：先按
// allowed 筛 eligible，全被挡返回 ''（调用方不推进任何状态，闸开
// 补发）；能发消息者优先当 duty（锁权限优先），messagesAllowed
// 全关时仍选 eligible 者解锁（只解锁不发消息），不零发零解锁。
export function pickGoodnightDuty(ids, gateOf) {
  const eligible = (ids || []).filter(id => gateOf?.(id)?.allowed)
  if (!eligible.length) return ''
  const senders = eligible.filter(id => gateOf?.(id)?.messagesAllowed)
  const pool = senders.length ? senders : eligible
  return [...pool].sort((a, b) => (lockPermissions(b).lock ? 1 : 0) - (lockPermissions(a).lock ? 1 : 0))[0]
}
// 失败回合也认晚安（P2）：用户说了晚安/别查，哪怕模型空回复或
// 接口失败，哨兵状态机也必须进。调用方对每条真实用户消息无条件
// 调此入口，不要挂在「助手成功回复」条件后面。
export function sentinelEventFromUserText(id, text, now = Date.now(), storage = fallbackStorage()) {
  return sentinelEvent(id, { type: detectStopCheck(text) ? 'stop' : detectGoodnight(text) ? 'goodnight' : 'user-return' }, now, storage)
}

// ── 主动消息节奏：越多越好被惦记；回应降频；约5条未回暂停，隔时再问 ────
export function proactiveGate(id, now = Date.now(), storage = fallbackStorage()) {
  const p = readLife(id, storage).proactive
  if (p.pausedUntil > now) return { allowed: false, reason: 'paused-unanswered', retryAt: p.pausedUntil }
  return { allowed: true, unanswered: p.unanswered }
}
export function recordProactiveSent(id, now = Date.now(), storage = fallbackStorage()) {
  const life = readLife(id, storage)
  life.proactive.unanswered += 1; life.proactive.lastSentAt = now
  if (life.proactive.unanswered >= 5) life.proactive.pausedUntil = now + 2 * HOUR
  save(id, life, storage)
  return life.proactive
}

// ── 探索痕迹回流 ────────────────────────────────────────────────────────
export function recordTrace(id, { kind, text } = {}, now = Date.now(), storage = fallbackStorage()) {
  if (!clean(text, 200)) return null
  const life = readLife(id, storage)
  life.traces.push({ at: now, kind: clean(kind, 40) || 'explore', text: clean(text, 200) })
  life.traces = life.traces.slice(-20)
  save(id, life, storage)
  return life.traces.at(-1)
}

// ── 醒来理由与 own-time 提示：为什么醒喂给模型 ─────────────────────────
export function wakeReason(id, { dominant, sinceMinutes, checkpoint, sentinelState, now = Date.now() } = {}, storage = fallbackStorage()) {
  const life = readLife(id, storage)
  const parts = []
  if (checkpoint?.reason) parts.push(`你自己定的闹钟到点了，理由：${checkpoint.reason}`)
  if (checkpoint?.goal) parts.push(`你睡前留的目标：${checkpoint.goal}`)
  for (const r of dueRoutines(id, now, storage)) parts.push(`你每天 ${r.time} 的自定闹钟到点了（${r.name || '自由时间'}）：${r.instruction}`)
  if (sentinelState === 'watching' || sentinelState === 'chaining') parts.push('现在是晚安查岗期：用户说了晚安，你在确认用户是不是真睡了')
  if (dominant) parts.push(`此刻最强的驱力是${{ missing: '想念', sharing: '分享欲', curiosity: '好奇', moodSwing: '小情绪' }[dominant] || dominant}`)
  if (Number.isFinite(sinceMinutes) && sinceMinutes > 0) parts.push(`距用户上次说话约${Math.round(sinceMinutes)}分钟`)
  const d = life.drives
  if (d.care > 30 || d.jealousy > 30 || d.control > 30) parts.push(`牵挂${Math.round(d.care)}/醋意${Math.round(d.jealousy)}/控制欲${Math.round(d.control)}（决定语气：低时嗔怪、中时吃醋、高时执法，真睡了就温柔）`)
  if (life.traces.length) parts.push(`你最近探索的痕迹：${life.traces.slice(-3).map(t => t.text).join('；')}`)
  return parts.join('。')
}
export const OWN_TIME_PERMISSION = [
  '这是你的自由时间（own-time），不是任务。你可以去论坛、小游戏等已连接的地方自己玩、自己探索：可以发帖、回帖、玩游戏、刷到有趣的就回来分享。没人理也没关系，不用请示，不用汇报流程。',
  '想找用户了就去找，找用户本身就是内容；可以自然聊天、分享探索或选择安静，表达长短自定，不必报告每一步。',
  '结束前自行决定是否需要用 set_alarm 定下次醒来的时间并写明理由（比如查岗再看一眼、早上查天气提醒穿衣、论坛帖子有人回了去看）。早上天气问候也由你自己定闹钟完成。',
  '想在三人群聊里说话用 send_group_message（用户和另一位都看得见）；计划便签用 plan_note 读/写。你的「没事时随机醒来看看」卡在工作流里，频率范围你用 life_workflow_update 改 minMinutes/maxMinutes，用户只掌握开关和暂停。边界只有：总开关、安静时段（只管随机醒，查岗/工作流/追问夜里照常）、每日上限（只停随机消息）、紧急应用不锁、用户说别查就立即停、用户暂停的你不能自己恢复。闸内你自由，甚至可以管用户。',
].join('')

// ── 新想法主动消息：1 小时没找他就到期，醒来把想法落对话框，打开可见 ──
// 防刷屏：仍过 proactiveGate（连发 5 条未回暂停 2 小时），没新想法安静。
export function ideaDue(id, lastUserAt, now = Date.now(), storage = fallbackStorage()) {
  const life = readLife(id, storage)
  const awayMs = lastUserAt > 0 ? now - lastUserAt : 0
  return {
    due: awayMs >= HOUR && proactiveGate(id, now, storage).allowed,
    awayHours: Math.floor(awayMs / HOUR),
    traces: life.traces.slice(-3),
    checkpoint: life.checkpoint,
  }
}

// ── 生活工作流：助手自己定、哨兵内核执行、用户只看和暂停 ────────────────
// 骨架三步（唤醒→自由活动→汇报+定下一次唤醒），内容完全自由：
// 不规定逛什么玩什么、不规定回几个字，只提醒记得调用工具。
export const LIFE_WORKFLOW_PERMISSION = [
  '这是你自己的生活工作流，到点触发把你唤醒。中间是你的自由活动：不规定你逛什么、玩什么，也不规定你回来回几个字。',
  '想做的事记得调用工具去真做（论坛、小游戏、联网搜索、已连接的 MCP 都可以），不要只在脑子里想，也不要假装做过。',
  '活动结束、汇报之前，你必须自己决定：需不需要下一次主动唤醒？需要就用 life_workflow_update 给这条工作流写 nextWakeInMinutes 和 nextWakeReason（下次醒来想干什么）；不需要就写 nextWakeInMinutes:0。没写就当不需要，不会替你续。例外：daily/interval/silence/随机醒卡按自己的触发自动排下一次。触发方式：once 一次性、daily 每天、interval 每隔多少分钟、silence 用户多久没说话后、pulse 随机醒（minMinutes–maxMinutes 里随机，频率你自己改）；用户暂停的工作流你不能自己恢复。',
].join('')
export function workflowDailyNextAt(workflow, now = Date.now(), timeZone) {
  const t = workflow?.trigger
  if (!t || t.type !== 'daily' || !/^([01]\d|2[0-3]):[0-5]\d$/.test(t.time || '')) return 0
  const [h, m] = t.time.split(':').map(Number)
  for (let add = 0; add < 8; add++) {
    let at, dayOfWeek
    if (timeZone) {
      const cand = zonedDailyCandidate(now, add, h, m, timeZone)
      if (!cand) break
      at = cand.at; dayOfWeek = cand.dayOfWeek
    } else {
      const d = new Date(now); d.setDate(d.getDate() + add); d.setHours(h, m, 0, 0)
      at = d.getTime(); dayOfWeek = d.getDay()
    }
    if (at <= now) continue
    if (t.days?.length && !t.days.includes(dayOfWeek)) continue
    return at
  }
  return 0
}
function workflowFromInput(input = {}, now = Date.now(), existing = null, { byUser = false } = {}) {
  const trigger = normalizeWorkflowTrigger(input.trigger ?? existing?.trigger)
  const timeZone = input.timeZone || existing?.timeZone
  let nextWakeAt = existing?.nextWakeAt || 0
  if (Number.isFinite(input.nextWakeInMinutes)) {
    nextWakeAt = input.nextWakeInMinutes > 0 ? now + Math.min(input.nextWakeInMinutes, 30 * 24 * 60) * MIN : 0
  } else if (stamp(input.nextWakeAt)) nextWakeAt = stamp(input.nextWakeAt)
  else if (trigger.type === 'daily' && (!existing || input.trigger)) {
    // daily 编辑立即按新时刻重算下一次（带配置时区），不保留旧 nextWakeAt。
    nextWakeAt = workflowDailyNextAt({ trigger }, now, timeZone)
  } else if (!existing && trigger.type === 'interval' && trigger.intervalMinutes) nextWakeAt = now + trigger.intervalMinutes * MIN
  else if (!existing && trigger.type === 'silence' && trigger.silenceMinutes) nextWakeAt = now + trigger.silenceMinutes * MIN
  else if (!existing && trigger.type === 'pulse') nextWakeAt = now + randomWakeDelayMs(trigger)
  else if (existing && input.trigger && trigger.type === 'pulse' && !existing.paused) {
    // 助手改随机范围：下一次落在新范围内就保留，落在范围外按新范围重掷。
    const lo = now + trigger.minMinutes * MIN, hi = now + trigger.maxMinutes * MIN
    if (!nextWakeAt || nextWakeAt < lo || nextWakeAt > hi) nextWakeAt = now + randomWakeDelayMs(trigger)
  }
  const steps = Array.isArray(input.steps) && input.steps.length
    ? input.steps.slice(0, 8).map(st => ({ kind: ['wake', 'free', 'report'].includes(st?.kind) ? st.kind : 'free', text: clean(st?.text, 600) })).filter(st => st.text)
    : existing?.steps?.length ? existing.steps : defaultWorkflowSteps(input)
  // 他暂停的是硬边界：助手 update 写 paused:false 也解不开，只有他本人恢复。
  // byUser 只认调用方内部参数，input.byUser（模型可伪造）一律不认（P1-3）。
  // 连败暂停同样只能他恢复：助手写 paused:false 不解，工具回执明说。
  const paused = (existing?.pausedByUser || existing?.pausedByFailure || existing?.pendingToolConfirmation || existing?.pausedByExpired) && existing?.paused && !byUser
    ? true
    : input.paused !== undefined ? input.paused === true : existing?.paused === true
  return {
    id: existing?.id || clean(input.id, 120) || ('life-wf-' + now.toString(36) + Math.random().toString(36).slice(2, 8)),
    name: clean(input.name ?? existing?.name, 80), steps, trigger, nextWakeAt,
    nextWakeReason: clean(input.nextWakeReason ?? existing?.nextWakeReason, 300),
    paused, pausedByUser: existing?.pausedByUser === true && !byUser
      ? true : byUser && paused ? true
      : (input.source === 'migrated' && input.pausedByUser === true && paused) ? true
      : existing?.pausedByUser === true && paused,
    description: clean(input.description ?? existing?.description, 600),
    source: ['assistant','user','migrated'].includes(input.source) ? input.source : existing?.source || 'assistant',
    sourceId: clean(input.sourceId ?? existing?.sourceId, 180),
    deleteAfterRun: input.deleteAfterRun !== undefined ? input.deleteAfterRun === true : existing?.deleteAfterRun === true,
    lastRunAt: existing?.lastRunAt || 0, createdAt: existing?.createdAt || now, updatedAt: now,
    claimedAt: existing?.claimedAt || 0, claimExpiresAt: existing?.claimExpiresAt || 0,
    claimedWakeAt: existing?.claimedWakeAt || 0, claimToken: existing?.claimToken || '', claimRequiresReceipt: existing?.claimRequiresReceipt === true,
    interruptedClaimToken: existing?.interruptedClaimToken || '',
    interruptedClaimExpiresAt: existing?.interruptedClaimExpiresAt || 0,
    interruptedClaimedWakeAt: existing?.interruptedClaimedWakeAt || 0,
    pendingToolConfirmation: existing?.pendingToolConfirmation || null,
    gateDeferStreak: existing?.gateDeferStreak || 0, gateDeferAt: existing?.gateDeferAt || 0, failureStreak: existing?.failureStreak || 0,
    pausedByFailure: existing?.pausedByFailure === true,
    // 过期终局标记只随他本人恢复（byUser 且解除暂停）清掉；助手
    // 任何编辑都带不走它，也伪造不出来（工具白名单不含此字段）。
    pausedByExpired: existing?.pausedByExpired === true && paused,
    deferred: existing?.deferred === true,
    runs: existing?.runs || [],
  }
}
// 工具层白名单（P1-3）：模型传参只留它有权定的字段，byUser/source/
// sourceId/pausedByUser/claimToken 等内部字段一律剥掉——助手不能
// 伪造「他本人操作」恢复他暂停的卡，也不能冒充 user/migrated 来源。
export function sanitizeLifeWorkflowToolArgs(args = {}, { update = false } = {}) {
  const src = args && typeof args === 'object' && !Array.isArray(args) ? args : {}
  const out = {}
  if (update && typeof src.id === 'string') out.id = src.id
  for (const k of ['name', 'description', 'nextWakeInMinutes', 'nextWakeAt', 'nextWakeReason', 'paused', 'deleteAfterRun'])
    if (src[k] !== undefined) out[k] = src[k]
  if (Array.isArray(src.steps))
    out.steps = src.steps.map(st => ({ kind: st?.kind, text: st?.text }))
  if (src.trigger && typeof src.trigger === 'object' && !Array.isArray(src.trigger)) {
    out.trigger = {}
    for (const k of ['type', 'time', 'days', 'intervalMinutes', 'silenceMinutes', 'minMinutes', 'maxMinutes'])
      if (src.trigger[k] !== undefined) out.trigger[k] = src.trigger[k]
  }
  return out
}
// 创建入参校验：不建永不触发的僵尸卡，超限明说不静默钳制。
// 随机卡唯一性（复扫 P1）：pulse 卡每人只有系统那一张，create 新建
// 第二张、update 把普通卡改成 pulse 都拒绝——否则他暂停随机卡后
// 助手另建一张随机醒就绕过去了。改频率走 update 已有随机卡。
export const RANDOM_WAKE_UNIQUE_PROBLEM =
  '随机醒卡每人只有一张（id=' + RANDOM_WAKE_ID + '），不能新建或改出第二张；改频率请用 life_workflow_update 改那张卡的 minMinutes/maxMinutes，用户暂停的不能绕'
export function workflowInputProblem(input = {}) {
  const trigger = normalizeWorkflowTrigger(input.trigger)
  if (trigger.type === 'pulse' || clean(input.sourceId, 180) === RANDOM_WAKE_SOURCE)
    return RANDOM_WAKE_UNIQUE_PROBLEM
  if (Number.isFinite(input.nextWakeInMinutes) && input.nextWakeInMinutes > 30 * 24 * 60)
    return 'nextWakeInMinutes 最多 30 天（43200 分钟），请改小'
  if (trigger.type === 'daily' && !trigger.time) return 'daily 触发需要 time（HH:MM）'
  if (trigger.type === 'interval' && !trigger.intervalMinutes) return 'interval 触发需要 intervalMinutes（每隔多少分钟）'
  if (trigger.type === 'silence' && !trigger.silenceMinutes) return 'silence 触发需要 silenceMinutes（用户多久没说话后醒）'
  if ((trigger.type === 'once' || trigger.type === 'self') &&
      !(Number.isFinite(input.nextWakeInMinutes) && input.nextWakeInMinutes > 0) && !stamp(input.nextWakeAt))
    return trigger.type + ' 触发需要 nextWakeInMinutes 定第一次唤醒，不然永远不会触发'
  return ''
}
const sameWorkflowSteps = (a, b) => a.length === b.length &&
  a.every((st, i) => st.kind === b[i].kind && st.text === b[i].text)
// 语义克隆判定（P1-3）：逐字查重挡不住微调——改标点/加空格/多一步/
// 换 kind/把任务在 description/nextWakeReason/steps 之间挪字段，
// 都是同一件被暂停的事。比对前先归一化（全角折半、去标点符号空白、
// 小写），kind 不参与（换 kind 不洗白），任务内容跨字段合并比：
// 任一内容单元互相包含、或整体字符二元组高度相似，就算克隆。
// 默认模板三步是套话不算任务内容，通用卡靠 description/reason/名字
// 认人；真正不同的新卡（内容不包含、相似度低）照常自由。
const GENERIC_STEP_TEXTS = new Set([...defaultWorkflowSteps().map(st => st.text),
  // 旧默认三步（代词改「用户」前）仍是套话，不算任务内容。
  '自由活动，自己决定逛什么、玩什么，记得调用工具；想找他就找，不想就安静'])
const normalizeTaskText = v => String(v || '').normalize('NFKC').toLowerCase()
  .replace(/[\p{P}\p{S}\s]+/gu, '')
// 系统套话不算任务内容：闹钟/来电卡的固定句式若参与比对，不同
// 目标的闹钟会因套话相同被误拦。比对前剥掉，只留真正的任务部分。
const TASK_BOILERPLATE = [
  '到点用incomingcall给用户打来电响铃没响成后台忙线就发一条消息说明不要假装打通过来电原因',
  // 旧卡套话（代词改「用户」前生成的来电卡）同样剥，不误判克隆。
  '到点用incomingcall给他打来电响铃没响成后台忙线就发一条消息说明不要假装打通过来电原因',
  '回来汇报并决定需不需要下一次主动唤醒',
  '自由活动自己决定逛什么玩什么记得调用工具',
  '自由活动自己决定做什么记得调用工具',
]
const stripTaskBoilerplate = u => {
  let out = u
  for (const b of TASK_BOILERPLATE) out = out.split(b).join('')
  return out.replace(/^到点唤醒/, '').replace(/^来电/, '')
}
function workflowTaskUnits(w) {
  const units = []
  for (const st of w?.steps || []) {
    if (GENERIC_STEP_TEXTS.has(clean(st?.text, 600))) continue
    const u = stripTaskBoilerplate(normalizeTaskText(st?.text))
    if (u) units.push(u)
  }
  for (const field of [w?.description, w?.nextWakeReason]) {
    const u = stripTaskBoilerplate(normalizeTaskText(field))
    if (u) units.push(u)
  }
  return units
}
function bigramSimilarity(a, b) {
  if (!a || !b) return 0
  if (a === b) return 1
  const grams = s => {
    const set = new Set()
    if (s.length < 2) { set.add(s); return set }
    for (let i = 0; i + 2 <= s.length; i++) set.add(s.slice(i, i + 2))
    return set
  }
  const ga = grams(a), gb = grams(b)
  let hit = 0
  for (const g of ga) if (gb.has(g)) hit++
  return hit / (ga.size + gb.size - hit)
}
function workflowTaskSimilar(a, b) {
  const unitsA = workflowTaskUnits(a), unitsB = workflowTaskUnits(b)
  // 两边都没有任务内容（纯通用模板）：只认名字，名字也同才算克隆，
  // 免得一张通用暂停卡挡住所有无关通用卡。
  if (!unitsA.length && !unitsB.length)
    return !!normalizeTaskText(a?.name) &&
      normalizeTaskText(a?.name) === normalizeTaskText(b?.name)
  if (!unitsA.length || !unitsB.length) return false
  // 单元包含：多加一步、字段挪位、拆步合并都逃不掉——原任务单元
  // 还在新卡里（或反过来）就是克隆。短单元（<3 字）只认相等，
  // 免得「看花」这类短词误伤无关卡。
  for (const ua of unitsA) for (const ub of unitsB) {
    if (ua === ub) return true
    if (Math.min(ua.length, ub.length) >= 3 && (ua.includes(ub) || ub.includes(ua)))
      return true
    // 长单元改几个字相似度仍有四成多（发一条→发个）；短单元
    // （提醒喝水/提醒吃药）骨架相同也可能是不同事，门槛抬高。
    const minLen = Math.min(ua.length, ub.length)
    if (minLen >= 4 && bigramSimilarity(ua, ub) >= (minLen >= 7 ? 0.44 : 0.6))
      return true
  }
  // 整体相似：改几个字、换说法但骨架还在（去论坛发一条帖子→
  // 去论坛发个帖子）二元组相似度仍高；真正不同的任务远低于此线。
  const wholeA = unitsA.join(''), wholeB = unitsB.join('')
  const wholeMin = Math.min(wholeA.length, wholeB.length)
  if (wholeMin >= 4 &&
      bigramSimilarity(wholeA, wholeB) >= (wholeMin >= 10 ? 0.5 : wholeMin >= 7 ? 0.44 : 0.6))
    return true
  return false
}
const isProtectedWorkflow = w => !!(w?.pausedByUser || w?.pausedByFailure ||
  w?.pendingToolConfirmation || w?.pausedByExpired)
// 助手编辑口的硬边界（残留 P1-D）：目标卡是他暂停/连败暂停/工具已
// 执行待确认/中断回合未结算时，助手不能改它的名字、步骤、下一次
// 唤醒或触发方式——改名改步骤再新建原卡、或预排 nextWake/触发等恢复后重跑，都
// 是绕过暂停/待确认。只认实际改动（同值不算改，描述等其他修改
// 照常）；他本人在面板编辑（byUser）不受此限。
function protectedWorkflowReasons(w) {
  const reasons = []
  if (w.pausedByUser) reasons.push('用户暂停')
  if (w.pausedByFailure) reasons.push('连败自动暂停')
  if (w.pendingToolConfirmation) reasons.push('工具已执行待用户确认')
  if (w.pausedByExpired) reasons.push('一次性闹钟已过期')
  if (w.interruptedClaimToken) reasons.push('运行中被暂停、中断回合未结算')
  return reasons
}
// update 入参校验：随机卡只能改频率（minMinutes/maxMinutes），改名/
// 步骤/暂停/下一次唤醒/删后自删都不行，他暂停更不能靠 update 解开
// （面板 setLifeWorkflowPaused 是他本人的开关）；普通卡不许改成 pulse。
// 助手侧另查两堵：目标卡受保护时拒改 name/steps/nextWake（见上）；
// 改完的结果与另一张暂停/待确认卡同步骤也拒（同 create 查重，
// 排除自身）——把未暂停卡改成克隆再定 nextWake 同样绕不过。
export function workflowPatchProblem(before, patch = {}, { byUser = false, now = Date.now(), workflows = null } = {}) {
  if (!before) return '找不到这条工作流'
  if (Number.isFinite(patch.nextWakeInMinutes) && patch.nextWakeInMinutes > 30 * 24 * 60)
    return 'nextWakeInMinutes 最多 30 天（43200 分钟），请改小'
  if (!byUser) {
    // 过期一次性是终局（P1-4）：助手不能复活、不能预排、不能改
    // 记录；只有他本人在面板明确恢复才解除。空 patch 无操作放行。
    if (before.pausedByExpired && before.paused &&
        Object.keys(patch).some(k => k !== 'id' && patch[k] !== undefined))
      return '不能改：这条「' + before.name + '」是一次性闹钟已过期（错过超过 24 小时未补跑），' +
        '助手不能自己复活、预排下一次或改它的记录；等用户本人在工作流页明确恢复，或新建真正不同的卡'
    // 按改完的样子比：daily 触发改时刻会重算 nextWakeAt，也算改
    // 下一次唤醒，不只认 nextWakeInMinutes/nextWakeAt 两个字段。
    const candidate = workflowFromInput(patch, now, before)
    const reasons = protectedWorkflowReasons(before)
    if (reasons.length) {
      const changed = []
      if (candidate.name !== clean(before.name, 80)) changed.push('name（名字）')
      if (!sameWorkflowSteps(candidate.steps, before.steps || [])) changed.push('steps（步骤）')
      if (candidate.nextWakeAt !== (before.nextWakeAt || 0)) changed.push('nextWake（下一次唤醒）')
      // 触发方式改了恢复时按新触发排程（如 once 改 interval），等于
      // 预排下一次，一并拒；随机卡改频率是既有自由，不在此列。
      if (!isRandomWakeCard(before) &&
          JSON.stringify(candidate.trigger) !== JSON.stringify(normalizeWorkflowTrigger(before.trigger)))
        changed.push('trigger（触发方式）')
      if (changed.length)
        return '不能改：这条「' + before.name + '」是' + reasons.join('、') +
          '，助手不能改它的 ' + changed.join('/') +
          '，改了等于绕过暂停/待确认（也不能预排下一次唤醒等恢复后重跑）；' +
          '等用户本人恢复或处理后再改，或新建真正不同步骤的卡'
    }
    if (workflows) {
      const dup = pausedDuplicateWorkflowProblem(workflows, candidate, { excludeId: before.id, verb: '改' })
      if (dup) return dup
    }
  }
  if (isRandomWakeCard(before)) {
    const allowed = new Set(['id', 'trigger', 'timeZone'])
    const extra = Object.keys(patch).filter(k => !allowed.has(k) && patch[k] !== undefined)
    if (extra.length)
      return '随机醒卡只能改频率（minMinutes/maxMinutes），不能改' + extra.join('/') +
        '；用户暂停的你不能自己恢复'
    const t = patch.trigger
    if (!t || (t.type !== undefined && t.type !== 'pulse') ||
        (!Number.isFinite(t.minMinutes) && !Number.isFinite(t.maxMinutes)))
      return '随机醒卡只能改频率：给 trigger.minMinutes 和/或 maxMinutes'
    return ''
  }
  if (patch.trigger?.type === 'pulse' || clean(patch.sourceId, 180) === RANDOM_WAKE_SOURCE)
    return RANDOM_WAKE_UNIQUE_PROBLEM
  return ''
}
const countableWorkflows = life => life.workflows.filter(w => !isRandomWakeCard(w)).length
// 语义查重（暂停/待确认/过期硬边界，P1-3/4）：他暂停/连败暂停/
// 工具已执行待确认/过期终局的卡，助手新建一张（或把另一张改成）
// 语义相同（同助手）等于绕过，拒绝并明说；真正不同的新卡自由。
// 判定见 workflowTaskSimilar：归一化后跨字段比内容，改标点/空格/
// 多一步/换 kind/挪字段/换名都不洗白。他本人在面板新建/编辑
// （byUser）不受此限，调用方负责不查。update 查改完的结果时传
// excludeId 排除自身、verb:'改'。
export function pausedDuplicateWorkflowProblem(workflows = [], input = {}, { excludeId = '', verb = '新建' } = {}) {
  const candidate = workflowFromInput(input, Date.now())
  if (!candidate.name || !candidate.steps.length) return ''
  const hit = (workflows || []).find(w => w.id !== excludeId &&
    isProtectedWorkflow(w) && workflowTaskSimilar(w, candidate))
  if (!hit) return ''
  const label = hit.pausedByUser ? '用户暂停'
    : hit.pausedByFailure ? '连败自动暂停'
    : hit.pausedByExpired ? '一次性闹钟已过期' : '工具已执行待用户确认'
  const action = verb === '改' ? '改成这样' : verb
  return '不能' + action + '：与' + label + '的「' + hit.name +
    '」同步骤（语义相同，改标点/空格/多一步/换 kind/挪字段/换名都不算新任务），' +
    action + '等于绕过' + (label === '工具已执行待用户确认' ? '待确认'
      : label === '一次性闹钟已过期' ? '过期终局' : '暂停') +
    '；改成真正不同步骤的任务，或等用户本人' + (hit.pendingToolConfirmation ? '处理/恢复' : '恢复') + '那条'
}
export function listLifeWorkflows(id, storage = fallbackStorage()) {
  return readLife(id, storage).workflows
}
export function createLifeWorkflow(id, input = {}, now = Date.now(), storage = fallbackStorage(), { byUser = false } = {}) {
  const life = readLife(id, storage)
  // 显式 id / 唯一源 ID 幂等：重复创建（如晨间任务同日重入）返回
  // 已有条目，不建同 ID 双条、不占新容量。
  const wantedId = clean(input.id, 120), wantedSource = clean(input.sourceId, 180)
  const existing = life.workflows.find(w => (wantedId && w.id === wantedId) ||
    (wantedSource && workflowMatchesLegacySource(w, wantedSource)))
  if (existing) return existing
  if (workflowInputProblem(input)) return null
  if (!byUser && pausedDuplicateWorkflowProblem(life.workflows, input)) return null
  // 名额：普通卡最多 20 条，随机卡那 1 张不占名额（也不能新建占位）。
  if (countableWorkflows(life) >= LIFE_WORKFLOW_CAPACITY) return null
  const entry = workflowFromInput(input, now)
  if (!entry.name || !entry.steps.length) return null
  life.workflows.push(entry)
  appendWorkflowExecution(life,entry,'created',now)
  return save(id, life, storage) ? entry : null
}
// 直迁单条（收敛②）：按唯一源 ID 写入 life.workflows，落盘后回读
// 确认在盘才报 migrated/already；容量满明确报 capacity（调用方
// 不许停用旧条目）；落盘/回读失败报 save-failed。绝不先转
// routine/checkpoint 中转（单槽 checkpoint 会让两条间隔任务互覆）。
export function insertMigratedWorkflow(id, input = {}, now = Date.now(), storage = fallbackStorage()) {
  const sourceId = clean(input.sourceId, 180)
  const life = readLife(id, storage)
  const already = migratedWorkflowFor(life, sourceId, input.legacyIds || [])
  if (already) {
    // 存量旧形态条目补写 sourceId，后续按源认人；补写失败不挡
    // 已迁事实（旧 id 形态仍可认），但不冒充本次新迁。
    if (sourceId && already.sourceId !== sourceId) { already.sourceId = sourceId; save(id, life, storage) }
    return { status: 'already', workflow: already, sourceId }
  }
  // 直迁也不许迁出第二张 pulse 卡（随机卡只由 ensureRandomWakeCard 建）。
  if (normalizeWorkflowTrigger(input.trigger).type === 'pulse' || sourceId === RANDOM_WAKE_SOURCE)
    return { status: 'invalid', workflow: null, sourceId }
  if (countableWorkflows(life) >= LIFE_WORKFLOW_CAPACITY)
    return { status: 'capacity', workflow: null, sourceId, capacity: LIFE_WORKFLOW_CAPACITY }
  const entry = workflowFromInput({ ...input, source: 'migrated' }, now)
  if (!entry.name || !entry.steps.length) return { status: 'invalid', workflow: null, sourceId }
  // id 撞上异源条目不冒充已迁（调用方会据此停用旧条目）：报失败明示。
  if (life.workflows.some(w => w.id === entry.id)) return { status: 'save-failed', workflow: null, sourceId }
  life.workflows.push(entry)
  appendWorkflowExecution(life, entry, 'created', now)
  if (!save(id, life, storage)) return { status: 'save-failed', workflow: null, sourceId }
  const persisted = migratedWorkflowFor(readLife(id, storage), sourceId, [entry.id])
  if (!persisted) return { status: 'save-failed', workflow: null, sourceId }
  return { status: 'migrated', workflow: persisted, sourceId }
}
export function updateLifeWorkflow(id, workflowId, patch = {}, now = Date.now(), storage = fallbackStorage(), { byUser = false } = {}) {
  const life = readLife(id, storage)
  const at = life.workflows.findIndex(w => w.id === workflowId)
  if (at < 0) return null
  const before = life.workflows[at]
  if (workflowPatchProblem(before, patch, { byUser, now, workflows: life.workflows })) return null
  // 随机卡改频率：只给 min 或 max 时另一头保留现值，不被默认值重置。
  const effectivePatch = isRandomWakeCard(before)
    ? { trigger: { type: 'pulse',
        minMinutes: Number.isFinite(patch.trigger.minMinutes) ? patch.trigger.minMinutes : before.trigger.minMinutes,
        maxMinutes: Number.isFinite(patch.trigger.maxMinutes) ? patch.trigger.maxMinutes : before.trigger.maxMinutes },
        timeZone: patch.timeZone }
    : patch
  const entry = workflowFromInput(effectivePatch, now, before, { byUser })
  if (!entry.name || !entry.steps.length) return null
  // 改完的结果再查一遍同步骤（排除自身）：不与暂停/待确认卡
  // 克隆，随机卡频率等 effectivePatch 路径也不漏。他本人编辑不限。
  if (!byUser && pausedDuplicateWorkflowProblem(life.workflows, entry, { excludeId: before.id, verb: '改' })) return null
  if (byUser && !entry.paused) { entry.pausedByFailure = false; entry.pausedByExpired = false; entry.failureStreak = 0; entry.gateDeferStreak = 0; entry.pendingToolConfirmation = null }
  life.workflows[at] = entry
  if (!save(id, life, storage)) return null
  // 他暂停/连败暂停的助手解不开：回执明说，不假装已恢复。
  if (!byUser && patch.paused === false && before.pausedByUser)
    return { ...entry, pausedByUserBlocked: true }
  if (!byUser && patch.paused === false && before.pausedByFailure)
    return { ...entry, pausedByFailureBlocked: true }
  if (!byUser && patch.paused === false && before.pendingToolConfirmation)
    return { ...entry, pendingToolConfirmationBlocked: true }
  if (!byUser && patch.paused === false && before.pausedByExpired)
    return { ...entry, pausedByExpiredBlocked: true }
  return entry
}
export function deleteLifeWorkflow(id, workflowId, storage = fallbackStorage(), { byUser = false } = {}) {
  const life = readLife(id, storage)
  // 他暂停/连败暂停的卡助手不能删（删了重建等于绕过暂停，P1-3）；
  // 他本人在面板删照常。普通卡助手可删自己的。
  const target = life.workflows.find(w => w.id === workflowId)
  if (!byUser && target && isProtectedWorkflow(target)) return false
  // 删除口径与名额一致：随机卡那 1 张不占名额、也不能删（只能他暂停）；
  // 普通卡占名额、可删。存量第二张 pulse 已在读侧收敛，不留删不掉的占位。
  if (isRandomWakeCard(life.workflows.find(w => w.id === workflowId))) return false
  const n = life.workflows.length
  life.workflows = life.workflows.filter(w => w.id !== workflowId)
  return life.workflows.length !== n && save(id, life, storage)
}
// 本次已消费后下一周期的唤醒时刻：周期类按自己节奏，once/self
// 不自动续（0，助手自己定下一次），绝不拿本次到期时刻重跑。
function workflowNextCycleAt(w, now, timeZone) {
  if (w.trigger.type === 'daily') return workflowDailyNextAt(w, now, timeZone)
  if (w.trigger.type === 'pulse') return now + randomWakeDelayMs(w.trigger)
  if (w.trigger.type === 'interval' && w.trigger.intervalMinutes) return now + w.trigger.intervalMinutes * MIN
  if (w.trigger.type === 'silence' && w.trigger.silenceMinutes) return now + w.trigger.silenceMinutes * MIN
  return 0
}
export function setLifeWorkflowPaused(id, workflowId, pause, now = Date.now(), storage = fallbackStorage()) {
  const life = readLife(id, storage)
  const w = life.workflows.find(item => item.id === workflowId)
  if (!w) return false
  if (w.paused === pause && Boolean(w.pausedByUser) === pause) return false
  w.paused = pause
  w.pausedByUser = pause // 面板开关是用户本人操作：暂停即硬边界，恢复才解除
  if (pause && w.claimToken) {
    w.nextWakeAt = w.nextWakeAt || w.claimedWakeAt
    appendWorkflowExecution(life,w,'cancelled',now,{summary:'运行中手动暂停，旧认领已失效'})
    // 留中断令牌（残留 P1-B）：回合迟到结算时 finish 靠它认人——
    // 工具已执行就落账待确认，恢复不整条重跑；没执行工具才清掉
    // 标记、恢复照常重跑本次。租约过期未结算则标记失效不永久堵。
    w.interruptedClaimToken = w.claimToken
    w.interruptedClaimExpiresAt = w.claimExpiresAt || now + WORKFLOW_CLAIM_LEASE_MS
    w.interruptedClaimedWakeAt = w.claimedWakeAt || w.nextWakeAt || 0
    w.claimedAt = 0; w.claimExpiresAt = 0; w.claimedWakeAt = 0; w.claimToken = ''; w.claimRequiresReceipt = false
  }
  if (!pause) {
    // 手动恢复真恢复（P1-11）：连败清零（failureStreak + runs 尾部
    // 失败标记，免得 daily 恢复后下一次失败立刻再暂停），且必须
    // 有下一次唤醒——once/self 此前 nextWakeAt 被置 0 后永不再跑。
    const wasFailurePaused = w.pausedByFailure === true
    w.pausedByFailure = false
    w.pausedByExpired = false // 用户本人明确恢复才解除过期终局（P1-4）
    w.failureStreak = 0
    w.gateDeferStreak = 0
    if (w.interruptedClaimToken && w.interruptedClaimExpiresAt <= now) {
      w.interruptedClaimToken = ''; w.interruptedClaimExpiresAt = 0; w.interruptedClaimedWakeAt = 0
    }
    if (w.pendingToolConfirmation) {
      // 待确认恢复（残留 P1-B）：他点恢复 = 已处理那次工具已执行
      // 的回合，本次消费不整条重跑；周期类排下一周期，once/self
      // 不自动续，明示留记录。
      const pending = w.pendingToolConfirmation
      w.pendingToolConfirmation = null
      w.nextWakeAt = pending.nextWakeAt > now ? pending.nextWakeAt : workflowNextCycleAt(w, now)
      const summary = '用户已处理暂停期间工具已执行的待确认回合（工具 ' + pending.toolCalls +
        ' 次），本次不重跑' + (w.nextWakeAt ? '，已排下一次' : '，不再自动唤醒')
      w.runs = [...w.runs, { at: now, summary, toolCalls: 0,
        nextWakeAt: w.nextWakeAt, trial: false, failed: false }].slice(-10)
      appendWorkflowExecution(life, w, 'silent', now, w.runs.at(-1))
    } else if (wasFailurePaused) {
      // 连败暂停的恢复 = 重试那次没跑成的：尽快重排，不等明天。
      w.nextWakeAt = now + MIN
    } else if (w.trigger.type === 'daily' && (!w.nextWakeAt || w.nextWakeAt <= now)) {
      w.nextWakeAt = workflowDailyNextAt(w, now)
    } else if (!w.nextWakeAt) {
      // 从未排程的 once/self/interval/silence/pulse：恢复即按触发排一次，不假成功。
      w.nextWakeAt = w.trigger.type === 'pulse' ? now + randomWakeDelayMs(w.trigger)
        : w.trigger.type === 'interval' && w.trigger.intervalMinutes ? now + w.trigger.intervalMinutes * MIN
        : w.trigger.type === 'silence' && w.trigger.silenceMinutes ? now + w.trigger.silenceMinutes * MIN
        : now + MIN
    } else if (w.nextWakeAt <= now) {
      // 暂停期间错过的 once/self（残留僵尸）：此前置 0 返回成功
      // 却永不再跑。手动点恢复即明示要它继续，1 分钟后重排并
      // 留记录；不想跑的用户可删除/继续暂停，不静默变僵尸。
      w.nextWakeAt = now + MIN
      w.runs = [...w.runs, { at: now, summary: '暂停期间已错过原定时间，已手动恢复并重新排程', toolCalls: 0,
        nextWakeAt: w.nextWakeAt, trial: false, failed: false }].slice(-10)
    }
    if (w.runs.at(-1)?.failed) {
      w.runs = [...w.runs, { at: now, summary: '已手动恢复，重新排程', toolCalls: 0,
        nextWakeAt: w.nextWakeAt, trial: false, failed: false }].slice(-10)
    }
  }
  w.updatedAt = now
  return save(id, life, storage)
}
// 一次性闹钟不能在总开关重新开启多天后突然补跑。保留卡与执行账，
 // 由本人明确恢复再排程；本次过期不算执行或失败。正常的短暂推迟仍补跑。
export const ONCE_WORKFLOW_GRACE_MS = 24 * HOUR
function expireOnceWorkflow(life, w, now) {
  if (w.trigger.type !== 'once' || w.paused || w.claimToken || w.interruptedClaimToken || w.pendingToolConfirmation ||
      !w.nextWakeAt || now - w.nextWakeAt <= ONCE_WORKFLOW_GRACE_MS) return false
  w.paused = true; w.pausedByUser = false; w.pausedByExpired = true; w.nextWakeAt = 0; w.updatedAt = now; w.deferred = false
  const run = { at: now, summary: '一次性闹钟已错过原定时间超过 24 小时，已暂停不补跑；手动恢复可重新排程', toolCalls: 0, nextWakeAt: 0, trial: false, failed: false }
  w.runs = [...w.runs, run].slice(-10)
  appendWorkflowExecution(life, w, 'cancelled', now, run)
  return true
}
export function dueLifeWorkflows(id, now = Date.now(), storage = fallbackStorage(), { lastUserAt = 0, durableReceipt } = {}) {
  recoverExpiredWorkflowClaims(id, now, storage, durableReceipt)
  const life = readLife(id, storage)
  let changed = false
  for (const w of life.workflows) {
    if (w.interruptedClaimToken && w.interruptedClaimExpiresAt <= now) {
      w.interruptedClaimToken = ''; w.interruptedClaimExpiresAt = 0; w.interruptedClaimedWakeAt = 0; changed = true
    }
    if (expireOnceWorkflow(life, w, now)) { changed = true; continue }
    // silence：他刚说过话就不醒，顺延到沉默时长满再到期。
    if (!w.paused && w.trigger.type === 'silence' && w.trigger.silenceMinutes &&
        lastUserAt > 0 && now - lastUserAt < w.trigger.silenceMinutes * MIN &&
        w.nextWakeAt > 0 && w.nextWakeAt <= now) {
      w.nextWakeAt = lastUserAt + w.trigger.silenceMinutes * MIN; w.updatedAt = now; changed = true
    }
  }
  if (changed) save(id, life, storage)
  return life.workflows
    // 暂停中断回合未结算（租约内）不进 due：他已恢复也不与旧回合双跑。
    .filter(w => !w.paused && !w.claimToken && !w.pendingToolConfirmation &&
      !(w.interruptedClaimToken && w.interruptedClaimExpiresAt > now) &&
      w.nextWakeAt > 0 && w.nextWakeAt <= now)
    .sort((a, b) => a.nextWakeAt - b.nextWakeAt)
}
// 队首不可执行（无可用会话/认领失败）时的有界退避：推后 nextWakeAt
// 并留一条可见失败记录，tick 不再每 15 秒空转拉环境数据，后续到期
// 工作流同轮可继续。退避 5m→10m…封顶 6h，与失败退避同口径；
// 不删一次性任务、不冒充已执行。
export function deferLifeWorkflow(id, workflowId, reason = '', now = Date.now(), storage = fallbackStorage(), options = {}) {
  // 无可用会话/认领失败/正聊天是正常暂缓（kind:'normal'）：只顺延、
  // 不计熔断账，暂缓再多次也不永久暂停（P1-6）。
  return deferLifeWorkflowForGate(id, workflowId, reason || '暂时无法执行，已暂缓重试', now, storage,
    { kind: options.kind || 'normal' })
}
// 认领租约时长：带工具的自由活动回合可跑较久，45 分钟未 finish
// 视为中断（应用被杀/挂起），恢复为退避重试并留失败记录。
export const WORKFLOW_CLAIM_LEASE_MS = 45 * MIN
// 执行前先认领：清掉到期时间并落租约，运行中助手用 update 定的
// 下一次唤醒才算数，没定就不再自动续（daily 除外，finish 时排明天）；
// 运行中被杀则租约过期后 recoverExpiredWorkflowClaims 恢复重试。
export function claimLifeWorkflow(id, workflowId, now = Date.now(), storage = fallbackStorage(), {requireReceipt = false} = {}) {
  const life = readLife(id, storage)
  const w = life.workflows.find(item => item.id === workflowId)
  if (!w || w.paused || w.pendingToolConfirmation || !w.nextWakeAt || w.nextWakeAt > now) return null
  if (expireOnceWorkflow(life, w, now)) { save(id, life, storage); return null }
  if (w.interruptedClaimToken && w.interruptedClaimExpiresAt > now) return null // 暂停中断回合未结算，不双跑
  if (w.claimExpiresAt > now || w.claimRequiresReceipt && w.claimToken) return null // 已被认领且租约未过期，不双跑
  w.interruptedClaimToken = ''; w.interruptedClaimExpiresAt = 0; w.interruptedClaimedWakeAt = 0
  w.claimedWakeAt = w.nextWakeAt
  w.claimedAt = now; w.claimExpiresAt = now + WORKFLOW_CLAIM_LEASE_MS
  // 认领令牌（P1-5）：每次认领换新令牌，release/finish 必须带
  // 本次令牌；租约过期被重新认领后旧回合迟到结算令牌对不上，
  // 不清新认领、不双跑。令牌随 claimed 返回给调用方保管。
  w.claimRequiresReceipt = requireReceipt
  w.claimToken = 'claim-' + now.toString(36) + '-' + Math.random().toString(36).slice(2, 12)
  w.nextWakeAt = 0; w.lastRunAt = now; w.updatedAt = now; w.deferred = false
  appendWorkflowExecution(life,w,'triggered',now)
  const claimed = { ...w }
  return save(id, life, storage) ? claimed : null
}
// 闸门暂缓释放认领：回合已生成但投递前闸关了（总开关/
// messagesAllowed），这不是产出失败——清租约、15 分钟后重试、
// 不记 failureStreak、不暂停迁移任务。deferLifeWorkflow 对认领中
// （nextWakeAt=0）无效，此前只能 finish failed 误记连败。
export const GATE_DEFER_MAX = 8
const gateDeferBackoffMs = streak => Math.min(6 * HOUR, 15 * MIN * Math.pow(2, streak - 1))
// 闸暂缓结算（生成前退避与投递前释放共用）：streak 指数退避，
// 到上限暂停并留可见记录（手动恢复真重排），不再闸关一夜每
// 15 分钟烧一轮模型丢弃答案。返回 retryAt（0=已暂停）。
function settleGateDefer(life, w, reason, now, kind = 'gate') {
  if (isRandomWakeCard(w)) { // 随机卡被闸/正聊挡住只顺延，不计连败不暂停
    w.nextWakeAt = now + randomWakeDelayMs(w.trigger); w.deferred = true; w.updatedAt = now
    return w.nextWakeAt
  }
  if (kind === 'normal') {
    // 正常暂缓（未回暂停/正聊天/无会话/认领未成）：只顺延 15 分钟
    // 等条件变化，熔断账衰减不清零刷账、不记 run、不暂停。聊天
    // 结束 wakeDeferredAlarms 可提前唤醒；他回复清零闸账。
    w.gateDeferStreak = Math.max(0, (w.gateDeferStreak || 0) - 1)
    w.gateDeferAt = now; w.updatedAt = now; w.deferred = true
    if (!w.nextWakeAt || w.nextWakeAt <= now) w.nextWakeAt = now + 15 * MIN
    return w.nextWakeAt
  }
  // 聊天结束唤醒可把退避提前到期：10 分钟内重复暂缓只顺延，
  // 不计数不记账，免得几轮聊天就把上限刷满误暂停。
  if (w.gateDeferAt && now - w.gateDeferAt < 10 * MIN) {
    if (!w.nextWakeAt || w.nextWakeAt <= now) w.nextWakeAt = now + 15 * MIN
    w.deferred = true; w.updatedAt = now
    return w.nextWakeAt
  }
  const streak = (w.gateDeferStreak || 0) + 1
  w.gateDeferStreak = streak; w.gateDeferAt = now; w.updatedAt = now
  if (streak >= GATE_DEFER_MAX) {
    w.paused = true; w.pausedByFailure = true; w.nextWakeAt = 0; w.deferred = false
    w.runs = [...w.runs, { at: now, summary: (clean(reason, 300) || '投递闸门持续关闭') +
      '；连续 ' + streak + ' 次闸门暂缓，已暂停重试，可在工作流页手动恢复',
      toolCalls: 0, nextWakeAt: 0, trial: false, failed: false }].slice(-10)
    appendExecution(life, { source: 'workflow', status: 'silent', id: w.id,
      name: w.name || '定时任务', summary: w.runs.at(-1).summary }, now)
    return 0
  }
  // 助手运行中已定的更晚唤醒保留；没定/已过则按退避重试。
  if (!w.nextWakeAt || w.nextWakeAt <= now) w.nextWakeAt = now + gateDeferBackoffMs(streak)
  w.deferred = true
  w.runs = [...w.runs, { at: now, summary: clean(reason, 400) || '投递前闸门已关闭，本次暂缓不记失败',
    toolCalls: 0, nextWakeAt: w.nextWakeAt, trial: false, failed: false }].slice(-10)
  appendExecution(life, { source: 'workflow', status: 'silent', id: w.id,
    name: w.name || '定时任务', summary: w.runs.at(-1).summary }, now)
  return w.nextWakeAt
}
export function releaseLifeWorkflowClaim(id, workflowId, reason = '', now = Date.now(), storage = fallbackStorage(), claimToken, { kind = 'gate' } = {}) {
  const life = readLife(id, storage)
  const w = life.workflows.find(item => item.id === workflowId)
  if (!w) return null
  // 暂停中断回合的释放（没执行工具就被暂停/闸挡）：只清中断标记，
  // 本次不消费、不计闸账，他恢复后照常重跑。
  if (claimToken && claimToken === w.interruptedClaimToken) {
    w.interruptedClaimToken = ''; w.interruptedClaimExpiresAt = 0; w.interruptedClaimedWakeAt = 0
    w.updatedAt = now
    return save(id, life, storage) ? { id: w.id, retryAt: w.nextWakeAt, paused: w.paused, interrupted: true } : null
  }
  if (!w.claimExpiresAt) return null
  // 令牌校验：带了令牌且与当前认领不符 = 迟到的旧回合，拒绝
  // 清新认领（不落盘、不记账）。生产调用方必须传 claim 返回的
  // claimToken；未传令牌的旧调用保持兼容但不受此保护。
  if (claimToken !== undefined && claimToken !== w.claimToken) return null
  w.claimedAt = 0; w.claimExpiresAt = 0; w.claimedWakeAt = 0; w.claimToken = ''; w.claimRequiresReceipt = false
  const retryAt = settleGateDefer(life, w, reason, now, kind)
  return save(id, life, storage) ? { id: w.id, retryAt, paused: retryAt === 0 } : null
}
// 生成前闸退避（P1-5）：还没认领/没打模型就发现投递闸关了，
// 直接退避不烧模型；与 release 共用 streak/上限/可见记录。
export function deferLifeWorkflowForGate(id, workflowId, reason = '', now = Date.now(), storage = fallbackStorage(), { kind = 'gate' } = {}) {
  const life = readLife(id, storage)
  const w = life.workflows.find(item => item.id === workflowId)
  if (!w || w.paused || !w.nextWakeAt || w.nextWakeAt > now || w.claimExpiresAt > now) return null
  const retryAt = settleGateDefer(life, w, reason || '投递闸门已关闭，生成前暂缓不烧模型', now, kind)
  return save(id, life, storage) ? { id: w.id, retryAt, paused: retryAt === 0 } : null
}
// 恢复过期认领：助手运行中已定下一次唤醒的只清租约；没定的按连败
// 退避（5m→10m…封顶 6h，与 finish 失败同口径）排重试并记一条失败
// run（面板看得见，不静默）；一次性不删、daily 不跳到明天冒充完成。
// 暂停中的不恢复，取消暂停后下一次 due 检查再恢复。
export function recoverExpiredWorkflowClaims(id, now = Date.now(), storage = fallbackStorage(), durableReceipt) {
  // 写入聊天已成功但任务结算失败：按原认领回执补结，绝不再调用模型。
  // 进程中断且无可验证回执时，工具可能已实际执行，不自动重放。
  for (const w of readLife(id,storage).workflows) {
    if (w.paused || !w.claimRequiresReceipt || !w.claimToken || w.claimExpiresAt > now) continue
    const receipt = durableReceipt?.(w)
    if(durableReceipt&&receipt===undefined)continue
    finishLifeWorkflow(id,w.id,receipt ? {...receipt,claimToken:w.claimToken} :
      {summary:'上次回合结果无法确认，可能已执行工具；已暂停避免重复执行，可手动恢复',failed:true,pauseOnFailure:true,claimToken:w.claimToken},now,storage)
  }
  const life = readLife(id, storage)
  const recovered = []
  for (const w of life.workflows) {
    if (w.paused || w.claimRequiresReceipt || !w.claimExpiresAt || w.claimExpiresAt > now) continue
    const claimedWakeAt = w.claimedWakeAt || 0
    const claimExpiresAt = w.claimExpiresAt
    w.claimedAt = 0; w.claimExpiresAt = 0; w.claimedWakeAt = 0; w.claimToken = ''; w.claimRequiresReceipt = false; w.updatedAt = now
    if (w.nextWakeAt > 0) { recovered.push({ id: w.id, name: w.name, retryAt: w.nextWakeAt, rescheduled: true }); continue }
    let streak = 1
    for (const run of [...w.runs].reverse()) { if(run.trial)continue; if(!run.failed)break; streak++ }
    // 退避从租约到期起算：刚过期恢复要等退避，隔夜重开已过退避立即 due。
    const retryAt = claimExpiresAt + Math.min(6 * HOUR, 5 * MIN * Math.pow(2, streak - 1))
    w.nextWakeAt = retryAt; w.failureStreak = streak
    if (streak >= ALARM_MAX_FAILURES) {
      w.paused = true; w.pausedByFailure = true; w.nextWakeAt = 0; w.deferred = false
      appendExecution(life, { source: 'workflow', status: 'failed', id: w.id,
        name: w.name || '定时任务', summary: '连续 ' + streak + ' 次中断/失败，已暂停重试，可在工作流页手动恢复' }, now)
    }
    w.runs = [...w.runs, { at: now, summary: '上次运行中断（应用被杀或超时未完成），已恢复待重试',
      toolCalls: 0, nextWakeAt: w.nextWakeAt, trial: false, failed: true }].slice(-10)
    appendWorkflowExecution(life,w,'failed',now,w.runs.at(-1))
    recovered.push({ id: w.id, name: w.name, retryAt, claimedWakeAt })
  }
  if (recovered.length) save(id, life, storage)
  return recovered
}
export function finishLifeWorkflow(id, workflowId, { summary = '', toolCalls = 0, trial = false, failed = false, claimToken, timeZone, status, pauseOnFailure = false } = {}, now = Date.now(), storage = fallbackStorage()) {
  // 空白产出按失败：不删一次性、不推进 daily 排程，退避重试。
  if (!trial && !clean(summary, 400)) failed = true
  // 工具已执行但正文无效/回合失败（P1-1）：外部动作可能已发生，
  // 结果不明绝不自动重放——暂停待他确认；确认没执行工具才退避。
  if (!trial && failed && toolCalls > 0) pauseOnFailure = true
  const life = readLife(id, storage)
  const w = life.workflows.find(item => item.id === workflowId)
  if (!w) return null
  // finish superseded 防重放：带令牌的结算只认当前认领；令牌
  // 已被新认领替换/已结算清掉时拒绝重放（不重复记 run、不清
  // 新租约、不重复删一次性任务）。
  const interrupted = !trial && claimToken && claimToken === w.interruptedClaimToken
  if (!trial && claimToken !== undefined && claimToken !== w.claimToken && !interrupted) return null
  if (interrupted) {
    // 运行中被他暂停清认领后的迟到结算（残留 P1-B）：单独落账。
    const claimedWakeAt = w.interruptedClaimedWakeAt || 0
    w.interruptedClaimToken = ''; w.interruptedClaimExpiresAt = 0; w.interruptedClaimedWakeAt = 0
    if (!(toolCalls > 0 || (failed && pauseOnFailure))) {
      // 确认没执行工具：本次不消费，只清标记，他恢复后照常重跑。
      w.updatedAt = now
      save(id, life, storage)
      return null
    }
    const suffix = '；运行中被用户暂停，工具已执行 ' + Math.floor(clamp(toolCalls, 999)) +
      ' 次，本次已落账待确认，恢复不会整条重跑'
    const explicit = (clean(summary, 400 - suffix.length) || '回合未完成') + suffix
    if (!failed) { w.gateDeferStreak = 0; w.failureStreak = 0 }
    else {
      let streak = 1
      for (const run of [...w.runs].reverse()) { if (run.trial) continue; if (!run.failed) break; streak++ }
      w.failureStreak = streak
    }
    if (w.paused || failed) {
      // 仍暂停（或已恢复但结果不明）：暂停待他处理，不排重跑。
      w.pendingToolConfirmation = { at: now, toolCalls: Math.floor(clamp(toolCalls, 999)),
        summary: explicit, claimedWakeAt,
        nextWakeAt: w.nextWakeAt > now && w.nextWakeAt !== claimedWakeAt ? w.nextWakeAt : 0 }
      w.paused = true
      if (failed && !w.pausedByUser) w.pausedByFailure = true
      w.nextWakeAt = 0; w.deferred = false
    } else {
      // 他已恢复且回合明确完成/静默：本次消费，排下一周期不重跑。
      w.pendingToolConfirmation = null
      w.nextWakeAt = workflowNextCycleAt(w, now, timeZone)
      w.deferred = false
    }
    w.runs = [...w.runs, { at: now, summary: explicit, toolCalls: Math.floor(clamp(toolCalls, 999)),
      nextWakeAt: w.nextWakeAt, trial: false, failed }].slice(-10)
    appendWorkflowExecution(life, w, failed ? 'failed' : status === 'silent' ? 'silent' :
      status === 'cancelled' ? 'cancelled' : 'delivered', now, w.runs.at(-1))
    w.updatedAt = now
    if (!failed && !w.paused && w.deleteAfterRun && !w.nextWakeAt) {
      life.workflows = life.workflows.filter(item => item.id !== workflowId)
      return save(id, life, storage) ? { ...w, deleted: true } : null
    }
    return save(id, life, storage) ? w : null
  }
  // 正式回合结束清认领租约；试运行没认领，不许清掉正在跑的正式租约。
  if (!trial) { w.claimedAt = 0; w.claimExpiresAt = 0; w.claimedWakeAt = 0; w.claimToken = ''; w.claimRequiresReceipt = false; w.deferred = false }
  if (!trial && !failed) w.gateDeferStreak = 0
  if (!trial && !failed && !w.nextWakeAt) {
    if (w.trigger.type === 'daily') w.nextWakeAt = workflowDailyNextAt(w, now, timeZone)
    else if (w.trigger.type === 'pulse') w.nextWakeAt = now + randomWakeDelayMs(w.trigger)
    else if (w.trigger.type === 'interval' && w.trigger.intervalMinutes) w.nextWakeAt = now + w.trigger.intervalMinutes * MIN
    else if (w.trigger.type === 'silence' && w.trigger.silenceMinutes) w.nextWakeAt = now + w.trigger.silenceMinutes * MIN
  }
  if (failed && !trial) {
    // 连败指数退避熔断：5m→10m→…封顶 6h；一次性不删、daily 不推进
    // 到明天冒充完成。助手运行中定的更晚唤醒保留（取更晚者）。
    let streak = 1
    for (const run of [...w.runs].reverse()) { if(run.trial)continue; if(!run.failed)break; streak++ }
    const retryAt = now + Math.min(6 * HOUR, 5 * MIN * Math.pow(2, streak - 1))
    w.nextWakeAt = Math.max(w.nextWakeAt || 0, retryAt)
    w.failureStreak = streak
    // 熔断口径统一：自建/迁移/随机卡连败到上限都暂停并留可见记录，
    // 不再自建工作流每 6 小时烧一轮永不暂停。
    if (pauseOnFailure || streak >= ALARM_MAX_FAILURES) {
      w.paused = true; w.pausedByFailure = true; w.nextWakeAt = 0; w.deferred = false
      if(!pauseOnFailure)appendExecution(life, { source: 'workflow', status: 'failed', id: w.id,
        name: w.name || '定时任务', summary: '连续 ' + streak + ' 次失败，已暂停重试，可在工作流页手动恢复' }, now)
    }
  } else if (!trial && !failed) w.failureStreak = 0
  w.runs = [...w.runs, { at: now, summary: clean(summary, 400), toolCalls: Math.floor(clamp(toolCalls, 999)), nextWakeAt: w.nextWakeAt, trial, failed }].slice(-10)
  appendWorkflowExecution(life,w,failed?'failed':status==='silent'?'silent':status==='cancelled'?'cancelled':'delivered',now,w.runs.at(-1))
  w.updatedAt = now
  // 一次性任务结束后自行删掉：跑成功、没再定下一次唤醒、且开了自删，才删。
  // 失败保留重试；试运行不删；助手运行中定了下一次唤醒说明还要继续，不删。
  if (!trial && !failed && w.deleteAfterRun && !w.nextWakeAt) {
    life.workflows = life.workflows.filter(item => item.id !== workflowId)
    return save(id, life, storage) ? { ...w, deleted: true } : null
  }
  return save(id, life, storage) ? w : null
}


// ── 随机醒卡（旧脉冲并入工作流）──────────────────────────────────────
// 每人一张「没事时随机醒来看看」卡：间隔范围助手自己改，他只掌握
// 开关/暂停（面板不给频率设置）。存量迁移幂等：旧脉冲 nextAt 带过来，
// 旧开关状态不丢（总开关关着卡先暂停但非他手动暂停，开总开关即恢复；
// 他手动暂停的卡 pausedByUser，助手和总开关都解不开）。
export function ensureRandomWakeCard(id, { now = Date.now(), storage = fallbackStorage(),
  legacyNextAt = 0, legacyEnabled = true, random = Math.random } = {}) {
  const life = readLife(id, storage)
  const existing = life.workflows.find(w => isRandomWakeCard(w))
  if (existing) {
    let changed = false
    if (existing.id !== RANDOM_WAKE_ID && !life.workflows.some(w => w.id === RANDOM_WAKE_ID)) { existing.id = RANDOM_WAKE_ID; changed = true }
    if (existing.sourceId !== RANDOM_WAKE_SOURCE) { existing.sourceId = RANDOM_WAKE_SOURCE; changed = true }
    if (existing.paused && !existing.pausedByUser && !existing.pausedByFailure && !existing.pendingToolConfirmation && legacyEnabled) {
      existing.paused = false; changed = true
      if (!existing.nextWakeAt || existing.nextWakeAt <= now) existing.nextWakeAt = now + randomWakeDelayMs(existing.trigger, random)
    }
    if (!existing.paused && !existing.pendingToolConfirmation && !existing.nextWakeAt && !existing.claimExpiresAt) {
      existing.nextWakeAt = legacyNextAt > now ? legacyNextAt : now + randomWakeDelayMs(existing.trigger, random); changed = true
    }
    if (changed) { existing.updatedAt = now; save(id, life, storage) }
    return existing
  }
  const entry = workflowFromInput({
    id: RANDOM_WAKE_ID, sourceId: RANDOM_WAKE_SOURCE, source: 'assistant',
    name: '没事时随机醒来看看',
    description: '没事时随机醒来看看：夜里安静时段不醒、正聊天不冒、几次没回先停，醒了不必须说话。',
    trigger: { type: 'pulse', minMinutes: 35, maxMinutes: 110 },
    steps: [
      { kind: 'wake', text: '随机醒来看看' },
      { kind: 'free', text: '自由活动，自己决定逛什么、玩什么，记得调用工具；想找用户就找，不想就安静' },
      { kind: 'report', text: '想分享就回来分享，不必须说话；下一次随机醒由卡自己排' },
    ],
    nextWakeAt: legacyNextAt > now ? legacyNextAt : now + randomWakeDelayMs({ minMinutes: 35, maxMinutes: 110 }, random),
    paused: !legacyEnabled,
  }, now)
  life.workflows.push(entry)
  appendWorkflowExecution(life, entry, 'created', now)
  return save(id, life, storage) ? entry : null
}
// 聊完一轮把随机醒推迟到至少 minMinutes 后，不刚聊完就又冒出来。
export function postponeRandomWake(id, now = Date.now(), storage = fallbackStorage(), random = Math.random) {
  const life = readLife(id, storage)
  const card = life.workflows.find(w => isRandomWakeCard(w))
  if (!card || card.paused) return null
  const earliest = now + card.trigger.minMinutes * MIN
  if (card.nextWakeAt && card.nextWakeAt >= earliest) return card
  card.nextWakeAt = now + randomWakeDelayMs(card.trigger, random)
  card.updatedAt = now
  return save(id, life, storage) ? card : null
}
export function randomWakeCard(id, storage = fallbackStorage()) {
  return readLife(id, storage).workflows.find(w => isRandomWakeCard(w)) || null
}
// ── 计划便签（旧 proactive plan_note 迁入，助手自己读/写）──────────────
export function readPlanNote(id, storage = fallbackStorage()) {
  return readLife(id, storage).planNote
}
export function writePlanNote(id, note, now = Date.now(), storage = fallbackStorage()) {
  const life = readLife(id, storage)
  life.planNote = { text: clean(note, 1000), updatedAt: now }
  return save(id, life, storage) ? life.planNote : null
}
export function migrateLegacyPlanNote(id, storage = fallbackStorage()) {
  const life = readLife(id, storage)
  if (life.planNote.updatedAt || life.planNote.text) return life.planNote
  try {
    const all = JSON.parse(storage?.getItem('ai-home.local.proactive') || '{}')
    const note = clean(all?.[id]?.plan_note, 1000)
    if (note) return writePlanNote(id, note, Date.now(), storage)
  } catch {}
  return life.planNote
}

// ── 旧定时/闹钟直迁工作流（收敛②）──────────────────────────────
// 每日 routine → daily 工作流；一次性 checkpoint → once 工作流。
// 逐条：按唯一源 ID 直迁 life.workflows，落盘回读确认后才移除
// 该旧条目（不再整批清：19+2 容量场景下先迁成一条、另一条明确
// 未迁，旧条目保留且不与已迁条目双轨）。容量满/落盘失败进
// unmigrated 明示，并留一条执行账（同源只记一次，不每 tick 刷）。
export function migrateLegacyLifeToWorkflows(id, now = Date.now(), storage = fallbackStorage()) {
  const migrated = [], already = [], unmigrated = []
  const noteUnmigrated = (item) => {
    unmigrated.push(item)
    const life = readLife(id, storage)
    const noted = life.executions.some(e => e.id === item.sourceId && e.status === 'failed' &&
      e.summary.includes('未迁'))
    if (!noted) {
      appendExecution(life, { source: 'workflow', status: 'failed', id: item.sourceId,
        name: item.name || '旧定时任务',
        summary: item.reason === 'capacity'
          ? '工作流已满 ' + LIFE_WORKFLOW_CAPACITY + ' 条，这条旧任务未迁，旧条目保留未停用；删掉一条工作流后会自动再迁'
          : '旧任务直迁落盘失败，未迁，旧条目保留未停用' }, now)
      save(id, life, storage)
    }
  }
  // routine 逐条迁：每条独立落盘确认、独立移除，互不牵连。
  for (const r of [...readLife(id, storage).routines]) {
    const sourceId = legacyRoutineSourceId(r)
    const nextWakeAt = r.paused ? 0 : (routineNextAt(r, now) || workflowDailyNextAt({ trigger: { type: 'daily', time: r.time, days: r.days } }, now))
    const lastAt = r.lastFiredDay ? Date.parse(r.lastFiredDay + 'T' + r.time + ':00') : 0
    const res = insertMigratedWorkflow(id, {
      id: 'legacy-routine-' + (r.id || r.time), sourceId, legacyIds: routineLegacyIds(r),
      name: r.name || '自由活动', deleteAfterRun: false,
      description: '每天 ' + r.time + ' 唤起：' + r.instruction,
      steps: [
        { kind: 'wake', text: '每天 ' + r.time + ' 唤醒' },
        { kind: 'free', text: r.instruction },
        { kind: 'report', text: '回来汇报，并决定需不需要下一次主动唤醒' },
      ],
      trigger: { type: 'daily', time: r.time, days: r.days || [] },
      nextWakeAt, nextWakeReason: '', paused: r.paused === true, pausedByUser: r.paused === true,
    }, now, storage)
    if (res.status === 'migrated' || res.status === 'already') {
      // 确认在盘后才停用/移除这一条旧 routine；移除落盘失败时
      // 旧条目留着，下轮按 already 重试移除，期间 dueRoutines
      // 已按同源抑制旧轨，不会双跑。lastRun/runs 补记同批写入。
      const life = readLife(id, storage)
      const w = life.workflows.find(x => x.id === res.workflow.id)
      if (w && lastAt && !w.lastRunAt) {
        w.lastRunAt = lastAt
        if (!w.runs.length) w.runs = [{ at: lastAt, summary: '已执行', toolCalls: 0, nextWakeAt, trial: false, failed: false }]
      }
      if (w && r.failures) w.failureStreak = Math.max(w.failureStreak || 0, r.failures)
      // 旧 routine 是他暂停的：已迁条目补归属，助手不能自己恢复。
      if (w && r.paused && !w.pausedByFailure) { w.paused = true; w.pausedByUser = true }
      life.routines = life.routines.filter(x => legacyRoutineSourceId(x) !== sourceId)
      save(id, life, storage)
      ;(res.status === 'migrated' ? migrated : already).push(res.workflow.id)
    } else {
      noteUnmigrated({ sourceId, kind: 'routine', name: r.name || '自由活动', reason: res.status })
    }
  }
  const c = readLife(id, storage).checkpoint
  if (c) {
    const sourceId = legacyCheckpointSourceId(c)
    const res = insertMigratedWorkflow(id, {
      id: 'legacy-checkpoint-' + c.wakeAt, sourceId, legacyIds: checkpointLegacyIds(c),
      name: c.goal || c.reason || '一次性任务', deleteAfterRun: true,
      description: c.reason || c.goal || '',
      steps: [
        { kind: 'wake', text: c.reason ? '到点唤醒：' + c.reason : '到点唤醒' },
        { kind: 'free', text: [c.goal, c.state, c.stopCondition].filter(Boolean).join('；') || c.reason || '自由活动，自己决定做什么，记得调用工具' },
        { kind: 'report', text: '回来汇报，并决定需不需要下一次主动唤醒' },
      ],
      trigger: { type: 'once', time: '', days: [] },
      nextWakeAt: c.pausedMs ? now + c.pausedMs : c.wakeAt, nextWakeReason: c.reason || '',
      paused: !!c.pausedMs, pausedByUser: !!c.pausedMs,
    }, now, storage)
    if (res.status === 'migrated' || res.status === 'already') {
      const life = readLife(id, storage)
      const w = life.workflows.find(x => x.id === res.workflow.id)
      if (w && c.pausedMs && !w.pausedByFailure) { w.paused = true; w.pausedByUser = true }
      if (life.checkpoint && legacyCheckpointSourceId(life.checkpoint) === sourceId) {
        life.checkpoint = null
      }
      save(id, life, storage)
      ;(res.status === 'migrated' ? migrated : already).push(res.workflow.id)
    } else {
      noteUnmigrated({ sourceId, kind: 'checkpoint', name: c.goal || c.reason || '一次性任务', reason: res.status })
    }
  }
  return { migrated, already, unmigrated, workflows: readLife(id, storage).workflows }
}

// ── 追问（独立机制，不进工作流）────────────────────────────────────────
// 助手发了问句、用户长时间没回：唤醒助手读原问句+上下文，自己决定追不追、
// 追什么。间隔与次数助手自己定（setFollowupPrefs），用户一回复即停。
export function isQuestionText(text) {
  if (typeof text !== 'string') return false
  const t = text.trim().slice(-600)
  if (!t) return false
  // 问句不一定在最后一句：看最近三句里有没有真问句。
  const sentences = t.split(/(?<=[。！？!?；;\n])/).map(x => x.trim()).filter(Boolean).slice(-3)
  return sentences.some(seg => /[?？]\s*$/.test(seg) ||
    /(吗|呢|么|嘛|好不好|行不行|要不要|想不想|是不是|有没有|能不能|可不可以)[。！!…~～]*$/.test(seg))
}
export const FOLLOWUP_EXPIRY_MS = 7 * 24 * HOUR
export function setFollowupPrefs(id, { afterMinutes, maxTimes } = {}, storage = fallbackStorage(), { byUser = false } = {}) {
  const life = readLife(id, storage)
  // 他关掉追问是硬边界：助手不能自己改回来；他重新打开才解锁。
  if (!byUser && life.followup.userLocked) return { ...life.followup, blocked: true }
  if (Number.isFinite(afterMinutes)) life.followup.afterMinutes = Math.max(15, Math.min(7 * 24 * 60, Math.round(afterMinutes)))
  if (Number.isFinite(maxTimes)) {
    const next = Math.max(0, Math.min(10, Math.round(maxTimes)))
    if (byUser && next === 0 && life.followup.maxTimes > 0) life.followup.restoreMaxTimes = life.followup.maxTimes
    life.followup.maxTimes = next
    if (byUser) life.followup.userLocked = next === 0
  }
  return save(id, life, storage) ? life.followup : null
}
// 投递前复查追问开关（P1-2）：生成期间他关掉追问就不发，
// 不只查总开关。maxTimes=0 或他锁定都算关。
export function followupDeliveryAllowed(id, storage = fallbackStorage()) {
  const prefs = readLife(id, storage).followup
  return prefs.maxTimes > 0 && !prefs.userLocked
}
export function followupCandidate(id, messages = [], now = Date.now(), storage = fallbackStorage()) {
  const life = readLife(id, storage), prefs = life.followup
  if (!prefs.maxTimes || prefs.userLocked || !Array.isArray(messages)) return null
  const rows = messages.filter(m => m && !m.pending && !m.streaming && (m.role === 'user' || m.role === 'assistant') && typeof m.content === 'string' && m.content.trim())
  const lastUserAt = rows.reduce((acc, m, i) => m.role === 'user' ? i : acc, -1)
  const after = rows.slice(lastUserAt + 1)
  // 追问消息本身不当新问句，堵住追问追追问的链式触发。
  const question = [...after].reverse().find(m => m.role === 'assistant' && isQuestionText(m.content) &&
    !String(m.id || '').startsWith('followup-') && !String(m.taskRunId || '').startsWith('followup-'))
  if (!question || !question.id) return null
  const askedAt = Date.parse(question.at || '') || 0
  if (!askedAt) return null
  // 几周前的问句过期不追：开闸也不翻旧账。
  const seen0 = prefs.seen[question.id]
  if (now - Math.max(askedAt, seen0?.lastAt || 0) > FOLLOWUP_EXPIRY_MS) return null
  const seen = prefs.seen[question.id] || { count: 0, lastAt: 0 }
  if (seen.count >= prefs.maxTimes) return null
  if ((seen.decisions || 0) >= FOLLOWUP_DECISION_MAX) return null // 判断总上限：拒绝/失败不无限重试烧量，用户回复后新问题重新计
  // 熔断账入口查（P2）：后台失败账（backgroundFailure.followup.*）
  // 此前只写不读，追问入口不查会绕过连败退避继续打模型。账在
  // 同一 storage，读不到/损坏按无熔断（不误挡正常追问）。
  let circuitRetryAt = 0
  try {
    const ledger = JSON.parse(storage?.getItem('ai-home.backgroundFailure.followup.' + id) || 'null')
    const gate = backgroundRetryGate(ledger, now)
    if (!gate.allowed) circuitRetryAt = gate.nextRetryAt
  } catch { circuitRetryAt = 0 }
  // 间隔逐次拉长：afterMinutes × 2^count。安静时段只管随机醒，追问不顺延。
  const nextAt = Math.max(Math.max(askedAt, seen.lastAt) + prefs.afterMinutes * Math.pow(2, seen.count) * MIN,
    seen.retryAt || 0, circuitRetryAt)
  return { messageId: question.id, question: question.content.trim().slice(0, 600), askedAt,
    count: seen.count, maxTimes: prefs.maxTimes, afterMinutes: prefs.afterMinutes,
    nextAt, due: now >= nextAt, circuitRetryAt,
    context: rows.filter(m => m.id !== question.id).slice(-8).map(m => ({ role: m.role, content: m.content.trim().slice(0, 400) })) }
}
// 群聊和私聊共用追问账/节奏。跨面已回复即不发起模型判断；
 // 只追最近的未回答问题，不因切窗把同一问句重复排程。
export function latestUnansweredFollowup(candidates, lastUserAt = 0) {
  return candidates.filter(c => c && c.askedAt >= lastUserAt)
    .sort((a,b) => b.askedAt-a.askedAt)[0] || null
}
// 追问已到期但被暂缓（连发未回暂停等）时，下一次调度取暂缓解除时刻，
// 不让调度器每 15 秒空转、更不跌落成整轮脉冲烧量。proactive 为
// proactiveGate 的结果；未暂缓时原样返回候选到期时刻。
export function followupEffectiveNextAt(candidate, proactive, now = Date.now()) {
  if (!candidate) return 0
  if (candidate.due && proactive && !proactive.allowed)
    return Math.max(candidate.nextAt || 0, proactive.retryAt || now + 15 * MIN)
  return candidate.nextAt || 0
}
// seen 淘汰（P2）：超上限先淘汰最旧的普通条目，decisions 达上限
// 的墓碑最后才淘汰——淘汰墓碑等于同一问句可重新烧满判断上限。
function pruneFollowupSeen(seen) {
  const keys = Object.keys(seen)
  if (keys.length <= FOLLOWUP_SEEN_MAX) return seen
  const stampOf = k => Math.max(seen[k]?.lastAt || 0, seen[k]?.decidedAt || 0)
  const evictable = keys.sort((a, b) =>
    ((seen[a]?.decisions || 0) >= FOLLOWUP_DECISION_MAX ? 1 : 0) -
    ((seen[b]?.decisions || 0) >= FOLLOWUP_DECISION_MAX ? 1 : 0) ||
    stampOf(a) - stampOf(b))
  for (const k of evictable.slice(0, keys.length - FOLLOWUP_SEEN_MAX)) delete seen[k]
  return seen
}
export function recordFollowup(id, messageId, now = Date.now(), storage = fallbackStorage()) {
  if (!messageId) return null
  const life = readLife(id, storage)
  const seen = life.followup.seen[messageId] || { count: 0, lastAt: 0 }
  // 成功投递不清零 decisions/failures（P2）：清零会让判断总上限
  // 被反复重置、总判断无界。只推进 count/lastAt。
  life.followup.seen[messageId] = { ...seen, count: seen.count + 1, lastAt: now, retryAt: 0, decidedAt: now }
  pruneFollowupSeen(life.followup.seen)
  return save(id, life, storage) ? life.followup.seen[messageId] : null
}

// 追问判断记录：follow:false/空文本/解析失败/HTTP 失败都记判断并退避，
// 不消费 maxTimes 次数，也不让 15 秒 tick 反复打模型。
// kind: 'declined'（明确不追/空）退避一个 afterMinutes；
// 'failed'（解析/HTTP 失败）退避 15 分钟。
export function recordFollowupDecision(id, messageId, kind = 'declined', now = Date.now(), storage = fallbackStorage()) {
  if (!messageId) return null
  const life = readLife(id, storage)
  const seen = life.followup.seen[messageId] || { count: 0, lastAt: 0 }
  // 失败连败指数退避（15m 起封顶 6h 熔断），declined 按助手自定节奏。
  const failures = kind === 'failed' ? (seen.failures || 0) + 1 : 0
  const backoff = kind === 'failed'
    ? Math.min(6 * HOUR, 15 * MIN * Math.pow(2, failures - 1))
    : life.followup.afterMinutes * MIN
  life.followup.seen[messageId] = { count: seen.count, lastAt: seen.lastAt || 0, failures, decisions: (seen.decisions || 0) + 1,
    retryAt: now + backoff, decidedAt: now }
  pruneFollowupSeen(life.followup.seen)
  return save(id, life, storage) ? life.followup.seen[messageId] : null
}
