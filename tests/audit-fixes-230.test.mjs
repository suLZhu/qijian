import 'fake-indexeddb/auto'
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'

const storageMap = new Map()
globalThis.localStorage = { getItem: k => storageMap.get(k) ?? null, setItem: (k, v) => storageMap.set(k, String(v)), removeItem: k => storageMap.delete(k) }
const fakeStorage = () => { const map = new Map(); return { map, getItem: k => map.get(k) ?? null, setItem: (k, v) => map.set(k, String(v)), removeItem: k => map.delete(k) } }
const T0 = Date.parse('2026-12-19T12:00:00+08:00')
const TZ = 'Asia/Shanghai'

test('A2 画像空产出不推进游标不标 bootstrapped；游标不越过未取记忆', async () => {
  const { runOrganizeRound } = await import('../src/memoryOrganizeRound.mjs')
  const { readProfileState } = await import('../src/profileTraits.mjs')
  const conversations = [{ id: 's1', messages: [
    { id: 'u1', role: 'user', at: '2026-12-18T21:00:00+08:00', content: '明天周六我想去江边骑车，回来顺路买桂花糕' },
    { id: 'u2', role: 'user', at: '2026-12-19T09:00:00+08:00', content: '昨晚睡得不错，今天先把记忆整理做完' },
    { id: 'u3', role: 'user', at: '2026-12-19T09:05:00+08:00', content: '下周三去医院复查，提醒我带医保卡' },
    { id: 'a1', role: 'assistant', at: '2026-12-19T09:06:00+08:00', content: '好，我都记下了' },
  ] }]
  const dayReply = traits => JSON.stringify({
    midTerm: { days: [{ date: '2026-12-19', detail: '他上午做记忆整理，下周三复查。', highlights: ['复查'], events: [], sourceIds: ['u2'] }] },
    ...(traits === undefined ? {} : { traits }), facts: [],
  })
  // traits 缺失
  let store = fakeStorage()
  let result = await runOrganizeRound({ person: 'audit-profile-1', conversations, memories: [], now: () => T0, storage: store, timeZone: TZ,
    generate: async () => dayReply(undefined) })
  assert.equal(result.status, 'partial', '漏 12-18 属部分产出不冒充成功，中期照常落盘')
  let profile = readProfileState('audit-profile-1', store)
  assert.ok(!profile?.bootstrapped, 'traits 缺失不标 bootstrapped')
  assert.ok(!profile?.cursor, 'traits 缺失不推进游标')
  assert.ok(profile.nextAttemptAt > T0, '退避重试')
  // traits 全被剔除（证据 id 不存在 → apply 剔除）
  store = fakeStorage()
  result = await runOrganizeRound({ person: 'audit-profile-2', conversations, memories: [], now: () => T0, storage: store, timeZone: TZ,
    generate: async () => dayReply([{ subject: 'user', kind: 'routine', statement: '他周末骑车', evidenceIds: ['不存在的id'] }]) })
  assert.equal(result.traits, 0)
  profile = readProfileState('audit-profile-2', store)
  assert.ok(!profile?.bootstrapped && !profile?.cursor, '全剔除不推进不打底')
  // 记忆证据取满 48 上限时游标不动，未取旧记忆不被跳过
  store = fakeStorage()
  const memories = Array.from({ length: 60 }, (_, i) => ({
    id: 'm' + i, title: '记忆' + i, content: '内容' + i, lifecycle: 'active',
    importSource: 'operit', updatedAt: new Date(T0 - (60 - i) * 3600000).toISOString(),
  }))
  result = await runOrganizeRound({ person: 'audit-profile-3', conversations, memories, now: () => T0, storage: store, timeZone: TZ,
    generate: async () => dayReply([{ subject: 'user', kind: 'routine', statement: '他周末喜欢骑车', evidenceIds: ['u1'] }]) })
  assert.equal(result.traits, 1)
  profile = readProfileState('audit-profile-3', store)
  assert.equal(profile.bootstrapped, true)
  assert.ok(!profile.cursor, '取满上限游标不越过未取记忆')
})

