import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import {
  createLifeWorkflow, updateLifeWorkflow, deleteLifeWorkflow, listLifeWorkflows,
  dueLifeWorkflows, claimLifeWorkflow, finishLifeWorkflow, setLifeWorkflowPaused,
  nextWakeAt, isQuestionText, followupCandidate, recordFollowup, setFollowupPrefs,
  lifeStateForRestore, LIFE_WORKFLOW_PERMISSION, migrateLegacyLifeToWorkflows, readLife, LIFE_STORAGE_PREFIX,
} from '../src/autonomyLife.mjs'

const store = () => { const m = new Map(); return { getItem: k => m.get(k) ?? null, setItem: (k, v) => m.set(k, v) } }
const H = 3600_000

test('工作流助手自己定：骨架三步、内容自由、下次唤醒自己定', () => {
  const s = store(), now = Date.now()
  const w = createLifeWorkflow('a', { name: '逛论坛分享', trigger: { type: 'self' }, nextWakeInMinutes: 120, nextWakeReason: '看看帖子有人回没' }, now, s)
  assert.ok(w)
  assert.deepEqual(w.steps.map(x => x.kind), ['wake', 'free', 'report'])
  assert.match(w.steps[1].text, /记得调用工具/)
  assert.equal(w.nextWakeAt, now + 120 * 60000)
  assert.equal(nextWakeAt('a', now, s), w.nextWakeAt)
  assert.equal(dueLifeWorkflows('a', now + 121 * 60000, s).length, 1)
  // 认领后清到期，运行中助手定下一次
  const claimed = claimLifeWorkflow('a', w.id, now + 121 * 60000, s)
  assert.ok(claimed)
  assert.equal(dueLifeWorkflows('a', now + 122 * 60000, s).length, 0)
  const upd = updateLifeWorkflow('a', w.id, { nextWakeInMinutes: 600, nextWakeReason: '明早再逛' }, now + 122 * 60000, s)
  assert.equal(upd.nextWakeAt, now + 722 * 60000)
  const fin = finishLifeWorkflow('a', w.id, { summary: '逛了论坛，回了两个帖', toolCalls: 7 }, now + 123 * 60000, s)
  assert.equal(fin.runs.at(-1).toolCalls, 7)
  assert.equal(fin.nextWakeAt, now + 722 * 60000, '助手定的下一次唤醒保留')
  // 不需要下一次：写 0 就停，不替他续
  updateLifeWorkflow('a', w.id, { nextWakeInMinutes: 0 }, now, s)
  assert.equal(listLifeWorkflows('a', s)[0].nextWakeAt, 0)
  // 暂停/恢复/删除
  setLifeWorkflowPaused('a', w.id, true, now, s)
  assert.equal(listLifeWorkflows('a', s)[0].paused, true)
  assert.equal(deleteLifeWorkflow('a', w.id, s), false, '他暂停的卡助手删不掉（2026-12-27 P1-3）')
  assert.equal(deleteLifeWorkflow('a', w.id, s, { byUser: true }), true, '他本人能删')
  assert.equal(listLifeWorkflows('a', s).length, 0)
})

test('daily 工作流没定下一次也排明天；失败退避重试', () => {
  const s = store(), now = new Date('2026-12-16T09:00:00').getTime()
  const w = createLifeWorkflow('a', { name: '早上问候', trigger: { type: 'daily', time: '08:00' } }, now, s)
  assert.ok(w.nextWakeAt > now, '今天已过点排明天')
  const at = w.nextWakeAt + 1000
  claimLifeWorkflow('a', w.id, at, s)
  const fin = finishLifeWorkflow('a', w.id, { summary: '早安' }, at, s)
  assert.ok(fin.nextWakeAt > at)
  claimLifeWorkflow('a', w.id, fin.nextWakeAt + 1000, s)
  const failed = finishLifeWorkflow('a', w.id, { failed: true }, fin.nextWakeAt + 1000, s)
  assert.equal(failed.nextWakeAt, fin.nextWakeAt + 1000 + 5 * 60000)
})

