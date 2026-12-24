import { afterEach as afterTestPage } from 'node:test'
import { clearRestoreCommittedForTests as simulatePageReload } from '../src/restoreWriteGate.mjs'
afterTestPage(simulatePageReload)
// rescan 9c0d 残留 P1 A/B/C 故障注入行为测：
// A safeLocalSet 字符串空写绕守卫；B journal 禁写数据类旁路；
// C journal 出口与 scope 洗白。全部真实行为断言（注入损坏原文、
// 配额满、残留 journal），不做源码字符串断言。
import test from 'node:test'
import assert from 'node:assert/strict'
import 'fake-indexeddb/auto'
import { emptyishValue, guardCorruptOverwrite } from '../src/corruptBackup.mjs'
import { RESTORE_JOURNAL_KEY, abandonRestoreJournal, leftoverRestoreJournal, restoreJournalStatus } from '../src/restoreWriteGate.mjs'
import { executeBackupRestore } from '../src/backupRestore.mjs'
import { writeChatNote, removeChatNote, toggleChatNotePin, CHAT_NOTEBOOK_KEY } from '../src/chatNotebook.mjs'
import { saveSugarCard, removeSugarCard } from '../src/sugarJar.mjs'
import { setPhoneFilesEnabled, readPhoneFilesEnabled, runPhoneFileTool } from '../src/phoneFiles.mjs'
import { recordMediaUsage, readMediaUsage, mediaUsageKey } from '../src/usageLedger.mjs'
import { writeRelayLedger, readRelayLedger, RELAY_LEDGER_KEY } from '../src/relayLedger.mjs'
import { saveTokenLedger, loadTokenLedger, recordTokenLedgerUsage, flushTokenLedger, emptyTokenLedger, TOKEN_LEDGER_KEY } from '../src/tokenLedger.mjs'
import { writeMidTermState, readMidTermState } from '../src/midTermMemory.mjs'
import { writeProfileState, readProfileState } from '../src/profileTraits.mjs'
import { rememberMemoryHandoff } from '../src/memoryContinuity.mjs'
import { writeLockPlay, readLockPlay, claimCrossUnlockGroupLine, stashUnlockEvent, YANWEIXI, YANSHUO } from '../src/appLockPlay.mjs'
import { rememberDestroyedIntercept, readDestroyedIntercept } from '../src/destroyPropagation.mjs'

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
const journalEntry = JSON.stringify({ id: 'leftover-abc', at: 1700000000000, mode: 'merge', scope: 'full' })
const withJournal = (entries = {}) => memStorage({ [RESTORE_JOURNAL_KEY]: journalEntry, ...entries })

// ── A：字符串空写绕守卫 ────────────────────────────────────────
test('A 配额满+vendors 形状损坏：JSON 字符串空写全被拒，唯一原文保住', () => {
  const key = 'ai-home.vendors'
  for (const incoming of ['[]', '{}', 'null', '""', '[ ]', '{ }', '{"a":[]}', '  []  ']) {
    const s = memStorage({ [key]: '{"not":"array"}' }, { failKeys: new Set([key + '.corrupt-backup']) })
    const guard = guardCorruptOverwrite(s, key, incoming, Array.isArray)
    assert.equal(guard.blocked, true, 'incoming=' + JSON.stringify(incoming))
    assert.equal(s.getItem(key), '{"not":"array"}')
  }
})

test('A 字符串真内容不锁死：放行且 unpreservedOverwrite 明示', () => {
  const key = 'ai-home.vendors'
  const s = memStorage({ [key]: '{broken' }, { failKeys: new Set([key + '.corrupt-backup']) })
  const guard = guardCorruptOverwrite(s, key, '[{"id":"v1"}]', Array.isArray)
  assert.equal(guard.blocked, false)
  assert.equal(guard.unpreservedOverwrite, true)
  assert.match(guard.diagnostic, /原文无法保留/)
  // 普通文本/数字串是真实内容，不误判为空
  assert.equal(emptyishValue('https://example.com'), false)
  assert.equal(emptyishValue('0'), false)
  assert.equal(emptyishValue('"sk-real"'), false)
  assert.equal(emptyishValue('[]'), true)
  assert.equal(emptyishValue({ a: '[]' }), true)
})

test('A 原文保留成功时字符串空写照常落盘不锁死', () => {
  const key = 'ai-home.subscriptions'
  const s = memStorage({ [key]: '{broken' })
  const guard = guardCorruptOverwrite(s, key, '[]', Array.isArray)
  assert.equal(guard.blocked, false)
  assert.equal(guard.preserved, true)
  assert.equal(s.getItem(key + '.corrupt-backup'), '{broken')
})