test('A3 同文进展 status 变化补节点；supersede 后事件节点保留', async () => {
  const { applyHighValueCandidates } = await import('../src/memoryFactKind.mjs')
  const { deriveEventThreads } = await import('../src/memoryEvents.mjs')
  const evidence = { sessionId: 's1', messageId: 'm1', quote: '搬家打包好了', at: '2026-12-19T10:00:00+08:00' }
  const first = applyHighValueCandidates([], [
    { id: 'c1', kind: 'fact', factKey: 'move', content: '搬家打包完成', evidence, event: { title: '搬家', status: 'open', nodeText: '打包完成' } },
  ], { person: 'yan', now: T0 })
  const second = applyHighValueCandidates(first.rows, [
    { id: 'c2', kind: 'fact', factKey: 'move', content: '搬家打包完成', evidence, event: { title: '搬家', status: 'done', nodeText: '打包完成' } },
  ], { person: 'yan', now: T0 + 1000 })
  assert.equal(second.created.length, 0, '同文不新建事实')
  assert.equal(second.superseded.length, 1, '补节点记录经落盘通道返回')
  const thread = deriveEventThreads(second.rows, { person: 'yan' })[0]
  assert.equal(thread.status, 'done')
  assert.equal(thread.nodes.length, 2, 'open+done 两节点都在时间线')
  // supersede 后旧记录的节点仍在
  const rows = [
    { id: 'old', person: 'yan', title: '旧', content: 'x', factState: 'superseded', supersededBy: 'new',
      event: { id: 'move', title: '搬家', status: 'open', node: { at: '2026-12-10T10:00:00+08:00', text: '开始找房', kind: 'start' } } },
    { id: 'new', person: 'yan', title: '新', content: 'y',
      event: { id: 'move', title: '搬家', status: 'done', node: { at: '2026-12-19T10:00:00+08:00', text: '搬完了', kind: 'done' } } },
  ]
  const merged = deriveEventThreads(rows, { person: 'yan' })[0]
  assert.deepEqual(merged.nodes.map(n => n.text), ['开始找房', '搬完了'])
  assert.equal(merged.status, 'done')
})

test('A5 账本/mediaUsage 损坏保留原文禁止写回', async () => {
  const { loadTokenLedger, saveTokenLedger, recordTokenLedgerUsage, foldTokenLedgerStock, TOKEN_LEDGER_KEY } = await import('../src/tokenLedger.mjs')
  const { readMediaUsageState, recordMediaUsage, mediaUsageKey } = await import('../src/usageLedger.mjs')
  const store = fakeStorage()
  store.setItem(TOKEN_LEDGER_KEY, '{损坏的账本')
  const ledger = loadTokenLedger(store)
  assert.equal(ledger.corrupt, true)
  assert.equal(store.getItem(TOKEN_LEDGER_KEY + '.corrupt-backup'), '{损坏的账本')
  assert.throws(() => saveTokenLedger(store, ledger), /损坏/)
  assert.throws(() => saveTokenLedger(store, { version: 1, migratedAt: '', rows: {}, seen: [] }), /损坏/)
  assert.equal(store.getItem(TOKEN_LEDGER_KEY), '{损坏的账本', '原文未被覆盖')
  assert.equal(recordTokenLedgerUsage(store, 'yan', { model: 'm', promptTokens: 10, completionTokens: 5 }), 0)
  assert.equal(foldTokenLedgerStock(store, {}).corrupt, true)
  assert.equal(store.getItem(TOKEN_LEDGER_KEY), '{损坏的账本')

  const store2 = fakeStorage()
  store2.setItem(mediaUsageKey('yan'), '不是JSON')
  assert.equal(readMediaUsageState(store2, 'yan').corrupt, true)
  assert.equal(store2.getItem(mediaUsageKey('yan') + '.corrupt-backup'), '不是JSON')
  recordMediaUsage(store2, 'yan', { model: 'm', promptTokens: 3, completionTokens: 2 })
  assert.equal(store2.getItem(mediaUsageKey('yan')), '不是JSON', 'mediaUsage 原文未被空表覆盖')
})

