// 自主生活块模拟验收（2026-12-26 清单删6并8补11修34）：
// 总开关全停/解锁不拦、随机卡迁移暂停改频率、旧轨零引用、追问独立、
// 正聊跨面、群聊登记、存量/零值/空状态。真机未验，源码/模拟层。
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, existsSync } from 'node:fs'
import {
  createLifeWorkflow, updateLifeWorkflow, deleteLifeWorkflow, listLifeWorkflows,
  dueLifeWorkflows, claimLifeWorkflow, finishLifeWorkflow, setLifeWorkflowPaused,
  ensureRandomWakeCard, randomWakeCard, workflowInputProblem, workflowPatchProblem, setFollowupPrefs,
  followupCandidate, isQuestionText, sentinelEvent, sentinelExpired, readLife,
  lifeStateForRestore, LIFE_STORAGE_PREFIX, RANDOM_WAKE_ID,
} from '../src/autonomyLife.mjs'
import { configurePulse, readPulse, autonomyGate, autonomyDeliveryGate } from '../src/autonomyPulse.mjs'
import { buildCapabilities } from '../src/capabilities.mjs'
import { claimCrossUnlockGroupLine } from '../src/appLockPlay.mjs'

const store = () => { const m = new Map(); return { getItem: k => m.get(k) ?? null, setItem: (k, v) => m.set(k, String(v)), removeItem: k => m.delete(k) } }
const MIN = 60000, HOUR = 60 * MIN
const T0 = Date.parse('2026-12-26T12:00:00+08:00')
const src = p => readFileSync(new URL('../' + p, import.meta.url), 'utf8')

test('总开关关全停、解锁不拦；双开关存量迁移不突然放行', () => {
  const s = store()
  // 存量：旧 enabled 开、allowMessages 关 -> 合并后关（不突然放行）
  s.setItem('qijian.autonomyPulse.v1.a', JSON.stringify({ enabled: true, allowMessages: false }))
  assert.equal(readPulse('a', s).enabled, false)
  assert.equal(autonomyGate('a', { now: T0, storage: s }).allowed, false)
  assert.equal(autonomyDeliveryGate('a', { now: T0, storage: s }).ok, false)
  // 存量双开 -> 开
  s.setItem('qijian.autonomyPulse.v1.b', JSON.stringify({ enabled: true, allowMessages: true }))
  assert.equal(readPulse('b', s).enabled, true)
  // 解锁不拦：上锁查总开关、解锁不查（源码接线）
  const app = src('src/App.tsx')
  assert.match(app, /上锁执行查总开关|autonomous_app_lock'[\s\S]{0,400}autonomyGate/, '上锁查闸')
  assert.doesNotMatch(app, /unlockAutonomousAppLock\([^)]*autonomyGate/, '解锁不查闸')
  const panel = src('src/PulseControls.tsx')
  assert.match(panel, /unlockAutonomousAppLock/, '关总开关解除已上 AI 锁')
  assert.doesNotMatch(panel, /allowMessages/, '面板只有一个总开关')
})

test('随机卡：存量迁移幂等不丢开关、用户暂停助手不能自恢复、助手改频率、顾惟无频率界面', () => {
  const s = store()
  configurePulse('a', { enabled: true }, s)
  const card = ensureRandomWakeCard('a', { now: T0, storage: s, legacyNextAt: T0 + 50 * MIN, legacyEnabled: true, random: () => 0 })
  assert.equal(card.id, RANDOM_WAKE_ID)
  assert.equal(card.nextWakeAt, T0 + 50 * MIN, '旧脉冲 nextAt 带过来')
  assert.deepEqual([card.trigger.minMinutes, card.trigger.maxMinutes], [35, 110])
  assert.equal(ensureRandomWakeCard('a', { now: T0 + MIN, storage: s, legacyEnabled: true }).nextWakeAt, T0 + 50 * MIN, '幂等不重排')
  // 助手改频率范围
  const widened = updateLifeWorkflow('a', RANDOM_WAKE_ID, { trigger: { type: 'pulse', minMinutes: 60, maxMinutes: 240 } }, T0, s)
  assert.deepEqual([widened.trigger.minMinutes, widened.trigger.maxMinutes], [60, 240])
  // 用户暂停 -> 助手不能自己恢复、ensure 不自恢复、不能删
  assert.equal(setLifeWorkflowPaused('a', RANDOM_WAKE_ID, true, T0, s), true)
  // 复扫 P1：随机卡只能改频率，update 解暂停直接拒绝（不绕用户暂停）
  assert.equal(updateLifeWorkflow('a', RANDOM_WAKE_ID, { paused: false }, T0, s), null)
  assert.match(workflowPatchProblem(randomWakeCard('a', s), { paused: false }), /只能改频率/)
  assert.equal(randomWakeCard('a', s).paused, true)
  assert.equal(ensureRandomWakeCard('a', { now: T0 + HOUR, storage: s, legacyEnabled: true }).paused, true, '用户暂停不自恢复')
  assert.equal(deleteLifeWorkflow('a', RANDOM_WAKE_ID, s), false, '随机卡不可删，只能暂停')
  // 他恢复 -> 周期类重排未来
  assert.equal(setLifeWorkflowPaused('a', RANDOM_WAKE_ID, false, T0 + HOUR, s), true)
  assert.ok(randomWakeCard('a', s).nextWakeAt > T0 + HOUR)
  // 面板无频率设置界面（只读文案+暂停）
  const panel = src('src/WorkflowPanel.tsx')
  assert.match(panel, /不知道，随机/)
  assert.doesNotMatch(panel, /minMinutes[^)]*onChange|频率.*input|input[^>]*minMinutes/, '顾惟无频率设置界面')
})

