// 存储类 P0/P1 回归（2026-12-23）：
// P0 大聊天预热失败禁写空覆盖；P1 恢复 journal 防拼代、快照损坏
// 不空上传、损坏当空首写回、素材读失败、备份收集原子、云端损坏、
// 恢复校验核心键、冷启动 GET 未回先写。
import test from 'node:test'
import assert from 'node:assert/strict'
import 'fake-indexeddb/auto'
import {
  CHAT_STORE_MARKER, currentLargeChats, saveLargeChats, warmupLargeChats, __resetLargeChatForTests,
} from '../src/largeChatStore.mjs'
import {
  STATE_KEY, idbSet, readHeavyLocal, readLocalState, warmupIdbState,
  writeHeavyLocal, writeLocalState, __resetIdbStateForTests,
} from '../src/idbStateStore.mjs'
import { decideCloudLoadAction } from '../src/cloudRecovery.mjs'
import { localKeysForRestore, makeBackupEnvelope, validateRestoreCoreKeys } from '../src/backups.mjs'
import { executeBackupRestore } from '../src/backupRestore.mjs'
import { buildBackupPayload } from '../src/backupService.mjs'
import {
  loadCustomAssets, readStoredCustomAssets, saveCustomAssets,
  writeStoredCustomAssets, __resetAssetStoreForTests,
} from '../src/assetStore.mjs'
import { RESTORE_JOURNAL_KEY, clearRestoreCommittedForTests } from '../src/restoreWriteGate.mjs'
import { warmupLocalMemory } from '../src/memoryDatabase.mjs'
import { restoreDreamData } from '../src/dreamStore.mjs'
import { emotionTurnId, restoreTurnEmotions } from '../src/emotionStore.mjs'
import { digestAlbum, restoreAlbumSnapshot } from '../src/albumStore.mjs'

const realIdb = globalThis.indexedDB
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
function resetAll(storage) {
  __resetLargeChatForTests()
  __resetIdbStateForTests()
  __resetAssetStoreForTests()
  clearRestoreCommittedForTests()
  globalThis.indexedDB = realIdb
  globalThis.localStorage = storage
  return storage
}
const chat = (id, content) => ({ id, title: id, messages: [{ id: 'm-' + id, role: 'user', content }], updatedAt: '2026-12-23T00:00:00Z' })

test('P0 大聊天预热失败：空保存拒绝落盘，真历史原样保留', async () => {
  const storage = resetAll(memStorage())
  await saveLargeChats({ a: [chat('c1', '真历史')] }, { a: 'c1' })
  assert.equal(storage.getItem(CHAT_STORE_MARKER), 'indexed')
  // 模拟重启 + IDB 打不开：预热失败后空读派生的保存绝不空覆盖。
  __resetLargeChatForTests()
  globalThis.indexedDB = { open() { throw new Error('idb broken') } }
  try {
    await assert.rejects(warmupLargeChats(), /idb broken|聊天数据库/)
    await assert.rejects(saveLargeChats({ a: [] }, {}), /idb broken|聊天数据库/)
    assert.equal(currentLargeChats(), undefined)
  } finally { globalThis.indexedDB = realIdb }
  __resetLargeChatForTests()
  await warmupLargeChats()
  assert.equal(currentLargeChats().conversations.a[0].messages[0].content, '真历史')
})

test('P0 大聊天未预热先保存：与真历史合并，空读不整包覆盖', async () => {
  const storage = resetAll(memStorage())
  await saveLargeChats({ a: [chat('c1', '真历史')] }, { a: 'c1' })
  __resetLargeChatForTests() // 重启未预热，冷窗口保存只带新会话
  const saved = await saveLargeChats({ a: [chat('c2', '冷窗口新消息')] }, { a: 'c2' })
  const ids = saved.conversations.a.map(c => c.id)
  assert.ok(ids.includes('c1') && ids.includes('c2'), '旧历史与新消息都在：' + ids)
  void storage
})