test('A6 订阅额度 used>100 clamp 剩余0；已知渠道0窗口不报成功', async () => {
  const { subscriptionOperations } = await import('../src/subscriptionOperations.mjs')
  const quota = subscriptionOperations.get('/api/subscription/quota')
  const fetchUsed = used => async () => ({ ok: true, status: 200,
    json: async () => ({ rate_limit: { primary_window: { used_percent: used, reset_at: 1893456000, limit_window_seconds: 18000 } } }) })
  let result = await quota({ channelId: 'gpt', token: 't' }, fetchUsed(137))
  assert.equal(result.status, 200)
  assert.equal(result.data.windows[0].remaining, 0)
  result = await quota({ channelId: 'gpt', token: 't' }, async () => ({ ok: true, status: 200, json: async () => ({}) }))
  assert.equal(result.status, 502, '0 窗口不报成功')
  assert.match(result.data.error, /没有返回/)
})

test('A7 小手机损坏区分无数据/读坏；widget config 损坏走 broken', async () => {
  const { normalizeMiniPhone, applyMiniPhoneOperation } = await import('../src/miniPhone.mjs')
  assert.ok(!normalizeMiniPhone(null, []).broken, '无数据不是损坏')
  assert.ok(!normalizeMiniPhone('', []).broken)
  assert.ok(!normalizeMiniPhone('{}', []).broken, '空对象是无数据')
  const broken = normalizeMiniPhone('{坏了', [{ id: 'a' }])
  assert.equal(broken.broken, true)
  assert.equal(broken.brokenRaw, '{坏了')
  assert.throws(() => applyMiniPhoneOperation(broken, 'a', { operation: 'view' }), /损坏/)
  const { normalizeSandboxConfig } = await import('../src/sandboxWidget.mjs')
  assert.throws(() => normalizeSandboxConfig(null), /损坏/)
  assert.throws(() => normalizeSandboxConfig('便利贴'), /损坏/)
  const { widgetRenderKind } = await import('../src/phoneWidgets/gomoku.mjs')
  assert.equal(widgetRenderKind({ title: '小账本', config: null }), 'broken')
  assert.equal(widgetRenderKind({ title: '小账本', broken: true, config: '坏' }), 'broken')
  assert.equal(widgetRenderKind({ title: '小账本', config: { html: '<table><tr><td>1</td></tr></table>' } }), 'custom')
})

test('A9 备份计划 state 损坏 fail-closed 不擅自启用', async () => {
  const { readBackupPlanState, writeBackupPlanState, BACKUP_PLAN_STATE_KEY, dueBackupMode } = await import('../src/backupPlan.mjs')
  const store = fakeStorage()
  store.setItem(BACKUP_PLAN_STATE_KEY, '{坏')
  const state = readBackupPlanState(store)
  assert.equal(state.enabled, false)
  assert.equal(state.corrupt, true)
  assert.match(state.lastError.message, /损坏/)
  assert.equal(dueBackupMode(state, T0, []), '')
  assert.equal(store.getItem(BACKUP_PLAN_STATE_KEY + '.corrupt-backup'), '{坏')
  // 用户重新开关 = 恢复路径，原文备份仍在
  writeBackupPlanState(store, { ...state, enabled: true })
  assert.equal(readBackupPlanState(store).enabled, true)
  assert.equal(store.getItem(BACKUP_PLAN_STATE_KEY + '.corrupt-backup'), '{坏')
  // 无数据仍按旧默认（新装默认开）
  assert.equal(readBackupPlanState(fakeStorage()).enabled, true)
})

