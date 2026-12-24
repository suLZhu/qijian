import { afterEach as afterTestPage } from 'node:test'
import { clearRestoreCommittedForTests as simulatePageReload } from '../src/restoreWriteGate.mjs'
afterTestPage(simulatePageReload)
// rescan e652 存储组故障注入行为测：形状损坏/守卫过严/journal
// 禁写与小恢复不洗白/冷启动 GET 未交付/指纹 customAssets。
// 全部真实行为断言（注入损坏原文、配额满、残留 journal），
// 不做源码字符串断言。
import test from 'node:test'
import assert from 'node:assert/strict'
import 'fake-indexeddb/auto'
import { guardCorruptOverwrite, parseStoredJson, preserveCorruptRawDetailed } from '../src/corruptBackup.mjs'
import { loadSkills, saveSkills, SKILLS_KEY_PREFIX } from '../src/skills.mjs'
import { loadPendingSends, savePendingSends, PENDING_STORAGE_KEY } from '../src/pendingSend.mjs'
import { readMemoryModels, writeMemoryModels, MEMORY_MODELS_KEY } from '../src/memoryModels.mjs'
import { readVectorConfig, writeVectorConfig, vectorConfigKey } from '../src/vectorRecall.mjs'
import { createChatDraftStore, CHAT_DRAFTS_KEY } from '../src/chatDrafts.mjs'
import { localHandle } from '../src/localBackend.mjs'
import {
  RESTORE_JOURNAL_KEY, abandonRestoreJournal, beginRestoreJournal,
  clearRestoreJournal, leftoverRestoreJournal, orphanRestoreJournal,
} from '../src/restoreWriteGate.mjs'
import { executeBackupRestore } from '../src/backupRestore.mjs'
import { splitFullPayload, writeBundleIndex, BACKUP_PLAN_INDEX_KEY } from '../src/backupPlan.mjs'
import { customAssetsFingerprint, saveCustomAssets, CUSTOM_ASSETS_FINGERPRINT_KEY, __resetAssetStoreForTests } from '../src/assetStore.mjs'
import { removeThemePack, saveThemePacks, PACKS_KEY } from '../src/themePack.mjs'
import {
  STATE_KEY, __resetIdbStateForTests, clearColdReadMarkers, coldReadMarkerKeys,
  markStateReadDelivered, readHeavyLocal, readLocalState, readLocalStateSync, warmupIdbState,
  writeHeavyLocal, writeLocalState,
} from '../src/idbStateStore.mjs'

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
const journalEntry = JSON.stringify({ id: 'leftover-1', at: 1, mode: 'merge', scope: 'full' })

// ── P1-1 形状损坏 ──────────────────────────────────────────────
test('skills 存对象（形状损坏）：读回空但原文保留，空保存不抹、真保存落盘', () => {
  const raw = JSON.stringify({ not: 'array' })
  const s = memStorage({ [SKILLS_KEY_PREFIX + 'yan']: raw })
  assert.deepEqual(loadSkills('yan', s), [])
  assert.equal(s.getItem(SKILLS_KEY_PREFIX + 'yan.corrupt-backup'), raw)
  saveSkills('yan', [], s) // 原文已保留，空保存可落盘
  assert.equal(s.getItem(SKILLS_KEY_PREFIX + 'yan.corrupt-backup'), raw)
  const saved = saveSkills('yan', [{ id: '1', name: '技能', instructions: '步骤' }], s)
  assert.equal(saved.length, 1)
  assert.equal(loadSkills('yan', s)[0].name, '技能')
})

test('pendingSend/memoryModels/vectorRecall 存数组：形状损坏保留原文', () => {
  const s = memStorage({ [PENDING_STORAGE_KEY]: '[{"x":1}]' })
  assert.deepEqual(loadPendingSends(s), {})
  assert.equal(s.getItem(PENDING_STORAGE_KEY + '.corrupt-backup'), '[{"x":1}]')
  assert.deepEqual(savePendingSends(s, {}), {})

  const s2 = memStorage({ [MEMORY_MODELS_KEY]: '[]' })
  assert.deepEqual(readMemoryModels('', s2).organize, { vendorId: '', model: '' })
  assert.equal(s2.getItem(MEMORY_MODELS_KEY + '.corrupt-backup'), '[]')
  writeMemoryModels({ organize: { vendorId: 'v', model: 'flash' }, embed: { vendorId: '', model: '' } }, '', s2)
  assert.equal(readMemoryModels('', s2).organize.model, 'flash')

  const key = vectorConfigKey('yan')
  const s3 = memStorage({ [key]: '[]' })
  assert.equal(readVectorConfig('yan', s3).enabled, false)
  assert.equal(s3.getItem(key + '.corrupt-backup'), '[]')
  writeVectorConfig('yan', { enabled: true, apiKey: 'k' }, s3)
  assert.equal(readVectorConfig('yan', s3).enabled, true)
})

