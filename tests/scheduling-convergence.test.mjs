import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { migrateWorkflowsToLifeWorkflows } from '../src/workflowRetirement.mjs'
import {
  readLife, listLifeWorkflows, createLifeWorkflow, dueLifeWorkflows, dueRoutines,
  peekCheckpoint, nextWakeAt, migrateLegacyLifeToWorkflows,
  LIFE_WORKFLOW_CAPACITY,
} from '../src/autonomyLife.mjs'
import { WORKFLOW_STORAGE_KEY } from '../src/workflows.mjs'

const store = () => { const m = new Map(); return { getItem: k => m.get(k) ?? null, setItem: (k, v) => m.set(k, v) } }
const at = (h, m = 0, day = 14) => new Date(2026, 11, day, h, m).getTime()
const interval = (id, amount, unit = 'hours') => ({
  id, assistantId: 'a', name: '间隔' + id, enabled: true,
  trigger: { type: 'interval', amount, unit },
  steps: [{ id: 's', type: 'ai', prompt: '做' + id }],
})

// 存量种子直写（旧写入口已整删，测试只造存量形态）。
const seedLife=(s,id,patch)=>s.setItem('qijian.autonomyLife.v1.'+id,JSON.stringify({...readLife(id,s),...patch}))
const addRoutine=(id,r,s)=>seedLife(s,id,{routines:[...readLife(id,s).routines,
  {id:r.id,name:r.name||'',instruction:r.instruction,time:r.time,days:r.days||[],lastFiredDay:'',retryAt:0,failures:0,sourceWorkflowId:r.sourceWorkflowId||'',paused:false,resumeAfter:0}]})
const setCheckpoint=(id,c,now,s)=>seedLife(s,id,{checkpoint:{goal:c.goal||'',state:'',stopCondition:'',
  wakeAt:c.wakeAt||now+(c.wakeInMinutes||0)*60000,reason:c.reason||'',setAt:now,pausedMs:0,failures:0}})
const seedWorkflows = (s, n, assistantId = 'a') => {
  for (let i = 0; i < n; i++)
    assert.ok(createLifeWorkflow(assistantId, { name: '已有' + i, trigger: { type: 'self' }, nextWakeInMinutes: 6000 }, at(9), s), '种子工作流 ' + i)
}

test('收敛② 两条旧间隔任务直迁：不经单槽 checkpoint 互覆，两条都在且各自到期', async () => {
  const s = store()
  const rows = [interval('w1', 2), interval('w2', 3)]
  s.setItem(WORKFLOW_STORAGE_KEY, JSON.stringify(rows))
  const { migrated, unmigrated } = await migrateWorkflowsToLifeWorkflows(rows, { now: at(9), storage: s })
  assert.equal(migrated.length, 2)
  assert.equal(unmigrated.length, 0)
  const life = readLife('a', s)
  assert.equal(life.checkpoint, null, '不写 checkpoint 中转')
  assert.equal(life.routines.length, 0, '不写 routine 中转')
  const ws = listLifeWorkflows('a', s)
  assert.equal(ws.length, 2, '两条间隔任务都迁入，不互覆')
  assert.deepEqual(ws.map(w => w.sourceId).sort(), ['workflow:w1', 'workflow:w2'])
  assert.equal(ws.find(w => w.sourceId === 'workflow:w1').nextWakeAt, at(11))
  assert.equal(ws.find(w => w.sourceId === 'workflow:w2').nextWakeAt, at(12))
  assert.deepEqual(dueLifeWorkflows('a', at(11), s).map(w => w.sourceId), ['workflow:w1'])
  assert.deepEqual(dueLifeWorkflows('a', at(12), s).map(w => w.sourceId), ['workflow:w1', 'workflow:w2'])
  const kept = JSON.parse(s.getItem(WORKFLOW_STORAGE_KEY))
  assert.ok(kept.every(r => r.enabled === false && r.migratedTo === 'life-workflow'), '落盘确认后旧条目才停用')
})