test('B10 空白 summary 按失败不删一次性；B11 追问判断退避；B13 查岗跨天', async () => {
  const life = await import('../src/autonomyLife.mjs')
  const store = fakeStorage()
  const w = life.createLifeWorkflow('a', { name: '一次性', nextWakeInMinutes: 5, deleteAfterRun: true }, T0, store)
  life.claimLifeWorkflow('a', w.id, T0 + 6 * 60000, store)
  const fin = life.finishLifeWorkflow('a', w.id, { summary: '   ' }, T0 + 7 * 60000, store)
  assert.ok(fin && !fin.deleted, '空白产出不删一次性')
  assert.ok(fin.nextWakeAt > T0 + 7 * 60000, '退避重试')
  assert.equal(life.listLifeWorkflows('a', store).length, 1)

  // 追问：declined/failed 都退避且不消费次数
  const messages = [
    { id: 'u1', role: 'user', at: new Date(T0 - 5 * 3600000).toISOString(), content: '在吗' },
    { id: 'q1', role: 'assistant', at: new Date(T0 - 4 * 3600000).toISOString(), content: '你今天去骑车了吗？' },
  ]
  let candidate = life.followupCandidate('b', messages, T0, store)
  assert.equal(candidate.due, true)
  life.recordFollowupDecision('b', 'q1', 'declined', T0, store)
  candidate = life.followupCandidate('b', messages, T0 + 60000, store)
  assert.equal(candidate.due, false, 'follow:false 后退避')
  assert.equal(candidate.count, 0, '不消费追问次数')
  life.recordFollowupDecision('b', 'q1', 'failed', T0, store)
  candidate = life.followupCandidate('b', messages, T0 + 60000, store)
  assert.equal(candidate.due, false, '解析/HTTP 失败也退避')

  // 查岗：当晚别查，回前台 new-day 不清；跨天才清；sleeping 不被 new-day 翻掉
  life.sentinelEvent('c', { type: 'stop' }, T0, store)
  life.sentinelEvent('c', { type: 'new-day' }, T0 + 3600000, store)
  assert.equal(life.readLife('c', store).sentinel.stoppedByUser, true, '同日回前台不清别查')
  life.sentinelEvent('c', { type: 'new-day' }, T0 + 24 * 3600000, store)
  assert.equal(life.readLife('c', store).sentinel.stoppedByUser, false, '真实跨天才清')
  life.sentinelEvent('d', { type: 'goodnight' }, T0, store)
  life.sentinelEvent('d', { type: 'screen-off-no-use' }, T0 + 3600000, store)
  assert.equal(life.readLife('d', store).sentinel.state, 'sleeping')
  life.sentinelEvent('d', { type: 'new-day' }, T0 + 12 * 3600000, store)
  assert.equal(life.readLife('d', store).sentinel.state, 'sleeping', 'new-day 不抢 morning')
  assert.equal(life.sentinelEvent('d', { type: 'morning' }, T0 + 12 * 3600000, store).action, 'morning')
})

test('B12 checkpoint 产出分类；B14 dailyMessageCap=0 不被 ||30', async () => {
  const { classifyPulseDecision, configurePulse, readPulse, createPulseRuntime } = await import('../src/autonomyPulse.mjs')
  assert.equal(classifyPulseDecision('{"actions":[]}').kind, 'silent')
  assert.equal(classifyPulseDecision('不是JSON').kind, 'invalid')
  assert.equal(classifyPulseDecision('').kind, 'invalid')
  assert.equal(classifyPulseDecision('{"actions":[{"type":"message","text":"  "}]}').kind, 'invalid', '动作全无效=坏产出')
  assert.equal(classifyPulseDecision('{"actions":[{"type":"message","text":"在吗"}]}').kind, 'actions')
  const store = fakeStorage()
  configurePulse('cap0', { enabled: true, allowMessages: true, dailyMessageCap: 0 }, store)
  assert.equal(readPulse('cap0', store).dailyMessageCap, 0)
  let eligibleSeen = null
  const runtime = createPulseRuntime({ storage: store, now: () => T0, random: () => 0.5,
    decide: async input => { eligibleSeen = input.eligible; return { actions: [] } },
    apply: async () => true })
  // 排程到点：先 relieve 排近，再 tick
  const { relievePulse } = await import('../src/autonomyPulse.mjs')
  relievePulse('cap0', { id: 'x', now: T0 - 10 * 3600000, random: () => 0 }, store)
  await runtime.tick('cap0', { timeZone: TZ, lastInteractionAt: T0 - 10 * 3600000 })
  if (eligibleSeen) assert.ok(!eligibleSeen.includes('message'), '上限0不发主动消息')
  runtime.stop()
})