test('旧轨零引用：旧模块/旧工具/假 sentinel/假 ask 全删', () => {
  for (const f of ['src/workflowAssistantTools.mjs', 'src/workflowDelivery.ts', 'src/workflowMcp.mjs',
    'src/workflowGarden.mjs', 'src/workflowGardenAccess.mjs', 'src/workflowToolReceipt.mjs',
    'src/proactive.mjs', 'src/proactivePrompt.mjs', 'src/proactiveRules.mjs',
    'src/server/agent/ProactiveHeat.mjs'])
    assert.equal(existsSync(new URL('../' + f, import.meta.url)), false, f + ' 应整删')
  const app = src('src/App.tsx')
  for (const name of ['workflow_create', 'workflow_manage', 'proactive_plan_update', 'enqueueWorkflowDelivery', 'flushWorkflowOutput'])
    assert.equal(new RegExp('(?<![\\w])' + name + '(?![\\w])').test(app), false, name + ' 零引用')
  assert.doesNotMatch(app, /trigger:\s*\{[^}]*type:'sentinel'|enum:\[[^\]]*'sentinel'/, 'sentinel 不是工作流触发')
  assert.match(app, /enum:\['once','daily','self','interval','silence','pulse'\]/, '新触发枚举')
})

test('interval/silence 一等触发：到期、成功自动重排、入参钳制明说', () => {
  const s = store()
  const iv = createLifeWorkflow('a', { name: '间隔', trigger: { type: 'interval', intervalMinutes: 90 } }, T0, s)
  assert.equal(iv.nextWakeAt, T0 + 90 * MIN)
  assert.equal(dueLifeWorkflows('a', T0 + 89 * MIN, s).length, 0)
  assert.equal(dueLifeWorkflows('a', T0 + 90 * MIN, s).length, 1)
  claimLifeWorkflow('a', iv.id, T0 + 90 * MIN, s)
  const done = finishLifeWorkflow('a', iv.id, { summary: '做完了' }, T0 + 95 * MIN, s)
  assert.equal(done.nextWakeAt, T0 + 95 * MIN + 90 * MIN, '周期成功自动重排')
  const sil = createLifeWorkflow('a', { name: '沉默', trigger: { type: 'silence', silenceMinutes: 120 } }, T0, s)
  // 他 30 分钟前说过话：未满沉默顺延
  assert.equal(dueLifeWorkflows('a', T0 + 121 * MIN, s, { lastUserAt: T0 + 91 * MIN })
    .some(w => w.id === sil.id), false)
  assert.ok(listLifeWorkflows('a', s).find(w => w.id === sil.id).nextWakeAt >= T0 + 91 * MIN + 120 * MIN)
  // 入参问题明说不静默钳制
  assert.match(workflowInputProblem({ name: 'x', trigger: { type: 'once' }, nextWakeInMinutes: 999999 }), /30 天/)
  assert.match(workflowInputProblem({ name: 'x', trigger: { type: 'daily' } }), /time/)
  assert.match(workflowInputProblem({ name: 'x', trigger: { type: 'interval' } }), /intervalMinutes/)
  assert.equal(createLifeWorkflow('a', { name: 'x', trigger: { type: 'once' }, nextWakeInMinutes: 999999 }, T0, s), null)
})

test('熔断统一：所有 source 连败 5 次暂停；用户暂停的助手不能自恢复', () => {
  const s = store()
  const w = createLifeWorkflow('a', { name: '连败', trigger: { type: 'interval', intervalMinutes: 10 } }, T0, s)
  let now = T0 + 10 * MIN
  for (let i = 0; i < 5; i++) {
    claimLifeWorkflow('a', w.id, now, s)
    const r = finishLifeWorkflow('a', w.id, { failed: true, summary: '' }, now, s)
    now = (r.nextWakeAt || now) + MIN
    if (i < 4) assert.equal(r.paused, false)
    else assert.equal(r.paused, true, '连败 5 次熔断暂停')
  }
  const w2 = createLifeWorkflow('a', { name: '用户暂停', trigger: { type: 'daily', time: '09:00', days: [] } }, T0, s)
  setLifeWorkflowPaused('a', w2.id, true, T0, s)
  assert.equal(updateLifeWorkflow('a', w2.id, { paused: false }, T0, s).paused, true)
})