test('chatDrafts 损坏：首个击键不整包抹原文，原文进 corrupt-backup', () => {
  const s = memStorage({ [CHAT_DRAFTS_KEY]: '["not","object"]' })
  const store = createChatDraftStore(s)
  assert.equal(s.getItem(CHAT_DRAFTS_KEY + '.corrupt-backup'), '["not","object"]')
  store.set('k', '新草稿')
  assert.deepEqual(JSON.parse(s.getItem(CHAT_DRAFTS_KEY)), { k: '新草稿' })
  assert.equal(s.getItem(CHAT_DRAFTS_KEY + '.corrupt-backup'), '["not","object"]')
})

test('localBackend keys 存数组：形状损坏不被空写抹掉，真 Key 落盘', async () => {
  const s = memStorage({ 'ai-home.local.keys': '[]' })
  globalThis.localStorage = s
  const put = body => localHandle('/api/keys', { method: 'PUT', body: JSON.stringify(body) })
  let res = await put({ person: 'yan', apiKey: 'sk-real' })
  assert.equal(res.status, 200)
  assert.equal(s.getItem('ai-home.local.keys.corrupt-backup'), '[]')
  assert.deepEqual(JSON.parse(s.getItem('ai-home.local.keys')), { yan: 'sk-real' })
  res = await localHandle('/api/keys', { method: 'GET' })
  assert.deepEqual((await res.json()).keys, { yan: 'sk-real' })
})

test('parseStoredJson：null 是无数据不是损坏', () => {
  assert.equal(parseStoredJson('null', Array.isArray).status, 'empty')
  assert.equal(parseStoredJson('{}', Array.isArray).status, 'corrupt')
})

// ── P1-3 守卫过严 ──────────────────────────────────────────────
test('配额满+键损坏：空写拒绝保原文，真内容落盘且诊断明示未保留', () => {
  const key = 'ai-home.vendors'
  const s = memStorage({ [key]: '{broken' }, { failKeys: new Set([key + '.corrupt-backup']) })
  assert.equal(guardCorruptOverwrite(s, key, [], Array.isArray).blocked, true)
  const guard = guardCorruptOverwrite(s, key, [{ id: 'v1' }], Array.isArray)
  assert.equal(guard.blocked, false)
  assert.equal(guard.unpreservedOverwrite, true)
  assert.equal(guard.preserved, false)
  const log = JSON.parse(s.getItem('qijian.errorLog.v1'))
  assert.match(log[0].message, /原文无法保留/)
  assert.match(log[0].message, /已被覆盖/)
})

test('skills 配额满：真配置保存成功不锁死，空保存抛错不假成功', () => {
  const key = SKILLS_KEY_PREFIX + 'yan'
  const s = memStorage({ [key]: '{broken' }, { failKeys: new Set([key + '.corrupt-backup']) })
  assert.throws(() => saveSkills('yan', [], s), /空保存已拒绝/)
  assert.equal(s.getItem(key), '{broken') // 唯一原文还在
  const saved = saveSkills('yan', [{ id: '1', name: '技能', instructions: '步骤' }], s)
  assert.equal(saved.length, 1)
  assert.equal(loadSkills('yan', s).length, 1)
})

test('.prev 轮换失败：主槽旧原文不被覆盖，preserved 如实 false', () => {
  const key = 'k'
  const s = memStorage(
    { [key + '.corrupt-backup']: 'old-raw' },
    { failKeys: new Set([key + '.corrupt-backup.prev']) })
  const detail = preserveCorruptRawDetailed(s, key, 'new-raw')
  assert.equal(detail.preserved, false)
  assert.equal(detail.prevPreserved, false)
  assert.equal(s.getItem(key + '.corrupt-backup'), 'old-raw')
})

// ── P1-4/5 journal ─────────────────────────────────────────────
test('残留 journal：skills/草稿/主题包/备份索引写路径全禁写明示', () => {
  const s = memStorage({ [RESTORE_JOURNAL_KEY]: journalEntry })
  assert.throws(() => saveSkills('yan', [{ id: '1', name: 'a', instructions: 'b' }], s), /恢复未完成/)
  assert.throws(() => savePendingSends(s, {}), /恢复未完成/)
  assert.throws(() => writeMemoryModels({ organize: { vendorId: 'v', model: 'm' } }, '', s), /恢复未完成/)
  assert.throws(() => writeVectorConfig('yan', { enabled: true }, s), /恢复未完成/)
  assert.throws(() => saveThemePacks([], s), /恢复未完成/)
  assert.equal(writeBundleIndex(s, []), false)
  const drafts = createChatDraftStore(s)
  drafts.set('k', '打字中')
  assert.equal(drafts.get('k'), '打字中') // 内存保留
  assert.equal(s.getItem(CHAT_DRAFTS_KEY), null) // 未落盘拼代
  assert.match(drafts.persistError(), /未落盘/)
})

