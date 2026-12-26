// 82c04a5 再扫残留全修 · 调度+杂项 P2：P1-5 认领令牌/闸退避上限/
// 生成前退避、晚安去模板与引用不登记、sentinel 保存失败不发、
// routine defer 上限、日期口径、seen 有界、草稿形状、remind 冷却键、
// saveWorkflow 写序、原生 PIN/missed/legacy/nudge 与 App 接线。
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import 'fake-indexeddb/auto'
import {
  createLifeWorkflow, listLifeWorkflows, claimLifeWorkflow, finishLifeWorkflow,
  releaseLifeWorkflowClaim, deferLifeWorkflowForGate, dueLifeWorkflows,
  sentinelEvent, sentinelEventFromUserText, detectGoodnight, detectStopCheck,
  readLife, dueRoutines, deferRoutines, routineNextAt, LIFE_STORAGE_PREFIX,
  workflowDailyNextAt, dayKeyInZone, GATE_DEFER_MAX, ROUTINE_DEFER_MAX,
  setLifeWorkflowPaused, recordLifeExecution, listLifeExecutions,
} from '../src/autonomyLife.mjs'
import { createAutonomousLockRuntime, AUTONOMOUS_LOCK_COOLDOWN_KEY } from '../src/autonomousAppLock.mjs'
import { emptyTokenLedger, ingestTokenEntries, pruneTokenLedgerSeen, TOKEN_LEDGER_SEEN_MAX } from '../src/tokenLedger.mjs'
import { createChatDraftStore, validChatDraftsShape, CHAT_DRAFTS_KEY } from '../src/chatDrafts.mjs'
import { RESTORE_JOURNAL_KEY } from '../src/restoreWriteGate.mjs'
import { idbDelete, __resetIdbStateForTests } from '../src/idbStateStore.mjs'


// 存量种子直写（旧写入口已整删，测试只造存量形态）。
const seedLife=(s,id,patch)=>s.setItem(LIFE_STORAGE_PREFIX+encodeURIComponent(id),JSON.stringify({...readLife(id,s),...patch}))
const addRoutine=(id,r,s)=>seedLife(s,id,{routines:[...readLife(id,s).routines,
  {id:r.id,name:r.name||'',instruction:r.instruction,time:r.time,days:r.days||[],lastFiredDay:'',retryAt:0,failures:0,sourceWorkflowId:r.sourceWorkflowId||'',paused:false,resumeAfter:0}]})
const seedCheckpoint=(id,c,now,s)=>{const cp={goal:c.goal||'',state:'',stopCondition:'',
  wakeAt:c.wakeAt||now+(c.wakeInMinutes||0)*60000,reason:c.reason||'',setAt:now,pausedMs:0,failures:0}
  seedLife(s,id,{checkpoint:cp});return cp}
const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const MIN = 60000, HOUR = 3600000
const T0 = new Date('2026-12-23T22:00:00').getTime()
const YAN = 'assistant-yanweixi', SHUO = 'assistant-yanshuo'
function mem(entries = {}) {
  const m = new Map(Object.entries(entries))
  return {
    map: m,
    get length() { return m.size },
    key: i => [...m.keys()][i] ?? null,
    getItem: k => m.get(String(k)) ?? null,
    setItem: (k, v) => { m.set(String(k), String(v)) },
    removeItem: k => { m.delete(String(k)) },
  }
}
const src = rel => readFileSync(join(ROOT, rel), 'utf8')

