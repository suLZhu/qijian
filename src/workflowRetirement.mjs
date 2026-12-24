// 工作流退役收敛（②调度）：旧工作流按唯一源 ID 直接迁入
// life.workflows，不再先转 routine/checkpoint 中转——checkpoint
// 是单槽，两条间隔任务中转会互相覆盖丢一条；routine 中转再迁
// 又会在容量满时与新工作流同源双轨。逐条落盘回读确认后才停用
// 对应旧条目；容量满明确报未迁，旧条目保持启用不静默丢。
import { insertMigratedWorkflow, legacyWorkflowSourceId, workflowDailyNextAt, LIFE_WORKFLOW_CAPACITY } from './autonomyLife.mjs'
import { WORKFLOW_STORAGE_KEY, WORKFLOW_EVENT } from './workflows.mjs'
import { readHeavyLocal, writeHeavyLocal } from './idbStateStore.mjs'
import { ordinaryRestoreWriteError } from './restoreWriteGate.mjs'

export const WORKFLOW_RETIRED_NOTE = '旧版工作流数据保留，可一键转成现在的工作流卡。'

const clean = (v, max) => typeof v === 'string' ? v.trim().slice(0, max) : ''

// 从步骤里提炼给助手的目标说明：任务说明优先，其次 AI/MCP/提示词/固定消息。
export function workflowInstruction(workflow) {
  const steps = Array.isArray(workflow?.steps) ? workflow.steps : []
  for (const type of ['task', 'ai', 'mcp', 'prompt', 'fixed']) {
    const step = steps.find(s => s?.type === type && clean(s.prompt || s.text, 600))
    if (step) return clean(step.prompt || step.text, 600)
  }
  if (steps.some(s => s?.type === 'memory')) return '整理一下记忆，看看最近有什么值得记住的。'
  return clean(workflow?.name, 200)
}

const UNIT_MS = { minutes: 60_000, hours: 3_600_000, days: 86_400_000 }
const UNIT_LABEL = { minutes: '分钟', hours: '小时', days: '天' }

// 迁移计划：daily→daily 工作流；interval/silence→once 工作流
// （到点唤醒，做完助手自己用 life_workflow_update 定下一次）；
// manual/停用明确跳过不迁。sourceId 是唯一源 ID，重复迁移靠它幂等。
export function planWorkflowMigration(workflows, now = Date.now()) {
  return (Array.isArray(workflows) ? workflows : []).map(w => {
    const base = { workflowId: w.id, assistantId: w.assistantId, name: clean(w.name, 80),
      instruction: workflowInstruction(w), sourceId: legacyWorkflowSourceId(w.id) }
    if (!w.enabled) return { ...base, kind: 'skip-disabled' }
    const t = w.trigger || {}
    if (t.type === 'daily' && /^([01]\d|2[0-3]):[0-5]\d$/.test(t.time || '')) {
      // 今天还没跑过且已过点：保持旧 routine 的补跑语义（nextWakeAt
      // 落今天时刻、已到期）；今天跑过才排明天。
      const [h, m] = t.time.split(':').map(Number)
      const todayAt = new Date(now); todayAt.setHours(h, m, 0, 0)
      const ranToday = Number.isFinite(w.lastRun) && w.lastRun >= new Date(now).setHours(0, 0, 0, 0)
      const nextWakeAt = !ranToday && todayAt.getTime() <= now &&
          !(Array.isArray(t.days) && t.days.length && !t.days.includes(todayAt.getDay()))
        ? todayAt.getTime()
        : workflowDailyNextAt({ trigger: { type: 'daily', time: t.time, days: t.days || [] } }, now)
      return { ...base, kind: 'workflow', trigger: { type: 'daily', time: t.time, days: Array.isArray(t.days) ? t.days : [] },
        time: t.time, days: Array.isArray(t.days) ? t.days : [], nextWakeAt }
    }
    if (t.type === 'interval' && UNIT_MS[t.unit] && t.amount > 0)
      return { ...base, kind: 'workflow', trigger: { type: 'once', time: '', days: [] },
        nextWakeAt: now + t.amount * UNIT_MS[t.unit],
        reason: `旧工作流「${base.name}」已直迁为工作流；做完后用 life_workflow_update 给这条工作流定下一次（间隔约 ${t.amount} ${UNIT_LABEL[t.unit]}），或用 set_alarm 定一次性唤醒。` }
    if (t.type === 'silence' && t.hours > 0)
      return { ...base, kind: 'workflow', trigger: { type: 'once', time: '', days: [] },
        nextWakeAt: now + t.hours * UNIT_MS.hours,
        reason: `旧工作流「${base.name}」已直迁为工作流；醒来先看他多久没说话，没必要就安静并定下一次。` }
    return { ...base, kind: 'skip-manual' }
  })
}

