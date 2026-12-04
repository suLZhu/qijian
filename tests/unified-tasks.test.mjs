import test from 'node:test'
import assert from 'node:assert/strict'
import {
  WORKFLOW_STORAGE_KEY,
  saveWorkflow,
  readWorkflows,
  projectScheduledTask,
  unifiedScheduledTasks,
  scheduledTaskDisplay,
} from '../src/workflows.mjs'

const store = () => { const data = new Map(); return { getItem: k => data.get(k) ?? null, setItem: (k, v) => data.set(k, String(v)) } }
const fixed = { id: 's1', type: 'fixed', text: '到点了', notify: true }
const workflow = (storage, trigger, options = {}) => saveWorkflow({ id: options.id ?? 'w', assistantId: 'a', name: options.name ?? '示例', enabled: options.enabled !== false, trigger, steps: [fixed], ...options }, storage, options.createdAt ?? Date.parse('2026-01-01T00:00:00Z'))

// 旧定时任务的原始结构（与 /api/tasks 返回同构，snake_case）
const legacyTask = (over = {}) => ({
  id: 'old-1', person: 'a', title: '旧定时任务', prompt: '提醒内容',
  run_at: '2030-12-03T01:23:44.321Z', recurrence: 'once', interval_minutes: 0,
  status: 'scheduled', created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-01T00:00:00Z',
  created_by: 'a', temporary: 1, conversation_id: 'conv-1', execution_mode: 'reminder',
  last_run_at: null, last_error: '',
  ...over,
})

test('unifiedScheduledTasks 合并新版工作流与旧任务，按助手过滤，标注来源', () => {
  const storage = store()
  workflow(storage, { type: 'daily', time: '09:00', days: [] }, { id: 'w1', name: '每日问候' })
  const legacy = [legacyTask({ id: 'old-1', title: '一次性提醒' }), legacyTask({ id: 'old-2', person: 'b', title: '别人助手的' })]
  const unified = unifiedScheduledTasks(readWorkflows(storage), legacy, 'Asia/Shanghai', 'a')
  // 只返回助手 a 的任务
  assert.equal(unified.length, 2)
  assert.deepEqual(unified.map(r => r.id).sort(), ['old-1', 'w1'])
  // 来源标注
  const w1 = unified.find(r => r.id === 'w1')
  const old1 = unified.find(r => r.id === 'old-1')
  assert.equal(w1.source, 'workflow')
  assert.equal(old1.source, 'legacy')
  // 新版工作流保留 trigger/steps
  assert.equal(w1.trigger.type, 'daily')
  assert.equal(w1.steps.length, 1)
  // 旧任务投影成工作流结构，legacy 字段保留完整调度信息
  assert.ok(old1.legacy, 'legacy field preserved')
  assert.equal(old1.legacy.conversationId, 'conv-1')
  assert.equal(old1.legacy.createdBy, 'a')
  assert.equal(old1.legacy.temporary, true)
  assert.equal(old1.legacy.executionMode, 'reminder')
})

test('unifiedScheduledTasks 去重：同 ID 只留一份（新版工作流优先）', () => {
  const storage = store()
  workflow(storage, { type: 'manual' }, { id: 'dup' })
  const legacy = [legacyTask({ id: 'dup', title: '同名旧任务' })]
  const unified = unifiedScheduledTasks(readWorkflows(storage), legacy)
  assert.equal(unified.length, 1)
  assert.equal(unified[0].source, 'workflow')
})

test('unifiedScheduledTasks 过滤无效旧任务', () => {
  const storage = store()
  workflow(storage, { type: 'manual' }, { id: 'w1' })
  const legacy = [
    legacyTask({ id: 'ok' }),
    { id: '', person: 'a', title: '空ID' },                              // 空 ID
    { id: 'bad-time', person: 'a', run_at: '不是时间' },                 // 无效时间
    { id: 'no-person', person: '', run_at: '2030-01-01T00:00:00Z' },    // 空 person
    null,                                                                  // null
  ]
  const unified = unifiedScheduledTasks(readWorkflows(storage), legacy)
  assert.deepEqual(unified.map(r => r.id).sort(), ['ok', 'w1'])
})