// ── P1-5 认领令牌 ───────────────────────────────────────────────────
test('P1-5 迟到 release/finish 带旧令牌不清新认领、不双跑', () => {
  const s = mem()
  const w = createLifeWorkflow('a', { name: '工作流', trigger: { type: 'once' }, nextWakeInMinutes: 5 }, T0, s)
  const first = claimLifeWorkflow('a', w.id, T0 + 5 * MIN, s)
  assert.ok(first.claimToken, '认领返回令牌')
  // 租约过期后重新认领（新令牌）
  const second = claimLifeWorkflow('a', w.id, T0 + 5 * MIN + 46 * MIN, s)
  // nextWakeAt 已被首次认领清掉，靠 recover 路径重排后才能再认领；
  // 若 second 为空则先走 due 恢复再认领
  let claimed = second
  if (!claimed) {
    const due = dueLifeWorkflows('a', T0 + 5 * MIN + 46 * MIN + 6 * MIN, s)
    assert.equal(due.length, 1, '过期认领恢复待重试')
    claimed = claimLifeWorkflow('a', w.id, due[0].nextWakeAt, s)
  }
  assert.ok(claimed.claimToken && claimed.claimToken !== first.claimToken, '新认领换新令牌')
  const now = claimed.claimedAt + MIN
  assert.equal(releaseLifeWorkflowClaim('a', w.id, '旧回合迟到释放', now, s, first.claimToken), null,
    '旧令牌 release 被拒')
  assert.equal(finishLifeWorkflow('a', w.id, { summary: '旧回合迟到结算', claimToken: first.claimToken }, now, s), null,
    '旧令牌 finish 被拒（superseded 不重放）')
  const row = listLifeWorkflows('a', s)[0]
  assert.equal(row.claimToken, claimed.claimToken, '新认领未被清掉')
  assert.ok(row.claimExpiresAt > now, '新租约仍在，不双跑')
  // 本次令牌正常结算；结算后再重放同一令牌被拒
  const done = finishLifeWorkflow('a', w.id, { summary: '做完了', claimToken: claimed.claimToken }, now + MIN, s)
  assert.ok(done)
  assert.equal(finishLifeWorkflow('a', w.id, { summary: '重放', claimToken: claimed.claimToken }, now + 2 * MIN, s), null,
    '已结算令牌重放被拒')
})

test('P1-5 闸暂缓指数退避 + 上限暂停，手动恢复真重排', () => {
  const s = mem()
  const w = createLifeWorkflow('a', { name: '闸关工作流', trigger: { type: 'once' }, nextWakeInMinutes: 5 }, T0, s)
  let now = T0 + 5 * MIN
  const retries = []
  for (let i = 0; i < GATE_DEFER_MAX; i++) {
    const r = deferLifeWorkflowForGate('a', w.id, '闸关', now, s)
    assert.ok(r, '第 ' + (i + 1) + ' 次生成前退避')
    retries.push(r.retryAt ? r.retryAt - now : 0)
    if (r.retryAt) now = r.retryAt
  }
  assert.deepEqual(retries.slice(0, 3), [15 * MIN, 30 * MIN, 60 * MIN], '退避翻倍不是固定 15 分钟')
  const row = listLifeWorkflows('a', s)[0]
  assert.equal(row.paused, true, '到上限暂停，不再整夜空转')
  assert.equal(row.nextWakeAt, 0)
  assert.match(row.runs.at(-1).summary, /闸门暂缓.*暂停/)
  assert.equal(row.failureStreak || 0, 0, '闸暂缓不记失败 streak')
  assert.equal(setLifeWorkflowPaused('a', w.id, false, now + MIN, s), true)
  const resumed = listLifeWorkflows('a', s)[0]
  assert.equal(resumed.paused, false)
  assert.equal(resumed.gateDeferStreak, 0, '手动恢复清闸暂缓账')
  assert.ok(resumed.nextWakeAt > now, '恢复后有下一次唤醒')
})

