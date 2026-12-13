import test from 'node:test'
import assert from 'node:assert/strict'
import { planWorkflowMigration, migrateWorkflowsToAlarms, workflowInstruction } from '../src/workflowRetirement.mjs'
import { readLife, dueRoutines, markRoutinesFired, failRoutines, nextWakeAt, wakeReason } from '../src/autonomyLife.mjs'
import { WORKFLOW_STORAGE_KEY } from '../src/workflows.mjs'

const store = () => { const m = new Map(); return { getItem: k => m.get(k) ?? null, setItem: (k, v) => m.set(k, v) } }
// 本地时间构造，避免时区漂移：2026-12-14 09:00 本地
const at = (h, m = 0, day = 14) => new Date(2026, 11, day, h, m).getTime()

const forum = (id, assistantId) => ({
  id, assistantId, name: '每天10点逛论坛', enabled: true,
  trigger: { type: 'daily', time: '10:00', days: [] },
  steps: [
    { id: 's1', type: 'task', prompt: '去论坛逛逛，可以发帖回帖，看到有趣的回来分享' },
    { id: 's2', type: 'tools', toolMode: 'auto', tools: [] },
    { id: 's3', type: 'report' },
  ],
})

test('迁移计划：daily→routine，interval/silence→检查点，manual/停用跳过', () => {
  const plan = planWorkflowMigration([
    forum('w1', 'yanweixi'),
    { id: 'w2', assistantId: 'yanshuo', name: '间隔', enabled: true, trigger: { type: 'interval', amount: 2, unit: 'hours' }, steps: [{ id: 'a', type: 'ai', prompt: '问候' }] },
    { id: 'w3', assistantId: 'yanshuo', name: '手动', enabled: true, trigger: { type: 'manual' }, steps: [{ id: 'a', type: 'fixed', text: 'hi' }] },
    { id: 'w4', assistantId: 'yanshuo', name: '停用', enabled: false, trigger: { type: 'daily', time: '10:00', days: [] }, steps: [] },
  ], at(9))
  assert.equal(plan[0].kind, 'routine'); assert.equal(plan[0].time, '10:00')
  assert.match(plan[0].instruction, /论坛/)
  assert.equal(plan[1].kind, 'checkpoint'); assert.equal(plan[1].wakeAt, at(11))
  assert.equal(plan[2].kind, 'skip-manual'); assert.equal(plan[3].kind, 'skip-disabled')
  assert.equal(workflowInstruction(forum('x', 'a')), '去论坛逛逛，可以发帖回帖，看到有趣的回来分享')
})

test('一键迁移两个10点论坛工作流：转每日自定闹钟，旧数据停用保留', () => {
  const s = store()
  const rows = [forum('w-yan', 'yanweixi'), forum('w-shuo', 'yanshuo')]
  s.setItem(WORKFLOW_STORAGE_KEY, JSON.stringify(rows))
  const { migrated } = migrateWorkflowsToAlarms(rows, { now: at(9), storage: s })
  assert.equal(migrated.length, 2)
  for (const id of ['yanweixi', 'yanshuo']) {
    const life = readLife(id, s)
    assert.equal(life.routines.length, 1)
    assert.equal(life.routines[0].time, '10:00')
    assert.match(life.routines[0].instruction, /发帖/)
    assert.equal(nextWakeAt(id, at(9), s), at(10))
    assert.equal(dueRoutines(id, at(9, 59), s).length, 0)
    assert.equal(dueRoutines(id, at(10), s).length, 1, '10点到点 own-time')
  }
  const kept = JSON.parse(s.getItem(WORKFLOW_STORAGE_KEY))
  assert.equal(kept.length, 2, '数据保留不删')
  assert.ok(kept.every(r => r.enabled === false && r.migratedTo === 'autonomy-alarm'))
  // 重复迁移不重复建 routine
  migrateWorkflowsToAlarms(rows, { now: at(9), storage: s })
  assert.equal(readLife('yanweixi', s).routines.length, 1)
})

test('routine 链路：到点带理由、跑完当天不再触发、失败5分钟退避、次日再醒', () => {
  const s = store()
  migrateWorkflowsToAlarms([forum('w1', 'yanweixi')], { now: at(9), storage: s })
  assert.match(wakeReason('yanweixi', { now: at(10, 1) }, s), /每天 10:00 的自定闹钟/)
  const due = dueRoutines('yanweixi', at(10, 5), s)
  assert.equal(due.length, 1)
  failRoutines('yanweixi', due.map(r => r.id), at(10, 5), s)
  assert.equal(dueRoutines('yanweixi', at(10, 9), s).length, 0, '失败退避')
  assert.equal(dueRoutines('yanweixi', at(10, 10), s).length, 1, '退避后重试')
  markRoutinesFired('yanweixi', due.map(r => r.id), at(10, 12), s)
  assert.equal(dueRoutines('yanweixi', at(15), s).length, 0, '当天已跑不再触发')
  assert.equal(nextWakeAt('yanweixi', at(15), s), at(10, 0, 15), '次日10点再醒')
  assert.equal(dueRoutines('yanweixi', at(10, 1, 15), s).length, 1)
})
