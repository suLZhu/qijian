// rescan 82c04a5 残留 P1-1/P1-2 存储路故障注入行为测：
// P1-1 默认空壳（assistants 默认两人/characters 补名空卡/themePrefs
// 默认/modelConfig 7.2）覆盖损坏原文；表外键形状推断；
// skipCorruptGuard 小写回。P1-2 journal 旁路数据/凭证类写与
// removeItem 删除路。全部真实行为断言（注入损坏原文、配额满、
// 残留 journal），组件接线处辅以源码断言（tsx 无 DOM 不可直跑）。
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import 'fake-indexeddb/auto'
import {
  defaultShellValue, emptyishValue, guardCorruptOverwrite,
  knownStoredShapeOk, storedShapeValidator,
} from '../src/corruptBackup.mjs'
import { RESTORE_JOURNAL_KEY } from '../src/restoreWriteGate.mjs'
import { readHeavyLocal, writeHeavyLocal } from '../src/idbStateStore.mjs'
import { savePhoneCall, makePhoneCall, readPhoneCallHistory, PHONE_CALL_HISTORY_PREFIX } from '../src/phoneCallHistory.mjs'
import { startGeneration, finishGeneration, ACTIVE_GENERATION_KEY } from '../src/generationRecovery.mjs'
import { disconnectDouyin, douyinLinked } from '../src/douyinMcp.mjs'
import { saveChatInjection, loadChatInjection, CHAT_INJECTION_KEY } from '../src/chatInjectionPrefs.mjs'
import { saveChatDisplay, CHAT_DISPLAY_KEY } from '../src/chatDisplayPrefs.mjs'
import { saveNotificationPrefs, readNotificationPrefs, NOTIFICATION_PREFS_KEY } from '../src/notificationPreferences.mjs'
import { writeWorldbookAiPermission, WORLDBOOK_AI_PERMISSION_KEY } from '../src/worldbookTools.mjs'
import { cacheToolPolicies, readCachedToolPolicies } from '../src/chatToolPolicy.mjs'
import { setSessionToken, clearSessionToken, getSessionToken, SESSION_TOKEN_STORAGE_KEY } from '../src/apiBase.mjs'
import { clearRecallDebug, recallDebugKey } from '../src/vectorRecall.mjs'
import { saveAssistantSpeechSettings } from '../src/speechProtocol.mjs'
import { stashUnlockEvent, takeUnlockEvent, UNLOCK_EVENT_KEY } from '../src/appLockPlay.mjs'
import { writeAutoSnapshotState, AUTO_SNAPSHOT_STATE_KEY } from '../src/autoSnapshot.mjs'
import { markDreamTraceConsumed } from '../src/nightDream.mjs'
import { registerLocalAgentExecutor, startLocalAgentRun } from '../src/localAgentRuns.mjs'

function memStorage(entries = {}, { failKeys = new Set() } = {}) {
  const m = new Map(Object.entries(entries))
  return {
    map: m,
    get length() { return m.size },
    key: i => [...m.keys()][i] ?? null,
    getItem: k => m.get(String(k)) ?? null,
    setItem: (k, v) => {
      if (failKeys.has(String(k))) throw new Error('QuotaExceededError')
      m.set(String(k), String(v))
    },
    removeItem: k => { m.delete(String(k)) },
  }
}
const journalEntry = JSON.stringify({ id: 'leftover-82c0', at: 1700000000000, mode: 'merge', scope: 'full' })
const withJournal = (entries = {}) => memStorage({ [RESTORE_JOURNAL_KEY]: journalEntry, ...entries })
// 损坏原文 + 保留失败（配额满）：守卫必须拦空壳、放真实内容。
const corruptFull = (key, raw) => memStorage({ [key]: raw }, { failKeys: new Set([key + '.corrupt-backup']) })