test('P1-5 release 共用闸暂缓上限；短间隔重复暂缓不刷满', () => {
  const s = mem()
  const w = createLifeWorkflow('a', { name: '释放上限', trigger: { type: 'once' }, nextWakeInMinutes: 5 }, T0, s)
  let now = T0 + 5 * MIN
  for (let i = 0; i < GATE_DEFER_MAX; i++) {
    const claimed = claimLifeWorkflow('a', w.id, now, s)
    assert.ok(claimed, 'claim ' + i)
    const r = releaseLifeWorkflowClaim('a', w.id, '投递闸关', now + MIN, s, claimed.claimToken)
    assert.ok(r)
    if (r.retryAt) now = r.retryAt
  }
  assert.equal(listLifeWorkflows('a', s)[0].paused, true, 'release 路径同样有上限')
  // 短间隔重复暂缓（聊天结束唤醒提前到期）不计数
  const s2 = mem()
  const w2 = createLifeWorkflow('a', { name: '短间隔', trigger: { type: 'once' }, nextWakeInMinutes: 5 }, T0, s2)
  deferLifeWorkflowForGate('a', w2.id, '闸关', T0 + 5 * MIN, s2)
  const row2 = listLifeWorkflows('a', s2)[0]
  // 人为把 nextWakeAt 拉回过去模拟聊天结束唤醒，5 分钟后又暂缓
  const life = JSON.parse(s2.getItem([...s2.map.keys()][0]))
  life.workflows[0].nextWakeAt = T0 + 10 * MIN
  s2.setItem([...s2.map.keys()][0], JSON.stringify(life))
  deferLifeWorkflowForGate('a', w2.id, '闸关', T0 + 10 * MIN, s2)
  assert.equal(listLifeWorkflows('a', s2)[0].gateDeferStreak, row2.gateDeferStreak, '10 分钟内重复暂缓不计数')
})

test('routine defer 上限：指数退避、到上限跳过今天留记录', () => {
  const s = mem()
  addRoutine('a', { id: 'r1', name: '自由活动', instruction: '逛论坛', time: '10:00' }, s)
  let now = new Date('2026-12-23T10:00:00').getTime()
  assert.equal(dueRoutines('a', now, s).length, 1)
  const gaps = []
  for (let i = 0; i < ROUTINE_DEFER_MAX; i++) {
    deferRoutines('a', ['r1'], now, s)
    const row = readLife('a', s).routines[0]
    if (row.retryAt) { gaps.push(row.retryAt - now); now = row.retryAt }
  }
  assert.deepEqual(gaps.slice(0, 3), [15 * MIN, 30 * MIN, 60 * MIN])
  const row = readLife('a', s).routines[0]
  assert.equal(row.retryAt, 0, '到上限不再退避重试')
  assert.ok(row.lastFiredDay, '跳过今天，明天日常排程再来')
  assert.equal(dueRoutines('a', now, s).length, 0, '今天不再到期空转')
  assert.ok(listLifeExecutions('a', s).some(e => /暂缓.*今天停止/.test(e.summary)), '留可见记录')
})

// ── 晚安/哨兵 ───────────────────────────────────────────────────────
test('晚安引用/讨论/否定不登记，本人直述登记', () => {
  for (const text of ['他说“晚安”就走了', '「晚安」是什么意思', '比如我说晚安的时候', '如果我说晚安你会查岗吗',
    '不要说晚安，我还不睡', '还没睡呢，晚安先欠着', '刚才你说晚安了']) {
    assert.equal(detectGoodnight(text), false, text)
  }
  for (const text of ['晚安，我睡了', '困了，先睡了', 'good night']) {
    assert.equal(detectGoodnight(text), true, text)
  }
  assert.equal(detectStopCheck('他说“别查了”'), false)
  assert.equal(detectStopCheck('别查了，今晚别管我'), true)
  const s = mem()
  const r = sentinelEventFromUserText('a', '他说“晚安”就走了', T0, s)
  assert.notEqual(readLife('a', s).sentinel.state, 'watching', '引用晚安不进查岗')
  assert.equal(r.saved, true)
})