test('小恢复不清残留 journal，全量完整成功才清，放弃出口需确认', async () => {
  const s = memStorage({ [RESTORE_JOURNAL_KEY]: journalEntry, 'ai-home.x': '"old"' })
  globalThis.localStorage = s
  const run = scope => executeBackupRestore({
    storage: s, local: { 'ai-home.x': '"new"' }, restoreScope: scope,
    applyIndexed: async () => async () => {}, syncServer: async () => {}, markPending: false,
  })
  await run('partial')
  assert.equal(s.getItem('ai-home.x'), '"new"')
  assert.equal(JSON.parse(s.getItem(RESTORE_JOURNAL_KEY)).id, 'leftover-1') // 没洗白
  assert.ok(leftoverRestoreJournal(s))
  await run('full')
  assert.equal(s.getItem(RESTORE_JOURNAL_KEY), null)
  assert.equal(leftoverRestoreJournal(s), null)
  // 放弃出口
  s.setItem(RESTORE_JOURNAL_KEY, journalEntry)
  assert.throws(() => abandonRestoreJournal(s), /acknowledged/)
  assert.ok(s.getItem(RESTORE_JOURNAL_KEY))
  assert.equal(abandonRestoreJournal(s, { acknowledged: true }).id, 'leftover-1')
  assert.equal(s.getItem(RESTORE_JOURNAL_KEY), null)
})

test('全量恢复中途失败回滚完整：残留 journal 原文写回不丢', async () => {
  const s = memStorage({ [RESTORE_JOURNAL_KEY]: journalEntry, 'ai-home.x': '"old"' })
  globalThis.localStorage = s
  await assert.rejects(executeBackupRestore({
    storage: s, local: { 'ai-home.x': '"new"' }, restoreScope: 'full',
    applyIndexed: async () => async () => {},
    syncServer: async () => { throw new Error('sync boom') }, markPending: false,
  }), /sync boom/)
  assert.equal(s.getItem('ai-home.x'), '"old"') // 回滚
  assert.equal(s.getItem(RESTORE_JOURNAL_KEY), journalEntry) // 残留标记还在
})

test('applyIndexed 干净失败：无残留时 journal 清掉不无谓禁写', async () => {
  const s = memStorage({ 'ai-home.x': '"old"' })
  globalThis.localStorage = s
  const clean = new Error('附件格式无效'); clean.restoreCleanFailure = true
  await assert.rejects(executeBackupRestore({
    storage: s, local: { 'ai-home.x': '"new"' }, restoreScope: 'full',
    applyIndexed: async () => { throw clean },
    syncServer: async () => {}, markPending: false,
  }), /未改动/)
  assert.equal(s.getItem(RESTORE_JOURNAL_KEY), null)
  assert.equal(leftoverRestoreJournal(s), null)
})

test('journal 并发 begin 明示拒绝，不互踩', () => {
  const s = memStorage()
  const id = beginRestoreJournal(s, { scope: 'full' })
  assert.throws(() => beginRestoreJournal(s, { scope: 'full' }), /并发恢复/)
  assert.equal(clearRestoreJournal(s, id, { completed: true }), true)
  orphanRestoreJournal()
})

test('corrupt-backup 不进备份束、replace 恢复不删保留原文', async () => {
  const split = splitFullPayload({
    app: 'qijian', kind: 'full', version: 1,
    data: { local: { 'ai-home.x': '"1"', 'ai-home.x.corrupt-backup': 'raw', 'ai-home.y.corrupt-backup.prev': 'raw2' }, server: {} },
  })
  const allKeys = Object.values(split).flatMap(c => Object.keys(c.data.local))
  assert.deepEqual(allKeys, ['ai-home.x'])

  const s = memStorage({
    'ai-home.local.state': JSON.stringify({ themePrefs: {} }),
    'ai-home.vendors.corrupt-backup': 'precious-raw',
    'ai-home.old': '"gone"',
  })
  globalThis.localStorage = s
  await executeBackupRestore({
    storage: s, mode: 'replace', restoreScope: 'full',
    local: { 'ai-home.local.state': JSON.stringify({ themePrefs: { a: 1 } }) },
    applyIndexed: async () => async () => {}, syncServer: async () => {}, markPending: false,
  })
  assert.equal(s.getItem('ai-home.vendors.corrupt-backup'), 'precious-raw')
})