// ── P1-1：默认空壳判定 ──────────────────────────────────────────
test('P1-1 assistants 形状损坏+保留失败：默认两人首写被拒，唯一原文保住；改名后放行明示', () => {
  const key = 'ai-home.assistants'
  const raw = '{"assistant-yanweixi":{"name":"哥哥"}}' // 存成对象 = 形状损坏
  const defaults = [
    { id: 'assistant-yanweixi', name: '晏未晞', createdAt: '1970-01-01T00:00:00.000Z' },
    { id: 'assistant-yanshuo', name: '言朔', createdAt: '1970-01-01T00:00:00.000Z' },
  ]
  const s = corruptFull(key, raw)
  assert.equal(guardCorruptOverwrite(s, key, defaults).blocked, true)
  assert.equal(guardCorruptOverwrite(s, key, JSON.stringify(defaults)).blocked, true)
  assert.equal(s.getItem(key), raw)
  // 用户真改名 = 真实新内容，不锁死，unpreservedOverwrite 明示
  const renamed = [{ ...defaults[0], name: '哥哥' }, defaults[1]]
  const guard = guardCorruptOverwrite(s, key, renamed)
  assert.equal(guard.blocked, false)
  assert.equal(guard.unpreservedOverwrite, true)
  // 新增第三位助手同样是真实内容
  assert.equal(guardCorruptOverwrite(s, key,
    [...defaults, { id: 'assistant-new', name: '新助手', createdAt: '2026-12-23T00:00:00.000Z' }]).blocked, false)
})

test('P1-1 characters/themePrefs/modelConfig/timeZone 默认壳被拒，真改放行', () => {
  const blankCard = name => ({ name, avatar: '', description: '', definition: '', greeting: '', language: '', tags: [], notes: '', temperature: '' })
  const cases = [
    ['ai-home.characters', '[1,2]', { 'assistant-yanweixi': blankCard('晏未晞'), 'assistant-yanshuo': blankCard('言朔') },
      { 'assistant-yanweixi': { ...blankCard('晏未晞'), description: '真设定' } }],
    ['ai-home.themePrefs', '["night"]',
      { theme: 'lavender', font: 'sans', scale: 100, radius: 16, chatBackground: 'theme', chatBgOpacity: 100, bubble: 'soft' },
      { theme: 'night', font: 'sans', scale: 100, radius: 16, chatBackground: 'theme', chatBgOpacity: 100, bubble: 'soft' }],
    ['ai-home.modelConfig', '["x"]',
      { 'assistant-yanweixi': { endpoint: '', model: '', inputPrice: '', outputPrice: '', cachedInputPrice: '', usdToCny: '7.2' } },
      { 'assistant-yanweixi': { endpoint: 'https://api.example.com', model: '', usdToCny: '7.2' } }],
    ['ai-home.timeZone', '123', 'Asia/Shanghai', 'Asia/Tokyo'],
  ]
  for (const [key, raw, shell, real] of cases) {
    const s = corruptFull(key, raw)
    assert.equal(defaultShellValue(key, shell), true, key + ' 默认壳')
    assert.equal(guardCorruptOverwrite(s, key, shell).blocked, true, key + ' 空壳拒写')
    assert.equal(s.getItem(key), raw, key + ' 原文保住')
    assert.equal(guardCorruptOverwrite(s, key, real).blocked, false, key + ' 真改放行')
  }
})

test('P1-1 结构空壳 [{}]/{"a":0}/{"a":false} 被拒；原文保留成功时默认壳照常落盘', () => {
  const key = 'ai-home.vendors'
  for (const incoming of [[{}], [{ a: 0 }], { a: false }, { a: { b: '' } }, '[{}]', '{"a":0}']) {
    const s = corruptFull(key, '{"not":"array"}')
    assert.equal(emptyishValue(incoming), true, JSON.stringify(incoming))
    assert.equal(guardCorruptOverwrite(s, key, incoming).blocked, true, JSON.stringify(incoming))
    assert.equal(s.getItem(key), '{"not":"array"}')
  }
  // 顶层普通文本/数字串仍是真实内容，不误判
  assert.equal(emptyishValue('0'), false)
  assert.equal(emptyishValue('https://example.com'), false)
  // 原文保留成功：默认壳写回不锁死（原文在 .corrupt-backup 可找回）
  const ok = memStorage({ 'ai-home.assistants': '{"broken":true}' })
  const guard = guardCorruptOverwrite(ok, 'ai-home.assistants',
    [{ id: 'assistant-yanweixi', name: '晏未晞', createdAt: '1970-01-01T00:00:00.000Z' }])
  assert.equal(guard.blocked, false)
  assert.equal(guard.preserved, true)
  assert.equal(ok.getItem('ai-home.assistants.corrupt-backup'), '{"broken":true}')
})