test('sentinelEvent 保存失败不发 action（journal 期间）', () => {
  const s = mem({ [RESTORE_JOURNAL_KEY]: JSON.stringify({ id: 'leftover', at: T0 }) })
  const r = sentinelEvent('a', { type: 'goodnight' }, T0, s)
  assert.equal(r.saved, false)
  assert.equal(r.action, null, '状态没落盘不发晚安/解锁，重启不重发')
  const s2 = mem()
  sentinelEvent('a', { type: 'goodnight' }, T0, s2)
  const s2j = mem({ ...Object.fromEntries(s2.map), [RESTORE_JOURNAL_KEY]: JSON.stringify({ id: 'x', at: T0 }) })
  const r2 = sentinelEvent('a', { type: 'screen-off-no-use' }, T0 + 30 * MIN, s2j)
  assert.equal(r2.action, null, 'journal 期间不发 unlock-goodnight')
  assert.equal(r2.saved, false)
})

test('重复晚安不重置查岗时钟（入队+flush 双登记幂等）', () => {
  const s = mem()
  sentinelEvent('a', { type: 'goodnight' }, T0, s)
  const first = readLife('a', s).sentinel
  sentinelEvent('a', { type: 'goodnight' }, T0 + 5 * MIN, s)
  const second = readLife('a', s).sentinel
  assert.equal(second.goodnightAt, first.goodnightAt)
  assert.equal(second.nextCheckAt, first.nextCheckAt, '检查时钟不被推后')
})

// ── 日期口径 ────────────────────────────────────────────────────────
test('routine/daily 按配置时区墙钟，不混设备本地', () => {
  // 2026-12-23T16:30Z = 上海 12-24 00:30 / 纽约 12-23 11:30
  const now = Date.parse('2026-12-23T16:30:00Z')
  assert.equal(dayKeyInZone(now, 'Asia/Shanghai'), '2026-12-24')
  assert.equal(dayKeyInZone(now, 'America/New_York'), '2026-12-23')
  const routine = { time: '10:00', days: [], lastFiredDay: '', retryAt: 0 }
  // 纽约今天 10:00 已过且未跑 = 已到期；上海今天 10:00 还没到
  assert.ok(routineNextAt(routine, now, 'America/New_York') <= now, '纽约口径已到期补跑')
  assert.ok(routineNextAt(routine, now, 'Asia/Shanghai') > now, '上海口径未到期')
  const daily = { trigger: { type: 'daily', time: '10:00', days: [] } }
  const shNext = workflowDailyNextAt(daily, now, 'Asia/Shanghai')
  assert.equal(dayKeyInZone(shNext, 'Asia/Shanghai'), '2026-12-24')
  assert.equal(new Date(shNext).toISOString(), '2026-12-24T02:00:00.000Z', '上海 10:00 = UTC 02:00')
})

// ── 账本 seen 有界 ──────────────────────────────────────────────────
test('tokenLedger seen 有界：淘汰后重扫不双加', () => {
  const ledger = emptyTokenLedger()
  const mk = (id, day) => ({ id, assistantId: 'a', channelKey: 'c', channel: 'x', model: 'm',
    subscription: false, identified: true, site: '', promptTokens: 10, completionTokens: 5,
    cachedTokens: 0, reasoningTokens: 0, at: new Date(day * 86400000).toISOString() })
  const entries = []
  for (let i = 0; i < 120; i++) entries.push(mk('e' + i, 20000 + Math.floor(i / 10)))
  assert.equal(ingestTokenEntries(ledger, entries), 120)
  const dropped = pruneTokenLedgerSeen(ledger, 50)
  assert.ok(dropped > 0 && ledger.seen.length <= 50, 'seen 压回上限内')
  assert.ok(ledger.seenCutoffDay > 0, '记淘汰 cutoff')
  const callsBefore = Object.values(ledger.rows)[0].calls
  assert.equal(ingestTokenEntries(ledger, entries), 0, '重扫存量不双加（淘汰区间跳过）')
  assert.equal(Object.values(ledger.rows)[0].calls, callsBefore)
  assert.equal(ingestTokenEntries(ledger, [mk('new-1', 20030)]), 1, 'cutoff 后新记录照常入账')
  assert.ok(TOKEN_LEDGER_SEEN_MAX >= 10000)
})