// ── B：journal 禁写旁路 ────────────────────────────────────────
test('B 残留 journal：记事本写/删/置顶全拒，原文不动', () => {
  const s = withJournal({ [CHAT_NOTEBOOK_KEY]: JSON.stringify([{ id: 'n1', text: '旧便签' }]) })
  assert.throws(() => writeChatNote(s, { text: '新便签' }), /恢复未完成/)
  assert.throws(() => removeChatNote(s, 'n1'), /恢复未完成/)
  assert.throws(() => toggleChatNotePin(s, 'n1'), /恢复未完成/)
  assert.deepEqual(JSON.parse(s.getItem(CHAT_NOTEBOOK_KEY)), [{ id: 'n1', text: '旧便签' }])
})

test('B 残留 journal：糖罐存/删全拒', () => {
  const s = withJournal()
  assert.throws(() => saveSugarCard(s, 'yan', { kind: 'code', source: 'x=1' }), /恢复未完成/)
  assert.throws(() => removeSugarCard(s, 'yan', 'any'), /恢复未完成/)
  assert.equal(s.map.size, 1) // 只有 journal 本身
})

test('B 残留 journal：手机文件开关不落盘、新建/修改拒绝且不弹确认，列出照常', async () => {
  const s = withJournal()
  globalThis.localStorage = s
  assert.equal(setPhoneFilesEnabled(true, s), false)
  assert.equal(readPhoneFilesEnabled(s), false)
  let confirmed = false
  await assert.rejects(runPhoneFileTool('phone_file_create', 'yan', { name: 'a.md', content: 'hi' }, {
    confirm: async () => { confirmed = true; return true },
    available: () => true, enabled: () => true, run: async () => ({ ok: true }),
  }), /恢复未完成/)
  assert.equal(confirmed, false)
  const listed = await runPhoneFileTool('phone_files_list', 'yan', {}, {
    confirm: async () => true, available: () => true, enabled: () => true,
    run: async input => ({ ok: true, op: input.operation }),
  })
  assert.equal(listed.op, 'list')
})

test('B 残留 journal：用量表/中转账本/Token 账本不落盘', () => {
  const s = withJournal()
  recordMediaUsage(s, 'yan', { promptTokens: 10, completionTokens: 5, model: 'm', at: new Date().toISOString() })
  assert.equal(s.getItem(mediaUsageKey('yan')), null)
  assert.deepEqual(readMediaUsage(s, 'yan'), [])
  assert.equal(writeRelayLedger(s, { version: 1, sites: { a: {} } }), false)
  assert.equal(writeRelayLedger(s, { version: 1, sites: { a: {} } }, { force: true }), false)
  assert.equal(s.getItem(RELAY_LEDGER_KEY), null)
  assert.throws(() => saveTokenLedger(s, emptyTokenLedger()), /恢复未完成/)
  assert.equal(s.getItem(TOKEN_LEDGER_KEY), null)
})

test('B Token 账本 journal 期间入账只进内存，journal 清除后 flush 一并落盘不丢数', () => {
  const s = withJournal()
  const usage = { promptTokens: 100, completionTokens: 50, model: 'm', vendor: 'v', at: new Date().toISOString() }
  recordTokenLedgerUsage(s, 'yan', usage, 'u:test-abc-1')
  assert.equal(flushTokenLedger(s), false)
  assert.equal(s.getItem(TOKEN_LEDGER_KEY), null)
  abandonRestoreJournal(s, { acknowledged: true })
  assert.equal(flushTokenLedger(s), true)
  const ledger = loadTokenLedger(s)
  const rows = Object.values(ledger.rows)
  assert.equal(rows.length, 1)
  assert.equal(rows[0].promptTokens, 100)
})

test('B 残留 journal：中期记忆抛错、画像游标/接力标记跳过不落盘', () => {
  const s = withJournal()
  assert.throws(() => writeMidTermState('yan', { days: {} }, s), /恢复未完成/)
  writeProfileState('yan', { bootstrapped: true, cursor: 9 }, s)
  assert.equal(readProfileState('yan', s), null)
  rememberMemoryHandoff(s, 'yan', 'sess1', { id: 'm1', role: 'user', at: new Date().toISOString() })
  assert.equal([...s.map.keys()].filter(k => k.includes('memoryHandoff')).length, 0)
  assert.equal(readMidTermState('yan', s).corrupt, undefined)
})