test('收敛② 重复迁移幂等：同源 ID 不重复建，旧条目停用可重试', async () => {
  const s = store()
  const rows = [interval('w1', 2), interval('w2', 3)]
  s.setItem(WORKFLOW_STORAGE_KEY, JSON.stringify(rows))
  await migrateWorkflowsToLifeWorkflows(rows, { now: at(9), storage: s })
  // 模拟旧条目停用没落上（仍 enabled）时重复迁移：不重复建，只补停用
  s.setItem(WORKFLOW_STORAGE_KEY, JSON.stringify(rows))
  const again = await migrateWorkflowsToLifeWorkflows(rows, { now: at(10), storage: s })
  assert.equal(again.migrated.length, 0)
  assert.equal(again.already.length, 2)
  assert.equal(listLifeWorkflows('a', s).length, 2, '不重复建')
  assert.ok(JSON.parse(s.getItem(WORKFLOW_STORAGE_KEY)).every(r => r.enabled === false), '补停用旧条目')
  const third = await migrateWorkflowsToLifeWorkflows(
    JSON.parse(s.getItem(WORKFLOW_STORAGE_KEY)), { now: at(10), storage: s })
  assert.equal(third.migrated.length + third.already.length, 0, '已停用不再迁')
  assert.equal(listLifeWorkflows('a', s).length, 2)
})

test('收敛② 19+2 容量：迁成一条、另一条明确未迁且旧条目保持启用', async () => {
  const s = store()
  seedWorkflows(s, LIFE_WORKFLOW_CAPACITY - 1) // 已有 19 条
  const rows = [interval('w1', 2), interval('w2', 3)]
  s.setItem(WORKFLOW_STORAGE_KEY, JSON.stringify(rows))
  const { migrated, unmigrated } = await migrateWorkflowsToLifeWorkflows(rows, { now: at(9), storage: s })
  assert.equal(migrated.length, 1, '只迁得进一条')
  assert.equal(unmigrated.length, 1, '另一条明确未迁，不静默丢')
  assert.equal(unmigrated[0].workflowId, 'w2')
  assert.equal(unmigrated[0].reason, 'capacity')
  assert.match(unmigrated[0].message, /已满 20 条，未迁/)
  assert.equal(listLifeWorkflows('a', s).length, LIFE_WORKFLOW_CAPACITY)
  const kept = JSON.parse(s.getItem(WORKFLOW_STORAGE_KEY))
  assert.equal(kept.find(r => r.id === 'w1').enabled, false, '迁成的停用')
  assert.equal(kept.find(r => r.id === 'w2').enabled, true, '容量满未迁的不停用')
  // 腾出容量后重复迁移，未迁的那条补迁、不重复建已迁的
  const life = readLife('a', s)
  life.workflows = life.workflows.filter(w => w.name !== '已有0')
  s.setItem('qijian.autonomyLife.v1.a', JSON.stringify(life))
  const retry = await migrateWorkflowsToLifeWorkflows(kept, { now: at(10), storage: s })
  assert.equal(retry.migrated.length, 1)
  assert.equal(retry.migrated[0].workflowId, 'w2')
  assert.equal(listLifeWorkflows('a', s).filter(w => w.sourceId === 'workflow:w1').length, 1)
})

test('收敛② 容量全满：旧 routine/checkpoint 明确未迁、旧轨照常跑不丢', () => {
  const s = store(), now = at(9)
  seedWorkflows(s, LIFE_WORKFLOW_CAPACITY) // 已满 20
  addRoutine('a', { id: 'r1', name: '逛论坛', instruction: '去论坛', time: '09:00', days: [] }, s)
  setCheckpoint('a', { goal: '查天气', reason: '提醒穿衣', wakeAt: now }, now - 3600_000, s)
  const res = migrateLegacyLifeToWorkflows('a', now, s)
  assert.equal(res.migrated.length, 0)
  assert.equal(res.unmigrated.length, 2, '两条都明确未迁')
  assert.ok(res.unmigrated.every(u => u.reason === 'capacity'))
  const life = readLife('a', s)
  assert.equal(life.routines.length, 1, '未迁 routine 保留不停用')
  assert.ok(life.checkpoint, '未迁 checkpoint 保留不停用')
  assert.equal(dueRoutines('a', now, s).length, 1, '未迁旧轨照常到期执行，不静默丢')
  assert.ok(peekCheckpoint('a', now, s), '未迁 checkpoint 照常到期')
  assert.ok(life.executions.some(e => /未迁/.test(e.summary)), '执行账明示未迁')
  const again = migrateLegacyLifeToWorkflows('a', now + 1000, s)
  assert.equal(again.unmigrated.length, 2)
  assert.equal(readLife('a', s).executions.filter(e => /未迁/.test(e.summary)).length, 2,
    '重复 tick 不刷执行账（同源只记一次）')
})