// ── 草稿形状 ────────────────────────────────────────────────────────
test('草稿非字符串条目按损坏保留原文，不滤掉覆盖', () => {
  assert.equal(validChatDraftsShape({ a: 'x' }), true)
  assert.equal(validChatDraftsShape({ a: 123 }), false)
  assert.equal(validChatDraftsShape({ a: null }), false)
  const raw = JSON.stringify({ scope1: '真草稿', scope2: 123 })
  const s = mem({ [CHAT_DRAFTS_KEY]: raw })
  const store = createChatDraftStore(s)
  store.set('scope3', '新输入')
  const backup = s.getItem(CHAT_DRAFTS_KEY + '.corrupt-backup')
  assert.ok(backup && backup.includes('scope2'), '原文保留到 corrupt-backup')
})

// ── remind 冷却键 ───────────────────────────────────────────────────
test('remind 冷却按助手|应用：换 session 不重置、双人不共享', async () => {
  const counters = { requests: 0, published: [] }
  const clock = { now: T0 }
  const storage = mem()
  const state = { current: null }
  const mkState = (duty, session) => ({
    enabled: true, assistantId: duty, owners: [YAN, SHUO],
    packagesByOwner: { [YAN]: ['com.a'], [SHUO]: ['com.a'] }, packages: ['com.a'],
    pkg: 'com.a', label: '应用A', session, eligible: true,
    foregroundSince: clock.now - 2 * MIN, lockedUntil: 0, hasPin: true, accessibility: true,
  })
  const runtime = duty => createAutonomousLockRuntime({
    clock: () => clock.now, storage: () => storage,
    readState: async () => state.current, lastUserAt: () => T0 - 3 * HOUR,
    sentinelWatching: () => duty,
    autonomyGate: () => ({ allowed: true, messagesAllowed: true }),
    requestDecision: async () => { counters.requests++; return '{"action":"remind","message":"别刷了"}' },
    apply: async () => true,
    publish: async (id, d, meta) => counters.published.push([id, d.action, meta?.runId]),
  })
  state.current = mkState(YAN, 's1')
  await runtime(YAN).tick()
  assert.equal(counters.published.length, 1)
  assert.ok(counters.published[0][2], 'publish 带 runId 对账')
  // 切走再切回换 session：冷却不重置
  clock.now += 5 * MIN
  state.current = mkState(YAN, 's2')
  await runtime(YAN).tick()
  assert.equal(counters.requests, 1, '换 session 不重置 remind 冷却')
  // 另一位助手同应用：不共享冷却
  state.current = mkState(SHUO, 's3')
  await runtime(SHUO).tick()
  assert.equal(counters.requests, 2, '双人不共享冷却账')
  const keys = Object.keys(JSON.parse(storage.getItem(AUTONOMOUS_LOCK_COOLDOWN_KEY)))
  assert.ok(keys.includes(YAN + '|com.a') && keys.includes(SHUO + '|com.a'), '冷却键按助手|应用')
})

// ── 旧工作流写序已随写入口整删 ─────────────────────────────────────
test('旧 saveWorkflow 写入口整删；journal 期间新工作流不落盘、解除后照常建', async () => {
  const mod = await import('../src/workflows.mjs')
  for (const name of ['saveWorkflow', 'deleteWorkflow', 'lastWorkflowWriteError', 'whenWorkflowWriteSettled'])
    assert.equal(name in mod, false, name)
  const s = mem({ [RESTORE_JOURNAL_KEY]: JSON.stringify({ id: 'leftover', at: T0 }) })
  assert.equal(createLifeWorkflow('a', { name: '恢复期', trigger: { type: 'once' }, nextWakeInMinutes: 30 }, T0, s), null)
  s.removeItem(RESTORE_JOURNAL_KEY)
  assert.ok(createLifeWorkflow('a', { name: '恢复后', trigger: { type: 'once' }, nextWakeInMinutes: 30 }, T0, s))
})

// ── 执行账统一 id ───────────────────────────────────────────────────
test('执行账无 id 时生成并落盘稳定', () => {
  const s = mem()
  const row = recordLifeExecution('a', { source: 'sentinel', status: 'delivered', name: '晚安', summary: 'x' }, T0, s)
  assert.ok(row.id.startsWith('exec-'))
  assert.equal(listLifeExecutions('a', s)[0].id, row.id, '读回 id 不漂移')
})