function readOldRows(storage) {
  const heavy = storage === globalThis.localStorage
  const raw = heavy ? readHeavyLocal(WORKFLOW_STORAGE_KEY, storage) : storage?.getItem(WORKFLOW_STORAGE_KEY)
  const rows = JSON.parse(raw || '[]')
  return Array.isArray(rows) ? rows : []
}

// 停用单条旧工作流并确认落盘：重键等 writeHeavyLocal 真落 IDB、
// 回读到 enabled:false 才算停用成功。失败返回 false 明示，
// 调用方不许报已迁完（重复迁移会按 already 重试停用）。
async function disableOldWorkflow(storage, workflowId, now) {
  if (!storage || ordinaryRestoreWriteError(storage)) return false
  try {
    const heavy = storage === globalThis.localStorage
    const rows = readOldRows(storage)
    if (!rows.some(row => row && row.id === workflowId)) return true // 旧行已不在，无可停用
    const next = rows.map(row => row && row.id === workflowId
      ? { ...row, enabled: false, migratedAt: now, migratedTo: 'life-workflow' } : row)
    if (heavy) await writeHeavyLocal(WORKFLOW_STORAGE_KEY, JSON.stringify(next), storage)
    else storage.setItem(WORKFLOW_STORAGE_KEY, JSON.stringify(next))
    const confirmed = readOldRows(storage).find(row => row && row.id === workflowId)
    if (!confirmed || confirmed.enabled !== false) return false
    globalThis.window?.dispatchEvent(new CustomEvent(WORKFLOW_EVENT, { detail: { migrated: [workflowId] } }))
    return true
  } catch { return false }
}

// 一键直迁：逐条 insert（落盘回读确认）→ 逐条停用旧条目（落盘
// 确认）。容量满/落盘失败进 unmigrated 明示，旧条目保持启用。
export async function migrateWorkflowsToLifeWorkflows(workflows, { now = Date.now(), storage = globalThis.localStorage } = {}) {
  const plan = planWorkflowMigration(workflows, now)
  const migrated = [], already = [], unmigrated = []
  for (const item of plan) {
    if (item.kind !== 'workflow') continue
    const res = insertMigratedWorkflow(item.assistantId, {
      id: 'legacy-workflow-' + item.workflowId,
      sourceId: item.sourceId,
      name: item.name || '自由活动',
      description: item.trigger.type === 'daily'
        ? '每天 ' + item.time + ' 唤起：' + item.instruction
        : item.reason || item.instruction,
      steps: [
        { kind: 'wake', text: item.trigger.type === 'daily' ? '每天 ' + item.time + ' 唤醒' : '到点唤醒' + (item.reason ? '：' + item.reason : '') },
        { kind: 'free', text: item.instruction },
        { kind: 'report', text: '回来汇报，并决定需不需要下一次主动唤醒' },
      ],
      trigger: item.trigger,
      nextWakeAt: item.nextWakeAt,
      nextWakeReason: item.reason || '',
      deleteAfterRun: false,
    }, now, storage)
    if (res.status === 'capacity' || res.status === 'save-failed' || res.status === 'invalid') {
      unmigrated.push({ ...item, reason: res.status, capacity: LIFE_WORKFLOW_CAPACITY,
        message: res.status === 'capacity'
          ? '工作流已满 ' + LIFE_WORKFLOW_CAPACITY + ' 条，未迁，旧条目保持启用'
          : '直迁落盘失败，未迁，旧条目保持启用' })
      continue
    }
    // 已确认在盘（migrated/already）才停用旧条目。
    const disabled = await disableOldWorkflow(storage, item.workflowId, now)
    const record = { ...item, lifeWorkflowId: res.workflow.id, oldDisabled: disabled }
    if (!disabled) {
      unmigrated.push({ ...record, reason: 'old-disable-failed',
        message: '已迁入工作流，但旧条目停用落盘未确认；重复迁移会重试停用，期间按唯一源 ID 不双跑' })
    }
    ;(res.status === 'migrated' ? migrated : already).push(record)
  }
  return { plan, migrated, already, unmigrated,
    skipped: plan.filter(p => p.kind.startsWith('skip')) }
}

// 旧名保留兼容调用方，语义已是直迁 life.workflows，不再经闹钟中转。
export const migrateWorkflowsToAlarms = migrateWorkflowsToLifeWorkflows