test('B15 contextBudget 超预算跳过单条不截断后续；B16 emoji 不覆盖文本情绪', async () => {
  const { takeWithinBudget } = await import('../src/contextBudget.mjs')
  const out = takeWithinBudget(['x'.repeat(90), '短条目', 'y'.repeat(90)], 100, 200)
  assert.deepEqual(out, ['x'.repeat(90), '短条目'])
  const { classifyLocalTurnEmotion } = await import('../src/emotionState.mjs')
  const hit = classifyLocalTurnEmotion('我有点委屈了。😁')
  assert.equal(hit.primaryEmotion, '委屈', 'emoji 不覆盖文本主情绪')
  assert.equal(hit.secondaryEmotion, '雀跃', 'emoji 作次情绪')
  const quoted = classifyLocalTurnEmotion('他发了个“😁”给我。')
  assert.ok(!quoted || quoted.primaryEmotion !== '雀跃', '引号里 emoji 剥掉')
  const onlyEmoji = classifyLocalTurnEmotion('😘')
  assert.equal(onlyEmoji.primaryEmotion, '偏爱', '无文本 cue 时 emoji 可作主情绪')
})

test('B16 readLatestEmotion 统一衰减', async () => {
  const { saveTurnEmotion, readLatestEmotion } = await import('../src/emotionStore.mjs')
  const state = { primaryEmotion: '思念', emotionIntensity: 4, innerPhrase: '想你了' }
  await saveTurnEmotion({ assistantId: 'audit-emotion', sessionId: 's', assistantMessageId: 'm1', turnOrder: T0, state })
  assert.equal((await readLatestEmotion('audit-emotion', undefined, undefined, T0 + 60000)).primaryEmotion, '思念')
  assert.equal((await readLatestEmotion('audit-emotion', undefined, undefined, T0 + 5 * 3600000)).primaryEmotion, '平淡', '超4小时衰减')
})

test('源码守卫：MCP/世界书/账本页/App 关键修复在位', async () => {
  const app = await readFile(new URL('../src/App.tsx', import.meta.url), 'utf8')
  assert.match(app, /读取 MCP 助手绑定失败，已中止保存/)
  assert.ok(!app.includes("mcpOwnerOf(service.id)==='none'||mcpOwnerOf(service.id)==='multi'?'all'"), 'none/multi 不静默改 all')
  assert.match(app, /await writeHeavyLocal\('ai-home\.worldEntries'/)
  assert.match(app, /世界书落盘失败，未持久化/)
  assert.match(app, /recordFollowupDecision\(target,candidate\.messageId,'failed'\)/)
  assert.match(app, /classifyPulseDecision\(output,eligible,\{finishReason:output\.finishReason\}\)/)
  assert.match(app, /today!==lastForegroundDay/)
  const ledgerPage = await readFile(new URL('../src/TokenLedger.tsx', import.meta.url), 'utf8')
  assert.match(ledgerPage, /totals\.prompt \? \(totals\.cached \/ totals\.prompt/, 'cached=0 显示 0.0%')
  assert.match(ledgerPage, /if \(!result\.corrupt\) lastStockFoldAt = Date\.now\(\)/, '折算成功后才盖时间')
  assert.match(ledgerPage, /账本数据损坏/)
  const subs = await readFile(new URL('../src/SubscriptionAccounts.tsx', import.meta.url), 'utf8')
  assert.match(subs, /上次查询/)
  const stickers = await readFile(new URL('../src/imageStickers.ts', import.meta.url), 'utf8')
  assert.match(stickers, /表情包数据损坏，原文已保留/)
})