test('P1-1 表外键形状推断 + 已知键细形状：异类容器算损坏保留', () => {
  // 表外键：incoming 数组、旧值对象 = 形状损坏，空写被拒
  const s = corruptFull('ai-home.someFutureList', '{"a":1}')
  assert.equal(guardCorruptOverwrite(s, 'ai-home.someFutureList', []).blocked, true)
  assert.equal(s.getItem('ai-home.someFutureList'), '{"a":1}')
  // 表外键旧值形状对（数组）不误判损坏
  const ok = memStorage({ 'ai-home.someFutureList': '[{"id":1}]' })
  assert.equal(guardCorruptOverwrite(ok, 'ai-home.someFutureList', []).corrupt, false)
  // 已知键细形状：conversations 值不是数组、memoryEntries 值不是数组
  assert.equal(knownStoredShapeOk('ai-home.conversations', { a: [] }), true)
  assert.equal(knownStoredShapeOk('ai-home.conversations', { a: 'x' }), false)
  assert.equal(knownStoredShapeOk('ai-home.memoryEntries', { a: {} }), false)
  assert.equal(knownStoredShapeOk('ai-home.activeConversationIds', { a: 'c1' }), true)
  assert.equal(knownStoredShapeOk('ai-home.activeConversationIds', { a: 1 }), false)
  assert.equal(knownStoredShapeOk('ai-home.worldEntries', [{ id: 'w' }]), true)
  assert.equal(knownStoredShapeOk('ai-home.worldEntries', { a: [] }), true)
  assert.equal(knownStoredShapeOk('ai-home.unknownKey', { a: 1 }), undefined)
  assert.equal(typeof storedShapeValidator('ai-home.unknownKey', []), 'function')
  // conversations 形状损坏 + 空壳小写回（skipCorruptGuard 路的守卫本体）
  const chat = corruptFull('ai-home.conversations', '{"a":"not-array"}')
  assert.equal(guardCorruptOverwrite(chat, 'ai-home.conversations',
    { 'assistant-yanweixi': [], 'assistant-yanshuo': [] }).blocked, true)
  assert.equal(chat.getItem('ai-home.conversations'), '{"a":"not-array"}')
})

test('P1-1 重键镜像：characters 补名空卡/memory 空串写回损坏原文被拒，真内容落盘', async () => {
  const blankCard = name => ({ name, avatar: '', description: '', definition: '', greeting: '', language: '', tags: [], notes: '', temperature: '' })
  const s = memStorage({ 'ai-home.characters': '["shape-broken"]' })
  await assert.rejects(
    writeHeavyLocal('ai-home.characters', JSON.stringify({ 'assistant-yanweixi': blankCard('晏未晞') }), s),
    /空写回已拒绝/)
  assert.equal(s.getItem('ai-home.characters'), '["shape-broken"]')
  assert.equal(s.getItem('ai-home.characters.corrupt-backup'), '["shape-broken"]')
  // 真填了设定：保留原文后照常落盘
  const real = { 'assistant-yanweixi': { ...blankCard('晏未晞'), definition: '真设定' } }
  await writeHeavyLocal('ai-home.characters', JSON.stringify(real), s)
  assert.deepEqual(JSON.parse(readHeavyLocal('ai-home.characters')), real)

  const m = memStorage({ 'ai-home.memory': '42' })
  await assert.rejects(
    writeHeavyLocal('ai-home.memory', JSON.stringify({ 'assistant-yanweixi': '' }), m),
    /空写回已拒绝/)
  assert.equal(m.getItem('ai-home.memory'), '42')
})

// ── P1-2：journal 旁路写/删 ─────────────────────────────────────
test('P1-2 journal：通话记录/生成标记不落盘，原文不动；无 journal 照常', () => {
  const call = makePhoneCall({ assistantId: 'yan', direction: 'outgoing', id: 'c1' }, 1000)
  const key = PHONE_CALL_HISTORY_PREFIX + 'yan'
  const old = JSON.stringify([{ ...call, id: 'old', state: 'completed' }])
  const s = withJournal({ [key]: old, [ACTIVE_GENERATION_KEY]: JSON.stringify([{ messageId: 'm0' }]) })
  assert.equal(savePhoneCall(call, s), false)
  assert.equal(s.getItem(key), old)
  assert.equal(startGeneration(s, { person: 'yan', conversationId: 'c', messageId: 'm1' }), false)
  assert.equal(finishGeneration(s, 'm0'), false) // removeItem 路同样守
  assert.deepEqual(JSON.parse(s.getItem(ACTIVE_GENERATION_KEY)), [{ messageId: 'm0' }])

  const ok = memStorage()
  assert.equal(savePhoneCall(call, ok), true)
  assert.equal(readPhoneCallHistory('yan', { storage: ok, activeId: 'c1' }).length, 1)
  assert.equal(startGeneration(ok, { person: 'yan', conversationId: 'c', messageId: 'm1' }), true)
  assert.equal(finishGeneration(ok, 'm1'), true)
  assert.equal(ok.getItem(ACTIVE_GENERATION_KEY), null)
})

