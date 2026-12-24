// 工作流退役：定时任务改自定闹钟（每日 routine / 检查点）+ 哨兵。
// 旧工作流数据保留不删；一键迁移后停用（enabled:false + migratedAt 标记），不再调度。
import { addRoutine, setCheckpoint } from './autonomyLife.mjs'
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

// 迁移计划：daily→每日 routine；interval/silence→检查点（醒来后助手自己再定下一次）；manual→无闹钟可转。
export function planWorkflowMigration(workflows, now = Date.now()) {
  return (Array.isArray(workflows) ? workflows : []).map(w => {
    const base = { workflowId: w.id, assistantId: w.assistantId, name: clean(w.name, 80), instruction: workflowInstruction(w) }
    if (!w.enabled) return { ...base, kind: 'skip-disabled' }
    const t = w.trigger || {}
    if (t.type === 'daily' && /^([01]\d|2[0-3]):[0-5]\d$/.test(t.time || ''))
      return { ...base, kind: 'routine', time: t.time, days: Array.isArray(t.days) ? t.days : [] }
    if (t.type === 'interval' && UNIT_MS[t.unit] && t.amount > 0)
      return { ...base, kind: 'checkpoint', wakeAt: now + t.amount * UNIT_MS[t.unit],
        reason: `旧工作流「${base.name}」已转自定闹钟；做完后用 set_alarm 给自己定下一次（间隔约 ${t.amount} ${{ minutes: '分钟', hours: '小时', days: '天' }[t.unit]}）。` }
    if (t.type === 'silence' && t.hours > 0)
      return { ...base, kind: 'checkpoint', wakeAt: now + t.hours * UNIT_MS.hours,
        reason: `旧工作流「${base.name}」已转自定闹钟；醒来先看他多久没说话，没必要就安静并再定下一次。` }
    return { ...base, kind: 'skip-manual' }
  })
}

// 一键迁移：写 routine/检查点，旧工作流停用并打标记，数据保留。
export function migrateWorkflowsToAlarms(workflows, { now = Date.now(), storage = globalThis.localStorage } = {}) {
  const plan = planWorkflowMigration(workflows, now)
  const done = []
  for (const item of plan) {
    if (item.kind === 'routine') {
      const routine = addRoutine(item.assistantId,
        { name: item.name, instruction: item.instruction, time: item.time, days: item.days, sourceWorkflowId: item.workflowId },
        storage)
      if (routine) done.push({ ...item, routineId: routine.id })
    } else if (item.kind === 'checkpoint') {
      const cp = setCheckpoint(item.assistantId,
        { goal: item.instruction, reason: item.reason, wakeAt: item.wakeAt, stopCondition: '做完或确认没必要后，用 set_alarm 定下一次或安静收工' },
        now, storage)
      if (cp) done.push({ ...item, wakeAt: cp.wakeAt })
    }
  }
  if (done.length && storage && !ordinaryRestoreWriteError(storage)) {
    try {
      // 工作流键是重键：冷写合并/spill 后真值只在 IDB+缓存，localStorage
      // 副本已被清掉。直读 localStorage 会拿到空数组、停用标记写不回去，
      // 旧工作流仍启用、重复迁移。真 localStorage 走重键层，假 storage
      // （单测）保持直读直写。
      const heavy = storage === globalThis.localStorage
      const rows = JSON.parse((heavy ? readHeavyLocal(WORKFLOW_STORAGE_KEY, storage) : storage.getItem(WORKFLOW_STORAGE_KEY)) || '[]')
      const ids = new Set(done.map(d => d.workflowId))
      const next = rows.map(row => row && ids.has(row.id)
        ? { ...row, enabled: false, migratedAt: now, migratedTo: 'autonomy-alarm' } : row)
      if (heavy) void writeHeavyLocal(WORKFLOW_STORAGE_KEY, JSON.stringify(next), storage).catch(() => {})
      else storage.setItem(WORKFLOW_STORAGE_KEY, JSON.stringify(next))
      globalThis.window?.dispatchEvent(new CustomEvent(WORKFLOW_EVENT, { detail: { migrated: [...ids] } }))
    } catch { /* 迁移已写入闹钟；旧数据标记失败不回滚，列表仍可手动停用 */ }
  }
  return { plan, migrated: done,
    skipped: plan.filter(p => p.kind.startsWith('skip')) }
}