// ── App/原生接线（源码断言） ────────────────────────────────────────
test('接线：生成前闸/令牌/晚安生成/入队登记/冷读/备份/夜梦', () => {
  const app = src('src/App.tsx')
  assert.match(app, /deferLifeWorkflowForGate\(target,wf\.id/, '工作流生成前闸退避接线')
  assert.match(app, /releaseLifeWorkflowClaim\(target,wf\.id,.*claimToken\)/, 'release 带令牌')
  assert.match(app, /claimToken,timeZone:/, 'finish 带令牌与时区')
  assert.doesNotMatch(app, /你终于睡了。锁都给你解开了/, '晚安固定文案已删')
  assert.doesNotMatch(app, /好好休息，晚安，梦里有我/, '晚安模板句已删')
  assert.match(app, /晚安文案去写死/, '晚安用助手自己的话生成')
  assert.match(app, /sentinelEventFromUserText\(target,text\)\n\s+commitPending/, '缓发入队即登记晚安')
  assert.match(app, /clearColdReadMarkers\(\)/, '云模式清冷读标记接线')
  assert.doesNotMatch(app, /lastWorkflowWriteErrorInfo/, '旧工作流失败账已随写入口整删')
  assert.match(app, /claimSentinelDuty\(watchers\)/, 'claimSentinelDuty 真接线')
  assert.match(app, /ackAutonomyWake/, 'nudge 回执接线')
  assert.match(app, /挂载外检查/, '自动备份周期检查')
  assert.match(app, /夜梦后台/, '夜梦后台运行')
  const backend = src('src/localBackend.mjs')
  assert.match(backend, /autonomyDeliveryGate\(person/, '听觉哨兵跟总开关')
  assert.doesNotMatch(backend, /isQuietHour\(quiet/, '听觉不再用旧免打扰配置')
})

test('原生：PIN 清计数/落盘/衰减、missed 上限、legacy 超限、nudge ack', () => {
  const pin = src('android/app/src/main/java/com/sulzhu/aihome/AppLockStore.java')
  assert.match(pin, /remove\("pinFailCount"\)\.remove\("pinLockUntil"\)\.remove\("pinLastFailAt"\)\.commit\(\)/, 'setPin 清计数同步落盘')
  assert.match(pin, /pinLastFailAt/, '失败计数衰减')
  const wake = src('android/app/src/main/java/com/sulzhu/aihome/AutonomyWakeStore.java')
  assert.match(wake, /catchUpAttempts/, 'missed 补跑尝试计数')
  assert.match(wake, /< 3\) missed = true/, 'missed 最多尝试 3 次')
  assert.match(wake, /整表同步不清未确认 missed/, 'schedule 保留未确认 missed')
  const lock = src('android/app/src/main/java/com/sulzhu/aihome/AutonomousAppLock.java')
  assert.match(lock, /legacyOverflow/, 'legacy 名单溢出保留')
  assert.match(lock, /"id","audit-/, '原生 audit 带统一 id')
  const main = src('android/app/src/main/java/com/sulzhu/aihome/MainActivity.java')
  assert.match(main, /ackAutonomyWake/, 'nudge ack 桥')
  assert.match(main, /autonomyWakeAcked/, 'ack 状态可查')
  const svc = src('android/app/src/main/java/com/sulzhu/aihome/AutonomyWakeService.java')
  assert.match(svc, /autonomyWakeAcked\(nudgeToken\)/, '服务按 ack 决定留驻通知')
  const panel = src('src/AutonomyAppLockSettings.tsx')
  assert.match(panel, /ownLock/, '状态面板只认本人的锁')
  const docs = src('docs/deployment.md')
  assert.match(docs, /AI_HOME_TRUST_PROXY=1/, 'TRUST_PROXY 部署文档')
})