test('P1-2 journal：通话记录形状损坏保留原文，空写不抹', () => {
  const key = PHONE_CALL_HISTORY_PREFIX + 'yan'
  const s = memStorage({ [key]: '{"not":"array"}' }, { failKeys: new Set([key + '.corrupt-backup']) })
  const call = makePhoneCall({ assistantId: 'yan', direction: 'outgoing', id: 'c1' }, 1000)
  // incoming 带真实通话记录：保留失败也放行但诊断明示（guard 口径），
  // 读侧先把原文尝试保留；这里断言读不崩、写结果如实。
  assert.deepEqual(readPhoneCallHistory('yan', { storage: s }), [])
  assert.equal(savePhoneCall(call, s), true)
  assert.equal(JSON.parse(s.getItem(key))[0].id, 'c1')
})

test('P1-2 journal：抖音授权删/会话 token 写删/语音密钥全拒，凭证原文不动', () => {
  const auth = JSON.stringify({ accessToken: 'tok', openId: 'oid', clientKey: 'ck' })
  const s = withJournal({ 'ai-home.douyin.auth': auth })
  assert.throws(() => disconnectDouyin(s), /恢复未完成/)
  assert.equal(s.getItem('ai-home.douyin.auth'), auth)
  assert.equal(douyinLinked(s), true)

  const prevLocal = globalThis.localStorage
  try {
    globalThis.localStorage = withJournal({ [SESSION_TOKEN_STORAGE_KEY]: 'old-token' })
    assert.equal(setSessionToken('new-token'), false)
    assert.equal(getSessionToken(), 'old-token')
    assert.equal(clearSessionToken(), false) // removeItem 路
    assert.equal(getSessionToken(), 'old-token')
    globalThis.localStorage = memStorage()
    assert.equal(setSessionToken('tok2'), true)
    assert.equal(getSessionToken(), 'tok2')
    assert.equal(clearSessionToken(), true)
    assert.equal(getSessionToken(), '')
  } finally { globalThis.localStorage = prevLocal }

  const speech = withJournal({
    'ai-home.speech.assistant-yanweixi': '{"provider":"vendor"}',
  })
  assert.throws(() => saveAssistantSpeechSettings('assistant-yanweixi',
    { provider: 'elevenlabs', endpoint: 'https://api.elevenlabs.io' },
    { apiKey: 'sk-secret', storage: speech }), /恢复未完成/)
  assert.equal(speech.getItem('ai-home.speech.assistant-yanweixi'), '{"provider":"vendor"}')
  assert.equal([...speech.map.keys()].filter(k => k.includes('secret') || k.includes('key')).length, 0)
})

test('P1-2 journal：注入/展示/通知/世界书权限/工具策略缓存不落盘', () => {
  const s = withJournal({ [CHAT_INJECTION_KEY]: JSON.stringify({ yan: { weatherCity: '上海' } }) })
  assert.throws(() => saveChatInjection('yan', { weatherCity: '北京' }, s), /恢复未完成/)
  assert.equal(loadChatInjection('yan', 'Asia/Shanghai', s).weatherCity, '上海')

  const prevLocal = globalThis.localStorage
  try {
    globalThis.localStorage = withJournal({ [CHAT_DISPLAY_KEY]: JSON.stringify({ fontSize: 16 }) })
    const value = saveChatDisplay({ fontSize: 12 })
    assert.equal(value.fontSize, 12) // 会话内生效
    assert.equal(JSON.parse(globalThis.localStorage.getItem(CHAT_DISPLAY_KEY)).fontSize, 16) // 不落盘
  } finally { globalThis.localStorage = prevLocal }

  const n = withJournal({ [NOTIFICATION_PREFS_KEY]: JSON.stringify({ enabled: false }) })
  const prefs = saveNotificationPrefs({ enabled: true }, n)
  assert.equal(prefs.enabled, true)
  assert.equal(readNotificationPrefs(n).enabled, false)

  const w = withJournal()
  assert.throws(() => writeWorldbookAiPermission(w, 'yan', { mode: 'off' }), /恢复未完成/)
  assert.equal(w.getItem(WORLDBOOK_AI_PERMISSION_KEY), null)

  const t = withJournal()
  assert.equal(cacheToolPolicies(t, 'yan', [{ tool: 'x', mode: 'deny' }]), false)
  assert.equal(readCachedToolPolicies(t, 'yan'), null)
  const ok = memStorage()
  assert.equal(cacheToolPolicies(ok, 'yan', [{ tool: 'x', mode: 'deny' }]), true)
  assert.equal(readCachedToolPolicies(ok, 'yan')[0].mode, 'deny')
})