test('追问独立：他关掉锁定助手不能自开、问句看最近三句、过期不追、回复即停接线', () => {
  const s = store()
  setFollowupPrefs('a', { maxTimes: 0 }, s, { byUser: true })
  const blocked = setFollowupPrefs('a', { maxTimes: 3 }, s)
  assert.equal(blocked.blocked, true)
  assert.equal(blocked.maxTimes, 0, '他关掉助手不能自己打开')
  setFollowupPrefs('a', { maxTimes: 2 }, s, { byUser: true })
  assert.equal(setFollowupPrefs('a', { maxTimes: 3 }, s).maxTimes, 3, '他重开后助手可调')
  assert.equal(isQuestionText('在吗？你吃了吗。记得带伞'), true, '问句在最近三句里')
  const old = [
    { id: 'u1', role: 'user', content: '在', at: new Date(T0 - 9 * 24 * HOUR).toISOString() },
    { id: 'q1', role: 'assistant', content: '你吃了吗？', at: new Date(T0 - 8 * 24 * HOUR).toISOString() },
  ]
  assert.equal(followupCandidate('a', old, T0, s)?.due ?? false, false, '过期问句不追')
  const app = src('src/App.tsx')
  assert.doesNotMatch(app, /taskDetails:'追问/, '追问无牌子')
})

test('正聊跨面不冒 + 群聊登记接线', () => {
  const app = src('src/App.tsx')
  assert.match(app, /userChattingNow\(\)/, '正聊判定跨私聊/群聊/输入框')
  assert.match(app, /__qijianCircleBusy/, '群聊忙计数')
  const circle = src('src/CompanionCircle.tsx')
  assert.match(circle, /sentinelEventFromUserText/, '群聊晚安/别查登记哨兵')
  assert.match(circle, /relievePulse/, '群聊回复清未回')
})

test('查岗：watching 过期、群聊解锁 @ 一次、模板走身份卡无写死昵称', () => {
  const s = store()
  sentinelEvent('a', { type: 'goodnight' }, T0, s)
  const sen = readLife('a', s).sentinel
  assert.equal(sentinelExpired(sen, T0 + HOUR), false)
  assert.equal(sentinelExpired(sen, T0 + 19 * HOUR), true, 'watching 超 18 小时过期')
  const line1 = claimCrossUnlockGroupLine(
    { locker: 'assistant-yanweixi', unlocker: 'assistant-yanshuo', playEnabled: true, episode: 'ep1', callName: '小惟' }, s, () => 0)
  assert.ok(line1 && line1.includes('小惟'), '称呼走身份卡')
  assert.equal(claimCrossUnlockGroupLine(
    { locker: 'assistant-yanweixi', unlocker: 'assistant-yanshuo', playEnabled: true, episode: 'ep1', callName: '小惟' }, s, () => 0), null, '同一集只 @ 一次')
  for (const f of ['src/appLockPlay.mjs', 'src/App.tsx', 'src/autonomousAppLock.mjs'])
    assert.equal(src(f).includes('顾小懒'), false, f + ' 无写死昵称')
})

test('宣称对齐：capabilities submitted/available 分开、抖音别名匹配、漏宣称补全', () => {
  const caps = buildCapabilities({
    toolNames: ['web_search', 'get_weather', 'mcp_abcd1234_douyin_search'],
    submittedNames: ['web_search'], scene: 'autonomous',
  })
  const flat = JSON.stringify(caps)
  assert.match(flat, /get_weather/, 'get_weather 已宣称')
  assert.match(flat, /phone_file_read/, '手机文件全套宣称')
  assert.match(flat, /workspace_git_commit/, '工作区全套宣称')
  assert.match(flat, /send_group_message/, '发群聊宣称')
  assert.match(flat, /plan_note/, '计划便签宣称')
})

test('存量/零值/空状态：恢复不僵尸、空库不崩', () => {
  const s = store()
  assert.deepEqual(listLifeWorkflows('nobody', s), [])
  assert.equal(randomWakeCard('nobody', s), null)
  const w = createLifeWorkflow('a', { name: '过期一次', trigger: { type: 'once' }, nextWakeInMinutes: 30 }, T0, s)
  const iv = createLifeWorkflow('a', { name: '过期间隔', trigger: { type: 'interval', intervalMinutes: 60 } }, T0, s)
  const raw = s.getItem(LIFE_STORAGE_PREFIX + 'a')
  const restored = lifeStateForRestore(raw, T0 + 7 * 24 * HOUR)
  const rw = restored.workflows.find(x => x.id === w.id)
  const ri = restored.workflows.find(x => x.id === iv.id)
  assert.ok(rw.paused || !rw.nextWakeAt, '过期 once 不僵尸补跑')
  assert.ok(ri.nextWakeAt > T0 + 7 * 24 * HOUR, '过期 interval 重排未来')
})
