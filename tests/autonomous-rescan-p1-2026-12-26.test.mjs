// 自主生活块复扫 P1×5 模拟验收（2026-12-26）：
// 1 原生服务干完即停不硬撑 2 随机卡唯一只能改频率 3 存量暂停标记
// 4 群聊回复登记缓存 5 自主回合语音/图片真接通。真机未验，源码/模拟层。
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import {
  createLifeWorkflow, updateLifeWorkflow, deleteLifeWorkflow, listLifeWorkflows,
  dueLifeWorkflows, setLifeWorkflowPaused, ensureRandomWakeCard, randomWakeCard,
  workflowInputProblem, workflowPatchProblem, setFollowupPrefs, readLife,
  migrateLegacyLifeToWorkflows, LIFE_STORAGE_PREFIX, RANDOM_WAKE_ID,
} from '../src/autonomyLife.mjs'

const store = () => { const m = new Map(); return { getItem: k => m.get(k) ?? null, setItem: (k, v) => m.set(k, String(v)), removeItem: k => m.delete(k) } }
const MIN = 60000, HOUR = 60 * MIN
const T0 = Date.parse('2026-12-26T12:00:00+08:00')
const src = p => readFileSync(new URL('../' + p, import.meta.url), 'utf8')
const seedLife = (s, id, life) => s.setItem(LIFE_STORAGE_PREFIX + id, JSON.stringify(life))

test('P1-1 原生唤醒服务：JS finish 立停、长回合 renew、硬上限缩短、无 ack 早停', () => {
  const svc = src('android/app/src/main/java/com/sulzhu/aihome/AutonomyWakeService.java')
  assert.match(svc, /finishFromJs/, 'JS 回合结束停服务入口')
  assert.match(svc, /renewFromJs/, '长回合续期入口')
  assert.match(svc, /HARD_CAP_MS = 10L \* 60_000L/, '硬上限 10 分钟不再硬撑 40 分钟')
  assert.doesNotMatch(svc, /40L \* 60_000L|41L \* 60_000L/, '40/41 分钟硬撑已删')
  assert.match(svc, /ACK_TIMEOUT_MS = 60_000L/, '未 ack 60 秒停机留驻')
  assert.match(svc, /releaseWakeLock\(\)/, '停机释放 WakeLock')
  assert.match(svc, /token != service\.nudgeToken/, 'finish/renew 按 token 校验不误停新唤醒')
  const plugin = src('android/app/src/main/java/com/sulzhu/aihome/AutonomyWakePlugin.java')
  assert.match(plugin, /finishWake/, '插件 finishWake')
  assert.match(plugin, /renewWake/, '插件 renewWake')
  const bridge = src('src/autonomyWake.mjs')
  assert.match(bridge, /finishAutonomyWake/, 'JS finish 桥')
  assert.match(bridge, /renewAutonomyWake/, 'JS renew 桥')
  const app = src('src/App.tsx')
  assert.match(app, /finishAutonomyWake\(wakeToken\)/, 'tick 结束（含闸关）finish')
  assert.match(app, /renewAutonomyWake\(wakeToken\),4\*60000/, '长回合每 4 分钟续期')
  assert.match(app, /pendingWakeToken=token/, '轻推 token 登记')
  assert.match(app, /wakeAgain/, 'tick 中新唤醒不丢、不误停')
})