test('B 残留 journal：锁玩法设置/认领/解锁事件不落盘', () => {
  const s = withJournal()
  assert.equal(writeLockPlay({ enabled: true }, s).enabled, false)
  assert.equal(readLockPlay(s).enabled, false)
  assert.equal(claimCrossUnlockGroupLine(
    { locker: YANWEIXI, unlocker: YANSHUO, playEnabled: true, episode: 'pkg|1' }, s, () => 0), null)
  assert.equal(stashUnlockEvent({ assistantId: YANSHUO, message: '已解锁' }, s), null)
  assert.equal(s.map.size, 1)
})

test('B 残留 journal：销毁指纹明示拒绝，不假装清完', () => {
  const s = withJournal()
  assert.throws(() => rememberDestroyedIntercept('yan',
    { title: '秘密事实', content: '这是一条要销毁的事实内容' }, s), /恢复未完成/)
  assert.equal(readDestroyedIntercept('yan', s).size, 0)
})

test('B journal 清除后各写路径恢复正常', () => {
  const s = withJournal()
  abandonRestoreJournal(s, { acknowledged: true })
  const notes = writeChatNote(s, { text: '恢复后的便签' })
  assert.equal(notes[0].text, '恢复后的便签')
  assert.equal(writeRelayLedger(s, { version: 1, sites: {} }), true)
  assert.equal(readRelayLedger(s).corrupt, false)
  assert.equal(writeLockPlay({ enabled: true }, s).enabled, true)
})

// ── C：journal 出口与 scope 洗白 ───────────────────────────────
test('C 未声明 scope 的恢复默认 partial：增量束形态不清残留 journal', async () => {
  const s = withJournal({ 'ai-home.x': '"old"' })
  globalThis.localStorage = s
  // 每日增量束形态：kind=full、无 category、无 snapshotMerge——
  // 调用方没显式声明 full 就绝不洗白。
  await executeBackupRestore({
    storage: s, local: { 'ai-home.x': '"new"' },
    applyIndexed: async () => async () => {}, syncServer: async () => {}, markPending: false,
  })
  assert.equal(s.getItem('ai-home.x'), '"new"')
  assert.equal(JSON.parse(s.getItem(RESTORE_JOURNAL_KEY)).id, 'leftover-abc')
  assert.ok(leftoverRestoreJournal(s))
  // 显式 full 完整成功才清
  await executeBackupRestore({
    storage: s, local: { 'ai-home.x': '"newer"' }, restoreScope: 'full',
    applyIndexed: async () => async () => {}, syncServer: async () => {}, markPending: false,
  })
  assert.equal(s.getItem(RESTORE_JOURNAL_KEY), null)
})

test('C abandon 出口：状态可见、未确认拒绝、确认后解禁', () => {
  const s = withJournal()
  const status = restoreJournalStatus(s)
  assert.equal(status.present, true)
  assert.equal(status.leftover, true)
  assert.equal(status.active, false)
  assert.equal(status.entry.id, 'leftover-abc')
  assert.throws(() => abandonRestoreJournal(s), /acknowledged/)
  assert.ok(s.getItem(RESTORE_JOURNAL_KEY))
  const cleared = abandonRestoreJournal(s, { acknowledged: true })
  assert.equal(cleared.id, 'leftover-abc')
  assert.equal(restoreJournalStatus(s).leftover, false)
  // 解禁后写入恢复
  assert.equal(writeChatNote(s, { text: '解禁后' })[0].text, '解禁后')
})

// ── 深探新增 ───────────────────────────────────────────────────
import { beginRestoreJournal, clearRestoreJournal } from '../src/restoreWriteGate.mjs'
import { buildBackupPayload, savePreRestoreBackup } from '../src/backupService.mjs'
import { saveSpeechSettings, setAssistantSpeechVoice } from '../src/speechProtocol.mjs'
import { writeAssistantVoiceId, readAssistantVoiceId } from '../src/assistantVoice.mjs'
import { recordRelayCalls, readRelayCalls } from '../src/relayMonitor.mjs'
import { publishPulseSurface, readPulseSurface } from '../src/pulseSurfaces.mjs'
import { saveDesktopPlayers, desktopPlayers } from '../src/phoneDesktopSharing.mjs'