// ── themePack 删包腾配额 ───────────────────────────────────────
test('主题包损坏+配额满：删包腾空间不锁死，普通空保存仍拦', () => {
  const s = memStorage({ [PACKS_KEY]: '{broken' }, { failKeys: new Set([PACKS_KEY + '.corrupt-backup']) })
  assert.throws(() => saveThemePacks([], s), /拒绝覆盖/)
  assert.deepEqual(removeThemePack('whatever', s), [])
  assert.equal(s.getItem(PACKS_KEY), '[]')
})

// ── P1-6 冷启动 GET 未交付 ─────────────────────────────────────
test('预热完成但 GET 未交付：整包保存合并已存轻+重大字段不权威覆盖', async () => {
  __resetIdbStateForTests()
  const s = memStorage()
  globalThis.localStorage = s
  await writeLocalState({
    themePrefs: { mode: 'dark' }, modelConfig: { vendor: 'real' },
    conversations: { yan: [{ id: 'c1', messages: [{ id: 'm1', content: '真聊天' }] }] },
  }, s, { restoreBypass: true })
  __resetIdbStateForTests() // 冷启动：预热可完成，GET 还没交付
  globalThis.localStorage = s
  await warmupIdbState(s)
  readLocalStateSync(s) // 界面启动同步读（GET 未交付）
  // GET 未回时空读派生整包保存：轻字段空壳、大字段缺失
  await writeLocalState({ themePrefs: {}, conversations: {} }, s)
  const { state } = await readLocalState(s)
  assert.equal(state.themePrefs.mode, 'dark')
  assert.equal(state.modelConfig.vendor, 'real') // 缺失字段没被权威删
  assert.equal(state.conversations.yan[0].messages[0].content, '真聊天')
  // GET 交付后权威写恢复：删除照常生效
  await writeLocalState({ themePrefs: { mode: 'light' }, conversations: {} }, s)
  const after = await readLocalState(s)
  assert.equal(after.state.themePrefs.mode, 'light')
  assert.deepEqual(after.state.conversations, {})
})

test('冷读标记：GET 未交付读重键登记，交付后清、云模式可手动清', async () => {
  __resetIdbStateForTests()
  const s = memStorage({ 'ai-home.memory': JSON.stringify({ yan: [{ id: 'old' }] }) })
  globalThis.localStorage = s
  await warmupIdbState(s)
  readHeavyLocal('ai-home.memory', s)
  assert.ok(coldReadMarkerKeys().includes('ai-home.memory'))
  // 空读派生写回走冷合并，不抹旧记忆
  await writeHeavyLocal('ai-home.memory', JSON.stringify({ yan: [] }), s)
  assert.match(readHeavyLocal('ai-home.memory', s), /old/)
  clearColdReadMarkers() // 云模式出口
  assert.deepEqual(coldReadMarkerKeys(), [])
  markStateReadDelivered()
})

// ── P1-7 指纹 customAssets ─────────────────────────────────────
test('customAssets 指纹：只换素材指纹变，同长同样本替换也检出', () => {
  const a = { bg: 'data:image/png;base64,' + 'A'.repeat(20000) }
  const b = { bg: 'data:image/png;base64,' + 'A'.repeat(10000) + 'B' + 'A'.repeat(9999) }
  assert.notEqual(customAssetsFingerprint(a), customAssetsFingerprint(b))
  assert.equal(customAssetsFingerprint(a), customAssetsFingerprint({ ...a }))
})

test('saveCustomAssets 写指纹戳进 localStorage（备份指纹扫描可见）', async () => {
  __resetAssetStoreForTests()
  const s = memStorage()
  globalThis.localStorage = s
  await saveCustomAssets({ bg: 'data:image/png;base64,AAAA' })
  const stamp1 = s.getItem(CUSTOM_ASSETS_FINGERPRINT_KEY)
  assert.match(stamp1, /^customAssets:/)
  await saveCustomAssets({ bg: 'data:image/png;base64,BBBB' })
  assert.notEqual(s.getItem(CUSTOM_ASSETS_FINGERPRINT_KEY), stamp1)
})

test('恢复提交待刷新窗口：技能保存被拒，刷新后恢复', async () => {
  const { markRestoreCommittedAwaitingReload, clearRestoreCommittedForTests } = await import('../src/restoreWriteGate.mjs')
  const s = memStorage()
  markRestoreCommittedAwaitingReload()
  try {
    assert.throws(() => saveSkills('yan', [{ id: '1', name: '旧页技能', instructions: 'x' }], s), /恢复已完成/)
    assert.equal(s.getItem(SKILLS_KEY_PREFIX + 'yan'), null)
  } finally { clearRestoreCommittedForTests() }
  assert.equal(saveSkills('yan', [{ id: '1', name: '新页技能', instructions: 'x' }], s).length, 1)
})