test('scheduledTaskDisplay: once 旧任务不显示"仅手动"，显示"定时一次"与时间', () => {
  const storage = store()
  const legacy = [legacyTask({ id: 'once-1', recurrence: 'once', interval_minutes: 0, run_at: '2030-12-03T01:23:44.321Z' })]
  const unified = unifiedScheduledTasks(readWorkflows(storage), legacy, 'Asia/Shanghai')
  const once = unified.find(r => r.id === 'once-1')
  const display = scheduledTaskDisplay(once)
  assert.ok(display.trigger.includes('定时一次'), `once 任务展示应含"定时一次"，实际: ${display.trigger}`)
  assert.ok(!display.trigger.includes('仅手动'), `once 任务不应显示"仅手动"，实际: ${display.trigger}`)
  // legacy.runAt 保留原始调度时间
  assert.equal(once.legacy.runAt, '2030-12-03T01:23:44.321Z')
})

test('scheduledTaskDisplay: interval 旧任务显示间隔与下次执行', () => {
  const storage = store()
  const legacy = [legacyTask({ id: 'int-1', recurrence: 'daily', interval_minutes: 120, run_at: '2030-12-03T01:23:44.321Z' })]
  const unified = unifiedScheduledTasks(readWorkflows(storage), legacy)
  const intv = unified.find(r => r.id === 'int-1')
  const display = scheduledTaskDisplay(intv)
  assert.ok(display.trigger.includes('120') || display.trigger.includes('2 小时') || display.trigger.includes('分钟'), `interval 展示应含间隔信息，实际: ${display.trigger}`)
})

test('scheduledTaskDisplay: 新版工作流用 workflowTriggerSummary', () => {
  const storage = store()
  workflow(storage, { type: 'daily', time: '09:00', days: [1, 3] }, { id: 'w1' })
  workflow(storage, { type: 'manual' }, { id: 'w2' })
  const unified = unifiedScheduledTasks(readWorkflows(storage), [])
  const d1 = scheduledTaskDisplay(unified.find(r => r.id === 'w1'))
  const d2 = scheduledTaskDisplay(unified.find(r => r.id === 'w2'))
  assert.ok(d1.trigger.includes('09:00'), `daily 展示应含时间，实际: ${d1.trigger}`)
  assert.ok(d2.trigger.includes('仅手动'), `manual 新版工作流应显示"仅手动"，实际: ${d2.trigger}`)
})

test('unifiedScheduledTasks 保留旧任务暂停状态与原会话', () => {
  const storage = store()
  const legacy = [
    legacyTask({ id: 'paused-1', status: 'paused', conversation_id: 'origin-window' }),
    legacyTask({ id: 'completed-1', status: 'completed' }),
    legacyTask({ id: 'agent-1', execution_mode: 'agent', conversation_id: 'agent-conv' }),
  ]
  const unified = unifiedScheduledTasks(readWorkflows(storage), legacy)
  const paused = unified.find(r => r.id === 'paused-1')
  const completed = unified.find(r => r.id === 'completed-1')
  const agent = unified.find(r => r.id === 'agent-1')
  assert.equal(paused.enabled, false, 'paused 任务 enabled=false')
  assert.equal(paused.legacy.status, 'paused')
  assert.equal(paused.legacy.conversationId, 'origin-window')
  assert.equal(completed.enabled, false, 'completed 任务 enabled=false')
  assert.equal(agent.legacy.executionMode, 'agent')
  assert.equal(agent.legacy.conversationId, 'agent-conv')
  // agent 任务的 step 类型应为 ai
  assert.equal(agent.steps[0].type, 'ai')
})

test('迁移等价：projectScheduledTask 投影后再 unifiedScheduledTasks 仍可追溯到原始调度信息', () => {
  // 验证旧任务经过投影→统一查询后，所有调度字段不丢失
  const original = legacyTask({ id: 'eq-1', recurrence: 'weekly', interval_minutes: 0, run_at: '2030-12-03T01:23:44.321Z', conversation_id: 'weekly-conv', created_by: 'user-x', temporary: 0, execution_mode: 'agent' })
  const projected = projectScheduledTask(original, 'Asia/Shanghai')
  assert.ok(projected, 'projectScheduledTask 不应返回 null')
  // unifiedScheduledTasks 接收原始旧任务（不是投影后的），内部会投影
  const unified = unifiedScheduledTasks([], [original], 'Asia/Shanghai')
  assert.equal(unified.length, 1)
  const u = unified[0]
  // 调度信息可追溯
  assert.equal(u.legacy.runAt, original.run_at)
  assert.equal(u.legacy.recurrence, 'weekly')
  assert.equal(u.legacy.intervalMinutes, 0)
  assert.equal(u.legacy.conversationId, 'weekly-conv')
  assert.equal(u.legacy.createdBy, 'user-x')
  assert.equal(u.legacy.temporary, false)
  assert.equal(u.legacy.executionMode, 'agent')
})
