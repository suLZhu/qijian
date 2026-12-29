// Top 批回归（2026-12-22）：Top1 自主生活真闸 + 清单 2/3/4/5/6/7/13/14/15。
// 合成实验口径：关开关/免打扰/达上限三线全拦、开闸照常；队首退避不阻塞；
// 查岗 ignore 退避不污染计数；恢复写闸；存储版本仲裁；写失败明示；
// 附件引用；未分类 MCP 按描述可达。
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import 'fake-indexeddb/auto'
import { autonomyGate, configurePulse, createPulseRuntime, recordAutonomyMessage, readPulse } from '../src/autonomyPulse.mjs'
import { createLifeWorkflow, deferLifeWorkflow, dueLifeWorkflows, claimLifeWorkflow, listLifeWorkflows } from '../src/autonomyLife.mjs'
import { createAutonomousLockRuntime } from '../src/autonomousAppLock.mjs'
import { acquireRestoreWriteGate, isRestoreWriteGateActive } from '../src/restoreWriteGate.mjs'
import { executeBackupRestore } from '../src/backupRestore.mjs'
import {
  HEAVY_VERSION_KEY, idbGet, idbSet, overlayIdbBackupLocal, readHeavyLocal, readLocalState,
  removeHeavyLocal, warmupIdbState, writeHeavyLocal, writeLocalState, __resetIdbStateForTests,
} from '../src/idbStateStore.mjs'
import { collectReferencedAssetIds, releasedAssetIds, assetIdsOfMessages } from '../src/attachmentRefs.mjs'
import { createChatToolMountPlan } from '../src/chatToolMountPlan.mjs'

function memStorage(entries = {}) {
  const m = new Map(Object.entries(entries))
  return {
    get length() { return m.size },
    key: i => [...m.keys()][i] ?? null,
    getItem: k => m.get(String(k)) ?? null,
    setItem: (k, v) => { m.set(String(k), String(v)) },
    removeItem: k => { m.delete(String(k)) },
    _map: m,
  }
}
const noon = Date.parse('2026-12-22T12:00:00+08:00')

test('Top1 真闸矩阵：关开关全拦；安静/上限只停随机不连带', async () => {
  const storage = memStorage()
  configurePulse('a', { enabled: false, allowMessages: true, dailyMessageCap: 30 }, storage)
  assert.equal(autonomyGate('a', { now: noon, timeZone: 'Asia/Shanghai', storage }).reason, 'disabled')
  configurePulse('a', { enabled: true, quietStart: '11:00', quietEnd: '13:00' }, storage)
  const quiet = autonomyGate('a', { now: noon, timeZone: 'Asia/Shanghai', storage })
  assert.equal(quiet.allowed, true, '安静时段查岗工作流追问照常'); assert.equal(quiet.quiet, true); assert.equal(quiet.randomAllowed, false); assert.ok(quiet.quietRetryAt > noon)
  configurePulse('a', { quietStart: '00:00', quietEnd: '00:00', dailyMessageCap: 0 }, storage)
  const cap0 = autonomyGate('a', { now: noon, timeZone: 'Asia/Shanghai', storage })
  assert.equal(cap0.allowed, true, '上限0不连带工作流追问查岗')
  assert.equal(cap0.capReached, true); assert.equal(cap0.randomAllowed, false)
  configurePulse('a', { dailyMessageCap: 2 }, storage)
  assert.equal(autonomyGate('a', { now: noon, timeZone: 'Asia/Shanghai', storage }).allowed, true)
  recordAutonomyMessage('a', { now: noon, timeZone: 'Asia/Shanghai', storage })
  recordAutonomyMessage('a', { now: noon, timeZone: 'Asia/Shanghai', storage })
  const capped = autonomyGate('a', { now: noon, timeZone: 'Asia/Shanghai', storage })
  assert.equal(capped.allowed, true); assert.equal(capped.capReached, true); assert.equal(capped.randomAllowed, false); assert.equal(capped.usedToday, 2)
  // force 不绕闸：关开关时到期唤醒不决策
  configurePulse('a', { enabled: false }, storage)
  let decided = 0
  const rt = createPulseRuntime({ storage, now: () => noon, decide: async () => { decided++; return { actions: [] } }, apply: async () => true })
  assert.equal(await rt.tick('a', { timeZone: 'Asia/Shanghai' }, { force: true, background: true }), false)
  assert.equal(decided, 0); rt.stop()
})