test('P1-2 随机卡唯一性：create/update 拒绝第二张、只能改频率、用户暂停不能绕', () => {
  const s = store()
  // 没有随机卡时也不能 create pulse（只由系统 ensure 建那一张）
  assert.match(workflowInputProblem({ name: 'x', trigger: { type: 'pulse', minMinutes: 5, maxMinutes: 9 } }), /只有一张/)
  assert.equal(createLifeWorkflow('a', { name: '第二张', trigger: { type: 'pulse', minMinutes: 5, maxMinutes: 9 } }, T0, s), null)
  const card = ensureRandomWakeCard('a', { now: T0, storage: s, legacyEnabled: true, random: () => 0 })
  assert.equal(card.id, RANDOM_WAKE_ID)
  // 已有随机卡后再 create pulse / 冒充 sourceId 都拒绝
  assert.equal(createLifeWorkflow('a', { name: '绕暂停', trigger: { type: 'pulse', minMinutes: 5, maxMinutes: 9 } }, T0, s), null)
  assert.equal(createLifeWorkflow('a', { name: '冒充', sourceId: 'pulse:random-wake', trigger: { type: 'interval', intervalMinutes: 5 } }, T0, s)?.id, RANDOM_WAKE_ID, '同源幂等返回正卡不建第二张')
  assert.equal(listLifeWorkflows('a', s).filter(w => w.trigger.type === 'pulse').length, 1)
  // 普通卡改成 pulse 拒绝
  const normal = createLifeWorkflow('a', { name: '普通', trigger: { type: 'interval', intervalMinutes: 60 } }, T0, s)
  assert.equal(updateLifeWorkflow('a', normal.id, { trigger: { type: 'pulse', minMinutes: 5, maxMinutes: 9 } }, T0, s), null)
  assert.match(workflowPatchProblem(normal, { trigger: { type: 'pulse' } }), /只有一张/)
  assert.equal(listLifeWorkflows('a', s).find(w => w.id === normal.id).trigger.type, 'interval', '拒绝后原卡不变')
  // 随机卡只能改频率：改名/步骤/暂停/下一次唤醒/自删全拒绝
  for (const patch of [{ name: '改名' }, { paused: true }, { paused: false },
    { nextWakeInMinutes: 5 }, { deleteAfterRun: true },
    { steps: [{ kind: 'free', text: 'x' }] }, { trigger: { type: 'interval', intervalMinutes: 5 } }]) {
    assert.equal(updateLifeWorkflow('a', RANDOM_WAKE_ID, patch, T0, s), null, JSON.stringify(patch))
  }
  // 只给 min 时 max 保留现值，不被默认值重置
  const widened = updateLifeWorkflow('a', RANDOM_WAKE_ID, { trigger: { type: 'pulse', minMinutes: 60 } }, T0, s)
  assert.deepEqual([widened.trigger.minMinutes, widened.trigger.maxMinutes], [60, 110])
  // 用户暂停后：改频率可以但不解暂停；create 第二张/update 解暂停都绕不过
  assert.equal(setLifeWorkflowPaused('a', RANDOM_WAKE_ID, true, T0, s), true)
  const freqWhilePaused = updateLifeWorkflow('a', RANDOM_WAKE_ID, { trigger: { minMinutes: 45, maxMinutes: 90 } }, T0, s)
  assert.equal(freqWhilePaused.paused, true, '改频率不解用户暂停')
  assert.equal(createLifeWorkflow('a', { name: '绕', trigger: { type: 'pulse', minMinutes: 5, maxMinutes: 9 } }, T0, s), null)
  assert.equal(ensureRandomWakeCard('a', { now: T0 + HOUR, storage: s, legacyEnabled: true }).paused, true)
})

test('P1-2 名额/删除口径一致 + 存量第二张 pulse 收敛', () => {
  const s = store()
  ensureRandomWakeCard('a', { now: T0, storage: s, legacyEnabled: true, random: () => 0 })
  for (let i = 0; i < 20; i++)
    assert.ok(createLifeWorkflow('a', { name: '卡' + i, trigger: { type: 'interval', intervalMinutes: 600 } }, T0, s), '普通卡 ' + i)
  assert.equal(listLifeWorkflows('a', s).length, 21, '20 普通 + 1 随机不占名额')
  assert.equal(createLifeWorkflow('a', { name: '超额', trigger: { type: 'interval', intervalMinutes: 600 } }, T0, s), null, '第 21 张普通卡拒绝')
  assert.equal(deleteLifeWorkflow('a', RANDOM_WAKE_ID, s), false, '随机卡不可删')
  const victim = listLifeWorkflows('a', s).find(w => w.name === '卡0')
  assert.equal(deleteLifeWorkflow('a', victim.id, s), true, '普通卡可删腾名额')
  assert.ok(createLifeWorkflow('a', { name: '补位', trigger: { type: 'interval', intervalMinutes: 600 } }, T0, s))
  // 存量已有第二张 pulse（用户暂停了其中一张）：读侧收敛一张且仍是用户暂停
  const s2 = store()
  seedLife(s2, 'b', { workflows: [
    { id: 'random-wake', name: '没事时随机醒来看看', trigger: { type: 'pulse', minMinutes: 35, maxMinutes: 110 }, nextWakeAt: T0 + HOUR, paused: false },
    { id: 'sneaky', name: '第二张', trigger: { type: 'pulse', minMinutes: 5, maxMinutes: 9 }, nextWakeAt: T0 + MIN, paused: true, pausedByUser: true },
    { id: 'n1', name: '普通', trigger: { type: 'interval', intervalMinutes: 60 }, nextWakeAt: T0 + HOUR },
  ] })
  const rows = listLifeWorkflows('b', s2)
  assert.equal(rows.filter(w => w.trigger.type === 'pulse').length, 1, '存量第二张收敛')
  assert.equal(rows.find(w => w.trigger.type === 'pulse').paused, true, '用户暂停不被收敛绕过')
  assert.equal(rows.find(w => w.trigger.type === 'pulse').pausedByUser, true)
  assert.equal(dueLifeWorkflows('b', T0 + 2 * HOUR, s2).some(w => w.trigger.type === 'pulse'), false, '收敛后不跑')
})