test('P1 快照损坏不空上传：预热明示、保存拒绝、原文保留、备份拒绝', async () => {
  const storage = resetAll(memStorage({ [STATE_KEY]: '{损坏的快照原文' }))
  const status = await warmupIdbState(storage)
  assert.equal(status.ok, false)
  assert.equal(status.backupSafe, false)
  assert.equal(storage.getItem(STATE_KEY + '.corrupt-backup'), '{损坏的快照原文')
  const { state, error } = await readLocalState(storage)
  assert.match(error, /快照损坏/)
  assert.equal(state, null)
  await assert.rejects(writeLocalState({ version: 2, themePrefs: { theme: 'paper' } }, storage), /快照损坏/)
  assert.equal(storage.getItem(STATE_KEY), '{损坏的快照原文', '损坏原文未被空保存抹掉')
  await assert.rejects(buildBackupPayload('full', ['a'], {
    storage, localMode: true,
    collectMemorySnapshot: async () => ({ memories: [], emotions: [] }),
    collectIndexed: async () => ({}),
  }), /预热失败|拒绝/)
})

test('P1 云端损坏：非对象/核心字段坏形状不 apply 不空上传', () => {
  assert.equal(decideCloudLoadAction({ cloudState: null }), 'upload-local')
  assert.equal(decideCloudLoadAction({ cloudState: { themePrefs: { theme: 'night' } } }), 'apply-cloud')
  for (const bad of ['损坏字符串', 42, true, [], { conversations: '坏' },
    { conversations: { a: '不是数组' } }, { assistants: {} }, { memoryEntries: { a: {} } }])
    assert.equal(decideCloudLoadAction({ cloudState: bad }), 'offline-keep-local', JSON.stringify(bad))
})

test('P1 损坏当空首写回：镜像损坏原文保留，空写回拒绝，真内容可写', async () => {
  const storage = resetAll(memStorage({ 'ai-home.worldbook': '{损坏的世界书' }))
  await warmupIdbState(storage)
  await readLocalState(storage)
  await assert.rejects(writeHeavyLocal('ai-home.worldbook', '{}', storage), /损坏/)
  assert.equal(storage.getItem('ai-home.worldbook'), '{损坏的世界书')
  assert.equal(storage.getItem('ai-home.worldbook.corrupt-backup'), '{损坏的世界书')
  await writeHeavyLocal('ai-home.worldbook', JSON.stringify({ a: '新世界书' }), storage)
  assert.equal(readHeavyLocal('ai-home.worldbook', storage), JSON.stringify({ a: '新世界书' }))
  assert.equal(storage.getItem('ai-home.worldbook.corrupt-backup'), '{损坏的世界书', '损坏原文仍保留')
})

test('P1 素材读失败/未读完：空保存不覆盖已存素材，读过后清空照常', async () => {
  resetAll(memStorage())
  await writeStoredCustomAssets({ bg1: 'data:image/png;base64,AAAA', fontName: 'keep.ttf' })
  __resetAssetStoreForTests() // 模拟重启：界面初始空值保存先于读取完成
  const skipped = await saveCustomAssets({ bg1: '', bg2: '', bubble: '', fontName: '', fontData: '' })
  assert.equal(skipped, 'skipped-unloaded')
  assert.equal((await readStoredCustomAssets()).fontName, 'keep.ttf')
  // 部分保存不抹掉已存字段。
  await saveCustomAssets({ bg1: 'data:image/png;base64,BBBB', fontName: '' })
  const merged = await readStoredCustomAssets()
  assert.equal(merged.bg1, 'data:image/png;base64,BBBB')
  assert.equal(merged.fontName, 'keep.ttf')
  // 成功读过之后用户真清空照常生效。
  __resetAssetStoreForTests()
  const loaded = await loadCustomAssets({ bg1: '', fontName: '' })
  assert.equal(loaded.fontName, 'keep.ttf')
  await saveCustomAssets({ bg1: '', fontName: '' })
  assert.equal((await readStoredCustomAssets()).fontName, '')
  // 读取失败时保存明示抛错，不覆盖未知状态。
  await writeStoredCustomAssets({ fontName: 'again.ttf' })
  __resetAssetStoreForTests()
  globalThis.indexedDB = { open() { throw new Error('idb broken') } }
  try { await assert.rejects(saveCustomAssets({ fontName: '' }), /idb broken/) }
  finally { globalThis.indexedDB = realIdb }
  assert.equal((await readStoredCustomAssets()).fontName, 'again.ttf')
})