test('清单2 队首退避不阻塞后续，due 按到期排序', () => {
  const storage = memStorage()
  const now = noon
  const w1 = createLifeWorkflow('a', { name: '队首', steps: [{ text: 'x' }], nextWakeInMinutes: 1 }, now - 10000, storage)
  const w2 = createLifeWorkflow('a', { name: '后续', steps: [{ text: 'y' }], nextWakeInMinutes: 1 }, now - 5000, storage)
  // 人工把两条都拨到期（队首更早）
  const life = JSON.parse(storage.getItem([...storage._map.keys()].find(k => k.includes('autonomyLife'))))
  life.workflows.find(w => w.id === w1.id).nextWakeAt = now - 2000
  life.workflows.find(w => w.id === w2.id).nextWakeAt = now - 1000
  storage.setItem([...storage._map.keys()].find(k => k.includes('autonomyLife')), JSON.stringify(life))
  assert.deepEqual(dueLifeWorkflows('a', now, storage).map(w => w.id), [w1.id, w2.id])
  const deferred = deferLifeWorkflow('a', w1.id, '没有可用的对话窗口，已退避重试', now, storage)
  assert.ok(deferred.retryAt > now)
  assert.deepEqual(dueLifeWorkflows('a', now, storage).map(w => w.id), [w2.id])
  assert.ok(claimLifeWorkflow('a', w2.id, now, storage))
  const head = listLifeWorkflows('a', storage).find(w => w.id === w1.id)
  assert.equal(head.deferred, true, '正常暂缓只顺延（2026-12-27 P1-6）')
  assert.equal(head.gateDeferStreak, 0, '正常暂缓不计熔断账')
  assert.equal(head.failureStreak, 0)
})

test('清单3 查岗 ignore 显著退避、不污染计数、真闸拦锁', async () => {
  let now = noon, calls = 0, fg = 0
  const state = { enabled: true, hasPin: true, accessibility: true, eligible: true, assistantId: 'yanweixi',
    session: 's1', pkg: 'com.example', packages: ['com.example'], label: '示例', lockedUntil: 0, foregroundSince: now - 600000 }
  const rt = createAutonomousLockRuntime({ readState: async () => state, lastUserAt: () => now - 3 * 3600000,
    requestDecision: async () => { calls++; return JSON.stringify({ action: 'ignore' }) },
    sentinelWatching: () => 'yanweixi', onForeground: () => fg++, publish: async () => {}, clock: () => now,
    storage: () => memStorage() })
  for (let i = 0; i < 10; i++) { await rt.tick(); now += 46000 }
  rt.stop()
  assert.ok(calls <= 2, 'calls=' + calls)
  assert.equal(fg, 0)
  // 真闸关：不打模型不锁
  calls = 0
  const rt2 = createAutonomousLockRuntime({ readState: async () => state, lastUserAt: () => now - 3 * 3600000,
    requestDecision: async () => { calls++; return JSON.stringify({ action: 'lock', minutes: 10 }) },
    sentinelWatching: () => 'yanweixi', onForeground: () => fg++, publish: async () => assert.fail('闸内发布'),
    autonomyGate: () => ({ allowed: false, reason: 'disabled', retryAt: now + 60000 }),
    clock: () => now, storage: () => memStorage() })
  await rt2.tick(); rt2.stop()
  assert.equal(calls, 0)
  // 总开关关（retryAt=0）不设退避：打开总开关后下一 tick 立刻恢复，
  // 不被 5 分钟退避压住（231 smoke 自主锁夹具根因）。
  let gateOpen = false
  const rt3 = createAutonomousLockRuntime({ readState: async () => state, lastUserAt: () => now - 3 * 3600000,
    requestDecision: async () => { calls++; return JSON.stringify({ action: 'ignore' }) },
    sentinelWatching: () => 'yanweixi', onForeground: () => fg++, publish: async () => {},
    autonomyGate: () => gateOpen ? { allowed: true } : { allowed: false, reason: 'disabled', retryAt: 0 },
    clock: () => now, storage: () => memStorage() })
  await rt3.tick(); assert.equal(calls, 0)
  gateOpen = true
  await rt3.tick(); rt3.stop()
  assert.equal(calls, 1)
})