test('自由度文案：不规定逛什么玩什么、不规定字数、只提醒工具、必须问下一次唤醒', () => {
  assert.match(LIFE_WORKFLOW_PERMISSION, /不规定你逛什么、玩什么/)
  assert.match(LIFE_WORKFLOW_PERMISSION, /不规定你回来回几个字/)
  assert.match(LIFE_WORKFLOW_PERMISSION, /记得调用工具/)
  assert.match(LIFE_WORKFLOW_PERMISSION, /需不需要下一次主动唤醒/)
})

test('追问：问句未回才候选，用户回复即停，次数间隔助手自定', () => {
  const s = store(), now = Date.now()
  const msgs = [
    { id: 'u1', role: 'user', content: '在干嘛', at: new Date(now - 5 * H).toISOString() },
    { id: 'a1', role: 'assistant', content: '今晚想吃火锅还是烧烤？', at: new Date(now - 4 * H).toISOString() },
  ]
  const c = followupCandidate('a', msgs, now, s)
  assert.ok(c?.due, '默认3小时后到期')
  assert.equal(c.question, '今晚想吃火锅还是烧烤？')
  assert.equal(c.context.some(m=>m.content===c.question),false,'问句只出现一遍')
  assert.ok(c.context.length >= 1)
  recordFollowup('a', 'a1', now, s)
  assert.equal(followupCandidate('a', msgs, now + H, s).due, false, '追过一次等间隔')
  recordFollowup('a', 'a1', now + 3 * H, s)
  assert.equal(followupCandidate('a', msgs, now + 9 * H, s), null, '到次数上限停')
  // 用户回复后不再追
  const replied = [...msgs, { id: 'u2', role: 'user', content: '火锅', at: new Date(now).toISOString() }]
  assert.equal(followupCandidate('a', replied, now + 9 * H, s), null)
  // 不是问句不追
  assert.equal(isQuestionText('今天风很轻。'), false)
  assert.equal(isQuestionText('你吃了吗'), true)
  // 助手自定节奏
  setFollowupPrefs('a', { afterMinutes: 60, maxTimes: 1 }, s)
  const c2 = followupCandidate('b', msgs, now, s)
  assert.ok(c2)
  setFollowupPrefs('b', { afterMinutes: 60, maxTimes: 0 }, s)
  assert.equal(followupCandidate('b', msgs, now + 9 * H, s), null, 'maxTimes 0 不追')
  // 追问消息本身不当问句，堵链式追问
  const chained=[...msgs,{id:'followup-a-1-reply',role:'assistant',content:'你还没回我，到底吃哪个？',at:new Date(now).toISOString()}]
  assert.equal(followupCandidate('c',chained,now+9*H,s).messageId,'a1','跳过 followup- 消息找原问句')
  // 间隔逐次翻倍：afterMinutes=180，追过1次后要等360分钟
  const s2=store();recordFollowup('d','a1',now,s2)
  assert.equal(followupCandidate('d',msgs,now+3*H,s2).due,false,'第二次间隔翻倍未到')
  assert.equal(followupCandidate('d',msgs,now+6*H,s2).due,true,'翻倍间隔到点')
  // 安静时段只管随机醒，追问不顺延
  assert.equal(followupCandidate('e',msgs,now,s2).due,true,'追问夜里照常到期')
})

test('备份恢复：过期工作流不补跑，追问记录清掉', () => {
  const s = store(), now = Date.now()
  createLifeWorkflow('a', { name: '旧的', trigger: { type: 'once' }, nextWakeInMinutes: 60 }, now - 2 * H, s)
  const raw = s.getItem('qijian.autonomyLife.v1.a')
  const restored = lifeStateForRestore(raw, now)
  assert.equal(restored.workflows[0].nextWakeAt, 0)
  assert.deepEqual(restored.followup.seen, {})
})