test('P1-3 存量暂停标记：paused 按用户暂停、追问 maxTimes=0 按他关锁定，面板可恢复', () => {
  const s = store()
  seedLife(s, 'a', {
    workflows: [
      { id: 'w1', name: '存量暂停', trigger: { type: 'daily', time: '09:00', days: [] }, nextWakeAt: T0 + HOUR, paused: true },
      { id: 'random-wake', name: '没事时随机醒来看看', sourceId: 'pulse:random-wake', trigger: { type: 'pulse', minMinutes: 35, maxMinutes: 110 }, nextWakeAt: T0 + HOUR, paused: true },
      { id: 'w2', name: '连败暂停', trigger: { type: 'interval', intervalMinutes: 60 }, paused: true, pausedByFailure: true },
    ],
    followup: { afterMinutes: 180, maxTimes: 0, seen: {} },
  })
  const life = readLife('a', s)
  assert.equal(life.workflows.find(w => w.id === 'w1').pausedByUser, true, '存量 paused 按用户暂停')
  assert.equal(life.workflows.find(w => w.id === 'w2').pausedByUser, false, '连败暂停不冒充用户暂停')
  assert.equal(life.followup.userLocked, true, '存量 maxTimes=0 按他关锁定')
  // 助手解不开：update 解暂停被挡、ensure 不自恢复随机卡、追问不能自开
  assert.equal(updateLifeWorkflow('a', 'w1', { paused: false }, T0, s).paused, true)
  assert.equal(ensureRandomWakeCard('a', { now: T0, storage: s, legacyEnabled: true }).paused, true)
  const blocked = setFollowupPrefs('a', { maxTimes: 3 }, s)
  assert.equal(blocked.blocked, true); assert.equal(blocked.maxTimes, 0)
  // 面板可恢复：他本人开关恢复工作流与追问
  assert.equal(setLifeWorkflowPaused('a', 'w1', false, T0, s), true)
  assert.equal(listLifeWorkflows('a', s).find(w => w.id === 'w1').paused, false)
  assert.equal(setFollowupPrefs('a', { maxTimes: 2 }, s, { byUser: true }).maxTimes, 2)
  assert.equal(readLife('a', s).followup.userLocked, false)
  // 迁移标记落盘后：助手自己关追问（maxTimes=0）不算他关，可自己重开
  assert.equal(setFollowupPrefs('a', { maxTimes: 0 }, s).maxTimes, 0)
  assert.equal(readLife('a', s).followup.userLocked, false, '新关不误锁')
  assert.equal(setFollowupPrefs('a', { maxTimes: 3 }, s).maxTimes, 3)
  // 总开关关时建的随机卡暂停不是用户暂停：开总开关自动恢复
  const s2 = store()
  const offCard = ensureRandomWakeCard('c', { now: T0, storage: s2, legacyEnabled: false, random: () => 0 })
  assert.equal(offCard.paused, true); assert.equal(offCard.pausedByUser, false)
  assert.equal(ensureRandomWakeCard('c', { now: T0 + MIN, storage: s2, legacyEnabled: true, random: () => 0 }).paused, false)
  // 旧 routine 用户暂停迁过来带归属
  const s3 = store()
  seedLife(s3, 'd', { routines: [{ id: 'r1', name: '旧日常', instruction: '逛逛', time: '10:00', days: [], paused: true }] })
  migrateLegacyLifeToWorkflows('d', T0, s3)
  const migrated = listLifeWorkflows('d', s3)[0]
  assert.equal(migrated.paused, true); assert.equal(migrated.pausedByUser, true, 'routine 暂停归属带过来')
  assert.equal(updateLifeWorkflow('d', migrated.id, { paused: false }, T0, s3).paused, true, '助手解不开')
})