test('P1 恢复校验核心键：坏核心键拒绝且不改本机，replace 空壳拒绝', async () => {
  assert.throws(() => validateRestoreCoreKeys({ 'ai-home.conversations': '{坏' }), /核心数据损坏/)
  assert.throws(() => validateRestoreCoreKeys({ 'ai-home.local.state': '[]' }), /核心数据损坏/)
  assert.throws(() => validateRestoreCoreKeys({ 'ai-home.messages': '{"a":{}}' }), /核心数据损坏/)
  assert.throws(() => validateRestoreCoreKeys({}, { replace: true }), /核心快照/)
  assert.throws(() => validateRestoreCoreKeys({ 'ai-home.local.state': '{}' }, { replace: true }), /核心快照/)
  assert.equal(validateRestoreCoreKeys({ 'ai-home.local.state': '{"version":2}' }, { replace: true }), true)
  const payload = makeBackupEnvelope('chat', { 'ai-home.conversations': '{截断' })
  assert.throws(() => localKeysForRestore(payload, 'chat'), /核心数据损坏/)
  const storage = resetAll(memStorage({ 'ai-home.conversations': '{"a":[]}' }))
  await assert.rejects(executeBackupRestore({
    storage, local: { 'ai-home.conversations': '{坏掉的恢复' },
    applyIndexed: async () => async () => {}, syncServer: async () => {},
  }), /核心数据损坏/)
  assert.equal(storage.getItem('ai-home.conversations'), '{"a":[]}', '本机数据未动')
  assert.equal(storage.getItem(RESTORE_JOURNAL_KEY), null, '校验失败不留 journal')
})

test('P1 恢复 journal：成功/回滚清 journal，残留 journal 禁写禁备份、恢复可修复', async () => {
  const storage = resetAll(memStorage({ 'ai-home.messages': '{"a":[]}' }))
  await executeBackupRestore({
    storage, local: { 'ai-home.messages': '{"a":[{"id":"m1","role":"user","content":"test"}]}' },
    applyIndexed: async () => async () => {}, syncServer: async () => {},
  })
  assert.equal(storage.getItem(RESTORE_JOURNAL_KEY), null)
  clearRestoreCommittedForTests()
  // 模拟恢复中途被杀：journal 残留。
  storage.setItem(RESTORE_JOURNAL_KEY, JSON.stringify({ id: 'leftover-1', at: Date.now(), mode: 'merge' }))
  __resetIdbStateForTests()
  const status = await warmupIdbState(storage)
  assert.equal(status.backupSafe, false)
  assert.match(status.error, /恢复未完成/)
  await assert.rejects(writeLocalState({ version: 2 }, storage), /恢复未完成/)
  await assert.rejects(writeHeavyLocal('ai-home.worldbook', '{"a":"x"}', storage), /恢复未完成/)
  await assert.rejects(buildBackupPayload('full', ['a'], {
    storage, localMode: true,
    collectMemorySnapshot: async () => ({ memories: [], emotions: [] }),
    collectIndexed: async () => ({}),
  }), /恢复未完成/)
  // 重新完成一次完整恢复是修复手段：显式 full scope 成功后
  // journal 清除、写入恢复（未声明 scope 默认 partial 不洗白）。
  await executeBackupRestore({
    storage, local: { 'ai-home.messages': '{"a":[{"id":"m2","role":"user","content":"test"}]}' }, restoreScope: 'full',
    applyIndexed: async () => async () => {}, syncServer: async () => {},
  })
  assert.equal(storage.getItem(RESTORE_JOURNAL_KEY), null)
  clearRestoreCommittedForTests()
  await writeLocalState({ version: 2, themePrefs: { theme: 'paper' } }, storage)
})