test('清单4 恢复写闸：闸内写入明示拒绝，失败必释放', async () => {
  __resetIdbStateForTests()
  globalThis.localStorage = memStorage()
  await warmupIdbState()
  const release = acquireRestoreWriteGate('备份恢复')
  await assert.rejects(writeHeavyLocal('ai-home.worldEntries', '[]'), /写闸拒绝/)
  await assert.rejects(writeLocalState({ version: 2 }), /写闸拒绝/)
  release()
  assert.equal(isRestoreWriteGateActive(), false)
  // executeBackupRestore 全程立闸，syncServer 抛错后释放
  let gateInside = false
  await assert.rejects(executeBackupRestore({
    storage: globalThis.localStorage, local: { 'ai-home.themePrefs': '{}' },
    applyIndexed: async () => async () => {},
    syncServer: async () => { gateInside = isRestoreWriteGateActive(); throw new Error('服务器失败') },
  }), /服务器失败/)
  assert.equal(gateInside, true)
  assert.equal(isRestoreWriteGateActive(), false)
})

test('清单5 版本仲裁：大变小不复活、墓碑不复活、快照半写不拼代、镜像新胜快照', async () => {
  __resetIdbStateForTests()
  const storage = memStorage()
  globalThis.localStorage = storage
  await warmupIdbState()
  const key = 'ai-home.worldEntries'
  await writeHeavyLocal(key, JSON.stringify([{ id: 'big', text: 'x'.repeat(300000) }]))
  assert.equal(await writeHeavyLocal(key, JSON.stringify([{ id: 'small' }])), 'local')
  // 模拟被杀：IDB 旧大副本还没删（手工塞回旧 envelope，版本更旧）
  const stamp = JSON.parse(storage.getItem(HEAVY_VERSION_KEY))[key]
  await idbSet('local:' + key, { v: stamp - 1, text: JSON.stringify([{ id: 'big' }]), at: 1 })
  __resetIdbStateForTests()
  globalThis.localStorage = storage
  await warmupIdbState()
  assert.deepEqual(JSON.parse(readHeavyLocal(key)).map(r => r.id), ['small'])
  // 墓碑：删除后 IDB 旧副本残留不复活
  await removeHeavyLocal(key, storage)
  await idbSet('local:' + key, { v: 1, text: JSON.stringify([{ id: 'big' }]), at: 1 })
  storage.setItem(HEAVY_VERSION_KEY, JSON.stringify({ [key]: Date.now() + 1000 }))
  __resetIdbStateForTests()
  globalThis.localStorage = storage
  await warmupIdbState()
  assert.equal(readHeavyLocal(key), null)
  // 快照半写：新代大字段已写槽、轻字段还是旧代 → 读旧完整代
  __resetIdbStateForTests()
  const storage2 = memStorage()
  globalThis.localStorage = storage2
  await warmupIdbState()
  await writeLocalState({ version: 2, themePrefs: { theme: 'paper' }, worldEntries: [{ id: 'old' }] }, storage2)
  const light = JSON.parse(storage2.getItem('ai-home.local.state'))
  await idbSet('state.heavy.b', { fields: { worldEntries: [{ id: 'half-written' }] }, updatedAt: null, generation: light.__qijianGeneration + 1000 })
  await idbSet('state.heavy.a', { fields: { worldEntries: [{ id: 'half-written' }] }, updatedAt: null, generation: light.__qijianGeneration + 1000 })
  // 两槽都是半写新代时退回更旧完整代不存在 → 不拿半写拼旧轻字段主题以外的大字段
  __resetIdbStateForTests()
  globalThis.localStorage = storage2
  await warmupIdbState()
  const { state } = await readLocalState(storage2)
  assert.equal(state.themePrefs.theme, 'paper')
  assert.notDeepEqual(state.worldEntries, [{ id: 'half-written' }])
  // 镜像比快照新：镜像胜
  await writeLocalState({ version: 2, themePrefs: { theme: 'paper' }, worldEntries: [{ id: 'snap-old' }] }, storage2)
  await writeHeavyLocal('ai-home.worldEntries', JSON.stringify([{ id: 'mirror-new' }]), storage2)
  __resetIdbStateForTests()
  globalThis.localStorage = storage2
  await warmupIdbState()
  const got = await readLocalState(storage2)
  assert.deepEqual(got.state.worldEntries, [{ id: 'mirror-new' }])
})