test('P1-4 群聊回复登记缓存：缓存命中与群聊最后发言取 max', () => {
  const app = src('src/App.tsx')
  assert.match(app, /cached\.ref===list\)return Math\.max\(cached\.last,groupLastUserAtRef\.current\(\)\)/,
    '缓存命中也要 max 群聊最后发言')
  assert.match(app, /const stillUnanswered=\(\)=>lastPulseUserAt\(target\)<=candidate\.askedAt&&followTargetFor\(target\)/,
    '追问投递复查走 lastPulseUserAt（含群聊）')
  assert.match(app, /dueLifeWorkflows\(target,Date\.now\(\),localStorage,\{lastUserAt:lastPulseUserAt\(target\),durableReceipt:/,
    'silence 顺延走 lastPulseUserAt（含群聊）')
  // silence 模拟：群聊刚说过话（lastUserAt=群聊时刻）到期卡顺延不跑
  const s = store()
  const sil = createLifeWorkflow('a', { name: '沉默', trigger: { type: 'silence', silenceMinutes: 120 } }, T0, s)
  const groupLastAt = T0 + 100 * MIN // 私聊缓存是旧的，群聊 20 分钟前刚说话
  assert.equal(dueLifeWorkflows('a', T0 + 121 * MIN, s, { lastUserAt: groupLastAt })
    .some(w => w.id === sil.id), false, '群聊发言后未满沉默不醒')
  assert.ok(listLifeWorkflows('a', s).find(w => w.id === sil.id).nextWakeAt >= groupLastAt + 120 * MIN, '顺延到沉默满')
})

test('P1-5 自主回合语音/图片真接通：附件随投递、正文不压空、回执如实、试运行同修', () => {
  const app = src('src/App.tsx')
  // 根因：agent 回合 updateMessages 空操作，附件必须暂存随投递落聊天
  assert.match(app, /const stageAttachments=!!options\.agent&&!options\.agent\.deliverToChat/, '自主回合暂存附件')
  assert.match(app, /stagedAttachments\.push\(attachment\)/, '图片暂存')
  assert.match(app, /stagedAttachments\.push\(\{\.\.\.attachment,dataUrl:undefined,voiceTranscript\}\)/, '语音暂存带转写')
  assert.match(app, /attachments:stagedAttachments/, '附件随回合结果交给投递方')
  // 正文不被压空
  assert.match(app, /if\(voiceSent&&!stageAttachments\)answer=''/, '自主回合正文不被语音压空')
  assert.match(app, /\(voiceSent\|\|voicePending\)&&!stageAttachments/, '流式正文不被语音隐藏')
  // 回执与实际一致：暂存阶段不谎称已发进聊天
  assert.match(app, /imageAttached:!stageAttachments/, '图片回执如实')
  assert.match(app, /将随本轮汇报一起发进聊天/, '回执说明随汇报投递')
  // 校验投递合并附件；纯附件没正文也投递；闸关/校验不过清理原件不投递
  assert.match(app, /async function deliverValidatedTaskReply\([\s\S]{0,300}attachments:MessageAttachment\[\]=\[\]/, '投递带附件参数')
  assert.match(app, /if\(!String\(rawAnswer\?\?''\)\.trim\(\)&&attachments\.length\)/, '纯附件可投递不整条撤回')
  assert.match(app, /discardStagedAttachments\(attachments\)/, '未投递清理附件原件')
  // 三个投递面都传附件：工作流 / routine / 试运行
  assert.equal((app.match(/result\?\.attachments\|\|\[\](?:,stillCurrent)?\)/g) || []).length, 3, '工作流+routine+试运行都传附件')
  assert.match(app, /trialChecked=status==='ok'[\s\S]{0,200}result\?\.attachments/, '试运行同修')
  // 随机醒：附件随 message 动作投递，信封无效/为空合成 message，投递失败清理
  assert.match(app, /attachments:result\.attachments\|\|\[\]/, '随机醒结果带附件')
  assert.match(app, /deliver\(action\.text,true\)/, '随机醒投递带附件')
  assert.match(app, /合成 message 动作随附件投递/, '纯附件合成投递动作')
  // 本地 agent 回合附件落聊天
  assert.match(app, /result\.attachments\?\.length\)\{[\s\S]{0,400}attachments:result!\.attachments/, '本地 agent 附件落聊天')
  // 纯附件汇报不判失败（finish summary 有兜底）
  assert.match(app, /attachNote/, '纯附件 finish/通知有兜底文案')
})