test('接线：助手工具、哨兵执行、追问投递、卡片 UI', () => {
  const app = readFileSync(new URL('../src/App.tsx', import.meta.url), 'utf8')
  for (const name of ['life_workflow_list', 'life_workflow_create', 'life_workflow_update', 'life_workflow_delete', 'followup_prefs'])
    assert.match(app, new RegExp(name))
  assert.match(app, /dueLifeWorkflows\(target,Date\.now\(\),localStorage,\{lastUserAt:/)
  assert.match(app, /claimLifeWorkflow\(target,wf\.id,Date\.now\(\),localStorage,\{requireReceipt:true\}\)/)
  assert.match(app, /finishLifeWorkflow\(target,wf\.id/)
  assert.match(app, /followCandidateFor\(target,conversation\.messages\)/)
  assert.match(app, /recordFollowup\(target,candidate\.messageId\)/)
  assert.doesNotMatch(app, /taskDetails:'追问/,'追问投递不带标记细线')
  const panel = readFileSync(new URL('../src/WorkflowPanel.tsx', import.meta.url), 'utf8')
  assert.match(panel, /life-workflow-switch/)
  assert.match(panel, /workflow-canvas/)
  assert.match(panel, /migrateLegacyLifeToWorkflows/)
  assert.doesNotMatch(panel, /定时任务、闹钟与哨兵|新建定时 \/ 闹钟 \/ 哨兵/)
  assert.match(app, /migrateLegacyLifeToWorkflows\(target\)/)
  assert.match(app, /taskDetails:'工作流「'/)
  assert.match(app, /deleteAfterRun:args\.deleteAfterRun!==false/)
  assert.match(panel, /life-workflow-card/)
  assert.match(panel, /执行记录/)
  assert.match(panel, /setLifeWorkflowPaused/)
})

test('196 旧定时/闹钟迁成工作流卡：数据不丢、幂等、一次性跑完自删', () => {
  const s = store(), now = new Date('2026-12-16T21:00:00').getTime()
  s.setItem(LIFE_STORAGE_PREFIX + 'a', JSON.stringify({ ...readLife('a', s),
    routines: [{ id: 'r1', name: '逛花园', instruction: '去花园论坛逛一圈，记得调用工具', time: '10:00', days: [], lastFiredDay: '', retryAt: 0, failures: 0, sourceWorkflowId: '', paused: false, resumeAfter: 0 }],
    checkpoint: { goal: '查天气', state: '', stopCondition: '', wakeAt: now + 60 * 60000, reason: '早上提醒穿衣', setAt: now, pausedMs: 0, failures: 0 } }))
  const { migrated } = migrateLegacyLifeToWorkflows('a', now, s)
  assert.equal(migrated.length, 2)
  const rows = listLifeWorkflows('a', s)
  const daily = rows.find(w => w.trigger.type === 'daily')
  assert.equal(daily.name, '逛花园')
  assert.equal(daily.trigger.time, '10:00')
  assert.match(daily.steps[1].text, /花园论坛/)
  const once = rows.find(w => w.trigger.type === 'once')
  assert.equal(once.deleteAfterRun, true)
  assert.equal(once.nextWakeAt, now + 60 * 60000)
  assert.equal(readLife('a', s).checkpoint, null, '旧检查点已迁走')
  assert.equal(readLife('a', s).routines.length, 0, '旧 routine 已迁走，只剩工作流')
  assert.deepEqual(migrateLegacyLifeToWorkflows('a', now, s).migrated, [], '幂等不重复迁')
  assert.equal(listLifeWorkflows('a', s).length, 2)
  // 一次性跑成功且没定下一次 -> 自行删掉；失败保留重试
  claimLifeWorkflow('a', once.id, once.nextWakeAt + 1, s)
  const failed = finishLifeWorkflow('a', once.id, { failed: true }, once.nextWakeAt + 2, s)
  assert.ok(!failed.deleted && listLifeWorkflows('a', s).some(w => w.id === once.id), '失败不删')
  claimLifeWorkflow('a', once.id, failed.nextWakeAt + 1, s)
  const done = finishLifeWorkflow('a', once.id, { summary: '提醒完了' }, failed.nextWakeAt + 2, s)
  assert.equal(done.deleted, true)
  assert.equal(listLifeWorkflows('a', s).length, 1)
  // 助手运行中定了下一次唤醒 -> 不自删
  const w2 = createLifeWorkflow('a', { name: '一次', trigger: { type: 'once' }, nextWakeInMinutes: 30, deleteAfterRun: true }, now, s)
  claimLifeWorkflow('a', w2.id, now + 31 * 60000, s)
  updateLifeWorkflow('a', w2.id, { nextWakeInMinutes: 600 }, now + 31 * 60000, s)
  const kept = finishLifeWorkflow('a', w2.id, { summary: '还要再来' }, now + 32 * 60000, s)
  assert.ok(!kept.deleted)
})