test('收敛② 19+2 旧 routine：逐条迁、逐条移除，已迁不与旧轨双跑', () => {
  const s = store(), now = at(9)
  seedWorkflows(s, LIFE_WORKFLOW_CAPACITY - 1)
  addRoutine('a', { id: 'r1', name: '一', instruction: '做一', time: '09:00', days: [] }, s)
  addRoutine('a', { id: 'r2', name: '二', instruction: '做二', time: '09:00', days: [] }, s)
  const res = migrateLegacyLifeToWorkflows('a', now, s)
  assert.equal(res.migrated.length, 1)
  assert.equal(res.unmigrated.length, 1)
  assert.equal(res.unmigrated[0].reason, 'capacity')
  const life = readLife('a', s)
  assert.equal(life.routines.length, 1, '只移除迁成的那条，未迁的保留')
  assert.equal(life.routines[0].id, 'r2')
  assert.deepEqual(dueRoutines('a', now, s).map(r => r.id), ['r2'],
    '已迁 r1 旧轨抑制、未迁 r2 旧轨照跑，同源不双轨')
  assert.equal(dueLifeWorkflows('a', now, s).filter(w => w.sourceId === 'routine:r1').length, 1)
  // 重复迁移幂等
  const again = migrateLegacyLifeToWorkflows('a', now, s)
  assert.equal(again.migrated.length, 0)
  assert.equal(listLifeWorkflows('a', s).length, LIFE_WORKFLOW_CAPACITY)
})

test('收敛② 存量双轨残留：已迁工作流与旧 routine/checkpoint 并存时旧轨全抑制', () => {
  const s = store(), now = at(9)
  // 模拟旧版本容量场景残留：工作流已迁出、旧条目没清掉
  addRoutine('a', { id: 'routine-w1', name: '逛论坛', instruction: '去论坛', time: '09:00', days: [], sourceWorkflowId: 'w1' }, s)
  setCheckpoint('a', { goal: '查天气', reason: '提醒', wakeAt: now }, now - 3600_000, s)
  const life = readLife('a', s)
  life.workflows.push(
    { id: 'legacy-routine-routine-w1', name: '逛论坛', source: 'migrated', trigger: { type: 'daily', time: '09:00', days: [] }, nextWakeAt: now, steps: [{ kind: 'free', text: '去论坛' }] },
    { id: 'legacy-checkpoint-' + now, name: '查天气', source: 'migrated', trigger: { type: 'once', time: '', days: [] }, nextWakeAt: now, steps: [{ kind: 'free', text: '查天气' }], deleteAfterRun: true },
  )
  s.setItem('qijian.autonomyLife.v1.a', JSON.stringify(life))
  assert.equal(dueRoutines('a', now, s).length, 0, '已迁 routine 旧轨不跑')
  assert.equal(peekCheckpoint('a', now, s), null, '已迁 checkpoint 旧轨不跑')
  assert.equal(dueLifeWorkflows('a', now, s).length, 2, '只跑工作流轨')
  // 迁移收尾：认出 already、清掉旧条目、不重复建
  const res = migrateLegacyLifeToWorkflows('a', now, s)
  assert.equal(res.migrated.length, 0)
  assert.equal(res.already.length, 2)
  const after = readLife('a', s)
  assert.equal(after.routines.length, 0)
  assert.equal(after.checkpoint, null)
  assert.equal(after.workflows.length, 2)
  assert.ok(after.workflows.every(w => w.sourceId), '存量条目补写唯一源 ID')
})

test('收敛② nextWakeAt 不被已迁旧轨时刻污染', () => {
  const s = store(), now = at(9)
  addRoutine('a', { id: 'r1', name: '一', instruction: '做一', time: '10:00', days: [] }, s)
  migrateLegacyLifeToWorkflows('a', now, s)
  assert.equal(nextWakeAt('a', now, s), at(10), '工作流轨的 10 点')
  assert.equal(readLife('a', s).routines.length, 0)
})

test('收敛② 新晨间任务走现行工作流创建路径，不写 checkpoint', () => {
  const app = readFileSync(new URL('../src/App.tsx', import.meta.url), 'utf8')
  assert.doesNotMatch(app, /setCheckpoint\(/, 'App 不再创建 checkpoint')
  assert.match(app, /morning-weather-/, '晨间任务确定性 id')
  assert.match(app, /createLifeWorkflow\(a\.id,\{id:'morning-weather-/)
  // 同日重复创建幂等（确定性 id）
  const s = store()
  const input = { id: 'morning-weather-x', name: '早上查天气提醒穿衣', trigger: { type: 'once' }, nextWakeInMinutes: 1, deleteAfterRun: true }
  const first = createLifeWorkflow('a', input, at(7), s)
  const second = createLifeWorkflow('a', input, at(7, 5), s)
  assert.equal(second.id, first.id)
  assert.equal(listLifeWorkflows('a', s).length, 1, '同日不建两条晨间任务')
})