test('P1 固定目录退役：梦记/情绪/相册恢复照常落盘且不再写 outbox', async () => {
  const storage = resetAll(memStorage())
  storage.setItem('ai-home.fixedMemoryDirectory', JSON.stringify({ binding: 'test', epoch: crypto.randomUUID() }))
  const db = await warmupLocalMemory()
  const scope = { workspaceId: 'local', userId: 'local', assistantId: 'assistant-journal', personaVersion: '1' }
  await restoreDreamData({ dreamJobs: [{ ...scope, id: 'job-journal-1', status: 'queued' }] }, db)
  const emotionId = emotionTurnId('session-journal', 'msg-journal')
  await restoreTurnEmotions([{
    ...scope, id: emotionId, sessionId: 'session-journal', assistantMessageId: 'msg-journal',
    turnOrder: 1, state: { primaryEmotion: '偏爱', emotionIntensity: 2, innerPhrase: '记住啦' },
  }], db)
  const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3])
  const row = {
    ...scope, id: crypto.randomUUID(), mime: 'image/png', bytes: png.length,
    digest: await digestAlbum(png), note: '恢复的照片', date: '2026-12-23',
    pinned: false, updatedAt: 1, activityAt: 1, deletedAt: null,
  }
  await restoreAlbumSnapshot({
    rows: [row],
    assets: [{ ...scope, id: row.id, data: Buffer.from(png).toString('base64') }],
  }, {}, db)
  const events = await new Promise((resolve, reject) => {
    const tx = db.transaction('memoryOutbox', 'readonly')
    const req = tx.objectStore('memoryOutbox').getAll()
    tx.oncomplete = () => resolve(req.result || [])
    tx.onabort = () => reject(tx.error)
  })
  assert.ok(!events.some(event => event.value?.id === 'job-journal-1'), '退役后恢复不写 outbox')
  storage.removeItem('ai-home.fixedMemoryDirectory')
})

test('P1 备份收集原子：收集期间变化重收集，持续变化拒绝出包', async () => {
  const storage = resetAll(memStorage({ 'ai-home.conversations': 'paper' }))
  let calls = 0
  const payload = await buildBackupPayload('full', ['a'], {
    storage, localMode: true,
    collectMemorySnapshot: async () => {
      calls++
      if (calls === 1) storage.setItem('ai-home.conversations', 'night') // 收集期间并发写
      return { memories: [], emotions: [] }
    },
    collectIndexed: async () => ({}), collectAlbum: async () => ({rows:[],assets:[]}),
  })
  assert.equal(calls, 2, '变化后整份重收集一次')
  assert.equal(payload.data.local['ai-home.conversations'], 'night', '备份是同一代数据')
  let n = 0
  await assert.rejects(buildBackupPayload('full', ['a'], {
    storage, localMode: true,
    collectMemorySnapshot: async () => { storage.setItem('ai-home.conversations', 't' + (++n)); return { memories: [], emotions: [] } },
    collectIndexed: async () => ({}), collectAlbum: async () => ({rows:[],assets:[]}),
  }), /持续变化|拼代/)
})

test('P1 冷启动 GET 未回先写：镜像与快照轻字段空读不盖真值，GET 后权威', async () => {
  const storage = resetAll(memStorage({
    [STATE_KEY]: JSON.stringify({
      version: 2, themePrefs: { theme: 'night' },
      assistants: [{ id: 'a', name: '真名字' }], modelConfig: { a: { model: '真模型' } },
    }),
    'ai-home.worldbook': JSON.stringify({ a: '真世界书' }),
  }))
  // 界面冷启动在预热完成前同步读镜像（读到空/旧值派生状态）。
  readHeavyLocal('ai-home.worldbook', storage)
  await warmupIdbState(storage)
  // GET 未交付：冷读派生的镜像空写回与真值合并，不整包覆盖。
  await writeHeavyLocal('ai-home.worldbook', '{}', storage)
  assert.deepEqual(JSON.parse(readHeavyLocal('ai-home.worldbook', storage)), { a: '真世界书' })
  // 未预热冷保存：快照空壳轻字段不盖真值（重启模拟）。
  __resetIdbStateForTests()
  globalThis.localStorage = storage
  await writeLocalState({
    version: 2, themePrefs: { theme: 'night' }, assistants: [], modelConfig: {},
  }, storage)
  const light = JSON.parse(storage.getItem(STATE_KEY))
  assert.equal(light.assistants[0].name, '真名字')
  assert.equal(light.modelConfig.a.model, '真模型')
  // GET 交付后删除/清空照常权威生效。
  await readLocalState(storage)
  await writeHeavyLocal('ai-home.worldbook', '{}', storage)
  assert.equal(readHeavyLocal('ai-home.worldbook', storage), '{}')
  void idbSet
})