test('深探 小恢复进行中 abandon 拒绝，不解禁并发写', () => {
  const s = withJournal()
  const attempt = beginRestoreJournal(s, { scope: 'partial', mode: 'merge' })
  assert.throws(() => abandonRestoreJournal(s, { acknowledged: true }), /正在进行/)
  assert.ok(leftoverRestoreJournal(s))
  assert.equal(clearRestoreJournal(s, attempt, { scope: 'partial', completed: false }), true)
  assert.equal(JSON.parse(s.getItem(RESTORE_JOURNAL_KEY)).id, 'leftover-abc')
  abandonRestoreJournal(s, { acknowledged: true })
  assert.equal(s.getItem(RESTORE_JOURNAL_KEY), null)
})

test('深探 残留 journal：普通备份拒绝，恢复前保险可存混合状态且文件名明示', async () => {
  const s = withJournal({ 'ai-home.vendors': '[{"id":"v1"}]' })
  globalThis.localStorage = s
  const stubs = {
    storage: s, localMode: true,
    collectMemorySnapshot: async () => ({ memories: [], emotions: [], dreams: [], tombstones: [] }),
    collectIndexed: async () => ({}),
    collectAlbum: async () => ({ rows: [] }),
  }
  await assert.rejects(buildBackupPayload('full', [], stubs), /恢复未完成/)
  const payload = await buildBackupPayload('full', [], { ...stubs, allowLeftoverJournal: true })
  assert.equal(payload.kind, 'full')
  // journal 本身不进备份
  assert.equal(payload.data.local[RESTORE_JOURNAL_KEY], undefined)

  const files = new Map()
  const name = await savePreRestoreBackup([], {
    storage: s, buildOptions: stubs,
    available: () => true,
    save: (n, content) => { files.set(n, content); return { ok: true, name: n } },
    read: n => ({ ok: true, content: files.get(n) }),
    remove: n => files.delete(n),
  })
  assert.match(name, /恢复未完成保险/)
  assert.ok(files.has(name))
})

test('深探 残留 journal：语音设置/音色/中转调用记录/生活面/桌面共享不落盘', () => {
  const s = withJournal()
  assert.throws(() => saveSpeechSettings({}, { storage: s }), /恢复未完成/)
  assert.throws(() => setAssistantSpeechVoice('yan', 'voice-1', s), /恢复未完成/)
  assert.throws(() => writeAssistantVoiceId('yan', 'voice-1', s), /恢复未完成/)
  assert.equal(readAssistantVoiceId('yan', s), '')
  assert.deepEqual(recordRelayCalls(s, [{ at: new Date().toISOString(), vendor: 'v', model: 'm', ok: true }]), [])
  assert.deepEqual(readRelayCalls(s), [])
  assert.equal(publishPulseSurface('yan', { type: 'status', label: '在', thought: '想' }, 'turn-1', Date.now(), s), false)
  assert.equal(readPulseSurface('yan', s).status, null)
  assert.throws(() => saveDesktopPlayers(s, 'yan', 'w1', ['yan', 'shuo'], true), /恢复未完成/)
  assert.deepEqual(desktopPlayers(s, 'yan', 'w1', ['yan', 'shuo']), ['yan'])
  assert.equal(s.map.size, 1)
})

test('深探 replace+partial/未声明 scope 底层拒绝，数据未动不误删', async () => {
  const s = memStorage({ 'ai-home.keep': '"keep"', 'ai-home.local.state': '{"version":2}' })
  globalThis.localStorage = s
  for (const extra of [{}, { restoreScope: 'partial' }]) {
    await assert.rejects(executeBackupRestore({
      storage: s, mode: 'replace', ...extra,
      local: { 'ai-home.local.state': '{"version":2,"themePrefs":{"theme":"old"}}' },
      applyIndexed: async () => async () => {}, syncServer: async () => {}, markPending: false,
    }), /只允许段落齐全/)
    assert.equal(s.getItem('ai-home.keep'), '"keep"')
    assert.equal(s.getItem(RESTORE_JOURNAL_KEY), null)
  }
})

test('恢复提交待刷新窗口：记事本写入被拒，刷新后恢复', async () => {
  const { markRestoreCommittedAwaitingReload, clearRestoreCommittedForTests } = await import('../src/restoreWriteGate.mjs')
  const s = memStorage()
  markRestoreCommittedAwaitingReload()
  try {
    assert.throws(() => writeChatNote(s, { text: '旧页便签' }), /恢复已完成/)
    assert.equal(s.getItem(CHAT_NOTEBOOK_KEY), null)
  } finally { clearRestoreCommittedForTests() }
  assert.equal(writeChatNote(s, { text: '新页便签' }).length, 1)
})
