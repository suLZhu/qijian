import test from 'node:test'
import assert from 'node:assert/strict'
import { planWorkflowMigration, migrateWorkflowsToLifeWorkflows, workflowInstruction } from '../src/workflowRetirement.mjs'
import { readLife, listLifeWorkflows, dueLifeWorkflows, nextWakeAt, claimLifeWorkflow, finishLifeWorkflow } from '../src/autonomyLife.mjs'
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

test('迁移计划：daily/interval/silence 直迁工作流，manual/停用跳过', () => {
  const plan = planWorkflowMigration([
    forum('w1', 'yanweixi'),
    { id: 'w2', assistantId: 'yanshuo', name: '间隔', enabled: true, trigger: { type: 'interval', amount: 2, unit: 'hours' }, steps: [{ id: 'a', type: 'ai', prompt: '问候' }] },
    { id: 'w3', assistantId: 'yanshuo', name: '手动', enabled: true, trigger: { type: 'manual' }, steps: [{ id: 'a', type: 'fixed', text: 'hi' }] },
    { id: 'w4', assistantId: 'yanshuo', name: '停用', enabled: false, trigger: { type: 'daily', time: '10:00', days: [] }, steps: [] },
  ], at(9))
  assert.equal(plan[0].kind, 'workflow'); assert.equal(plan[0].trigger.type, 'daily'); assert.equal(plan[0].time, '10:00')
  assert.equal(plan[0].sourceId, 'workflow:w1')
  assert.match(plan[0].instruction, /论坛/)
  assert.equal(plan[1].kind, 'workflow'); assert.equal(plan[1].trigger.type, 'interval'); assert.equal(plan[1].trigger.intervalMinutes, 120); assert.equal(plan[1].nextWakeAt, at(11))
  assert.equal(plan[2].kind, 'skip-manual'); assert.equal(plan[3].kind, 'skip-disabled')
  assert.equal(workflowInstruction(forum('x', 'a')), '去论坛逛逛，可以发帖回帖，看到有趣的回来分享')
})

test('一键直迁两个10点论坛工作流：进 life.workflows，旧数据停用保留，不经 routine/checkpoint', async () => {
  const s = store()
  const rows = [forum('w-yan', 'yanweixi'), forum('w-shuo', 'yanshuo')]
  s.setItem(WORKFLOW_STORAGE_KEY, JSON.stringify(rows))
  const { migrated } = await migrateWorkflowsToLifeWorkflows(rows, { now: at(9), storage: s })
  assert.equal(migrated.length, 2)
  for (const id of ['yanweixi', 'yanshuo']) {
    const life = readLife(id, s)
    assert.equal(life.routines.length, 0, '不经 routine 中转')
    assert.equal(life.checkpoint, null, '不经 checkpoint 中转')
    const ws = listLifeWorkflows(id, s)
    assert.equal(ws.length, 1)
    assert.equal(ws[0].trigger.type, 'daily'); assert.equal(ws[0].trigger.time, '10:00')
    assert.match(ws[0].steps[1].text, /发帖/)
    assert.equal(nextWakeAt(id, at(9), s), at(10))
    assert.equal(dueLifeWorkflows(id, at(9, 59), s).length, 0)
    assert.equal(dueLifeWorkflows(id, at(10), s).length, 1, '10点到点工作流轨')
  }
  const kept = JSON.parse(s.getItem(WORKFLOW_STORAGE_KEY))
  assert.equal(kept.length, 2, '数据保留不删')
  assert.ok(kept.every(r => r.enabled === false && r.migratedTo === 'life-workflow'))
  // 重复迁移不重复建
  await migrateWorkflowsToLifeWorkflows(rows, { now: at(9), storage: s })
  assert.equal(listLifeWorkflows('yanweixi', s).length, 1)
})

test('daily 工作流链路：到点认领、跑完排次日、失败退避重试', async () => {
  const s = store()
  await migrateWorkflowsToLifeWorkflows([forum('w1', 'yanweixi')], { now: at(9), storage: s })
  const w = listLifeWorkflows('yanweixi', s)[0]
  const due = dueLifeWorkflows('yanweixi', at(10, 5), s)
  assert.equal(due.length, 1)
  const claimed = claimLifeWorkflow('yanweixi', w.id, at(10, 5), s)
  assert.ok(claimed)
  const failed = finishLifeWorkflow('yanweixi', w.id, { summary: '没跑成', failed: true, claimToken: claimed.claimToken }, at(10, 6), s)
  assert.ok(failed.nextWakeAt > at(10, 6), '失败退避')
  assert.equal(dueLifeWorkflows('yanweixi', at(10, 7), s).length, 0, '退避期不重跑')
  const retry = dueLifeWorkflows('yanweixi', failed.nextWakeAt, s)
  assert.equal(retry.length, 1, '退避后重试')
  const claimed2 = claimLifeWorkflow('yanweixi', w.id, failed.nextWakeAt, s)
  const done = finishLifeWorkflow('yanweixi', w.id, { summary: '逛完了', claimToken: claimed2.claimToken }, failed.nextWakeAt + 60000, s)
  assert.equal(done.nextWakeAt, at(10, 0, 15), '跑完排次日10点')
  assert.equal(dueLifeWorkflows('yanweixi', at(15), s).length, 0, '当天不再触发')
})