test('清单6 写失败回滚缓存+明示，备份导出拒绝未落盘值', async () => {
  __resetIdbStateForTests()
  const storage = memStorage()
  globalThis.localStorage = storage
  await warmupIdbState()
  const key = 'ai-home.worldEntries'
  await writeHeavyLocal(key, JSON.stringify([{ id: 'ok' }]), storage)
  const realIdb = globalThis.indexedDB
  globalThis.indexedDB = { open() { const req = {}; queueMicrotask(() => { req.error = new Error('IDB 写失败'); req.onerror?.() }); return req } }
  try {
    __resetIdbStateForTests()
    const quotaStorage = { ...storage, setItem: (k, v) => {
      if (String(v).length > 100000) { const e = new Error('quota'); e.name = 'QuotaExceededError'; throw e }
      storage.setItem(k, v)
    } }
    globalThis.localStorage = quotaStorage
    // 大值走 IDB 且失败：缓存回滚到上次落盘值，错误进诊断键
    await assert.rejects(writeHeavyLocal(key, JSON.stringify([{ id: 'bad', text: 'x'.repeat(300000) }]), quotaStorage), /落盘失败/)
    assert.match(storage.getItem('ai-home.local.stateStorageError') || '', /落盘失败/)
    await assert.rejects(overlayIdbBackupLocal({}, quotaStorage), /未成功落盘|预热失败/)
  } finally { globalThis.indexedDB = realIdb }
})

test('清单7 附件引用：共享附件不误删，独占附件释放', () => {
  const conversations = { a: [{ id: 'c1', messages: [{ id: 'm1', attachments: [{ assetId: 'shared' }, { assetId: 'only' }] }] }],
    b: [{ id: 'c2', messages: [{ id: 'm2', attachments: [{ assetId: 'shared' }] }] }] }
  const removed = assetIdsOfMessages(conversations.a[0].messages)
  const still = collectReferencedAssetIds({ conversations, messages: {}, pendingSends: {}, excludeMessageIds: new Set(['m1']) })
  assert.deepEqual(releasedAssetIds(removed, still), ['only'])
  const app = readFileSync(new URL('../src/App.tsx', import.meta.url), 'utf8')
  assert.match(app, /await persistConversationsNow\(next,activeConversationIdsRef\.current\)[\s\S]{0,400}releaseAssetsAfterPersist\(removed,next,idSet\)/)
  assert.match(app, /const complete=await readCompleteLargeChats\(\)[\s\S]{0,250}removedRows=\(complete\?\.conversations\[owner\]/)
  assert.match(app, /if\(!await persistConversationsNow\(nextAll,nextActiveIds\)\)return[\s\S]{0,1800}releaseAssetsAfterPersist\(assetIdsOfMessages\(removedRows\),nextAll/)
})

test('清单13/14/15 MCP 描述可达、余额整回合、abort 透传接线', () => {
  const tools = [{ type: 'function', function: { name: 'mcp_x_1', description: '查询日历日程安排，列出今天的会议和待办事项', parameters: { type: 'object', properties: {} } } }]
  const routes = new Map([['mcp_x_1', { name: 'list_events', connectionName: '我的小服务', person: 'a' }]])
  const plan = createChatToolMountPlan(tools, { text: '帮我看一下今天日历上有什么安排', routes })
  assert.ok(plan.selectedIds().includes('mcp_x_1') || plan.lookup('日历日程').loaded.length)
  const app = readFileSync(new URL('../src/App.tsx', import.meta.url), 'utf8')
  // 调用记录与余额监控解耦：聊天前后不再查余额快照。
  assert.doesNotMatch(app, /turnRelay|snapshotBalances|recordRelayCalls/)
  // P2-6c：MCP 调用走管线超时，pipelineSignal 与回合 abort 联动
  // （用户停止/超时都 abort 请求），body 形状不变。
  assert.ok(app.includes("signal:pipelineSignal,body:JSON.stringify({person:target,name:route!.name"))
  assert.match(app, /timeoutMs:mcpTimeoutMs,signal:abortController\.signal,label:'MCP 工具「'\+route!\.name/)
  assert.match(app, /resolveMcpToolTimeoutMs\(/)
  const lb = readFileSync(new URL('../src/localBackend.mjs', import.meta.url), 'utf8')
  assert.match(lb, /AbortSignal\.any/)
  assert.match(lb, /client\.rpc\('tools\/call', \{name, arguments: args\}, init\?\.signal\)/)
})