test('P1-2 journal removeItem 路：调试清除/解锁事件取走/快照状态/梦痕标记全守', () => {
  const debugKey = recallDebugKey('yan')
  const s = withJournal({ [debugKey]: '[{"at":1}]' })
  assert.equal(clearRecallDebug(s, 'yan'), false)
  assert.equal(s.getItem(debugKey), '[{"at":1}]')
  const ok = memStorage({ [debugKey]: '[{"at":1}]' })
  assert.equal(clearRecallDebug(ok, 'yan'), true)
  assert.equal(ok.getItem(debugKey), null)

  const u = withJournal()
  const card = { assistantId: 'assistant-yanshuo', app: '抖音', message: '已解锁' }
  // journal 期间 stash 本就不落盘；手工塞入待注入事件验 take 不删
  u.setItem(UNLOCK_EVENT_KEY + '.assistant-yanshuo', JSON.stringify(card))
  assert.equal(takeUnlockEvent('assistant-yanshuo', u), null)
  assert.ok(u.getItem(UNLOCK_EVENT_KEY + '.assistant-yanshuo'))
  const u2 = memStorage()
  assert.ok(stashUnlockEvent(card, u2))
  assert.equal(takeUnlockEvent('assistant-yanshuo', u2).message, '已解锁')
  assert.equal(u2.getItem(UNLOCK_EVENT_KEY + '.assistant-yanshuo'), null)

  const a = withJournal()
  assert.equal(writeAutoSnapshotState(a, { enabled: false, last: {} }), false)
  assert.equal(a.getItem(AUTO_SNAPSHOT_STATE_KEY), null)

  const d = withJournal()
  assert.equal(markDreamTraceConsumed(d, 'yan', 'note1'), false)
  assert.equal(d.map.size, 1) // 只有 journal 本身
})

test('P1-2 journal：localAgentRuns 不新建运行记录拼代', () => {
  const prevLocal = globalThis.localStorage
  const unregister = registerLocalAgentExecutor(async () => ({ answer: '好' }))
  try {
    globalThis.localStorage = withJournal()
    assert.throws(() => startLocalAgentRun({ person: 'yan', prompt: '做事' }), /恢复未完成/)
    assert.equal(globalThis.localStorage.getItem('ai-home.local.agentRuns'), null)
  } finally {
    unregister()
    globalThis.localStorage = prevLocal
  }
})

test('P1-2 组件接线：技能工作台/表情包/AppLayout/Token 定价/Hearing/Character 走守卫', () => {
  const read = path => readFileSync(new URL('../src/' + path, import.meta.url), 'utf8')
  const workbench = read('SkillWorkbench.tsx')
  assert.match(workbench, /loadSkills\(person\)/)
  assert.match(workbench, /saveSkills\(person,apply\(current\.current\)\)/)
  assert.doesNotMatch(workbench, /localStorage\.setItem\(storageKey/)
  assert.match(read('imageStickers.ts'), /centralSet\(localStorage,IMAGE_STICKERS_KEY/)
  const layout = read('AppLayout.tsx')
  assert.match(layout, /persistLayoutPref\(CONVERSATION_PINS_KEY,updated\)/)
  assert.match(layout, /persistLayoutPref\(READ_LETTERS_KEY,next\)/)
  assert.doesNotMatch(layout, /localStorage\.setItem\(CONVERSATION_PINS_KEY/)
  // 地基阶段1：组件不再手动接三窗口，写一律走中央闸
  for (const f of ['TokenLedger.tsx','TokenUsageHistory.tsx','HearingSettings.tsx','CharacterSettings.tsx','SubscriptionAccounts.tsx']) {
    assert.match(read(f), /central(Set|Remove)\(localStorage,/, f + ' 走中央闸')
    assert.doesNotMatch(read(f), /ordinaryRestoreWriteError|assertNoLeftoverRestoreJournal/, f + ' 无手动接线残留')
  }
  // App safeLocalSet：skipCorruptGuard 小写回仍过守卫、表外推断
  const app = read('App.tsx')
  const central = read('centralWriteGate.mjs')
  assert.match(central, /skipCorruptGuard && value\.length > 8192/)
  assert.match(central, /storedShapeValidator\(key, incoming\)/)
  assert.doesNotMatch(app, /guardCorruptOverwrite|ordinaryRestoreWriteError|assertNoLeftoverRestoreJournal/)
})
