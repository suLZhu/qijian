// 记忆审计批2（相通与恢复误伤）回归：群聊 spill 镜像读、快照拆分类、
// 选助手/全部、安全模式完整点、相册进备份、预热失败拒包、指纹内容、
// 完整恢复并集/回滚、销毁传播+Latent 拦截、束索引损坏保护。
import test from 'node:test'
import assert from 'node:assert/strict'
import 'fake-indexeddb/auto'
import { readCircleConversation, circleGroupKey } from '../src/circleHistory.mjs'
import { writeHeavyLocal, warmupIdbState, overlayIdbBackupLocal, __resetIdbStateForTests } from '../src/idbStateStore.mjs'
import {
  categoryOfLocalKey, splitFullPayload, mergeCategoryPayloads, cropSnapshotToCategory,
  readBundleIndex, writeBundleIndex, BACKUP_PLAN_INDEX_KEY, isCompleteBackupName,
} from '../src/backupPlan.mjs'
import { scopeAssistantBackup } from '../src/backupAssistant.mjs'
import { executeBackupRestore, mergeSnapshotRestore } from '../src/backupRestore.mjs'
import { memoryTablesFingerprint } from '../src/backupService.mjs'
import { addAlbumPhoto, exportAlbumSnapshot, restoreAlbumSnapshot, listAlbum } from '../src/albumStore.mjs'
import { warmupLocalMemory, memoryTransaction } from '../src/memoryDatabase.mjs'
import {
  propagateDestroy, destroyedFingerprints, interceptDestroyedText, readDestroyedIntercept,
} from '../src/destroyPropagation.mjs'
import { writeMidTermState, readMidTermState } from '../src/midTermMemory.mjs'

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
globalThis.localStorage = memStorage()

test('群聊 spill 后整理/索引走镜像层读，不再静默失联', async () => {
  __resetIdbStateForTests()
  globalThis.localStorage = memStorage()
  await warmupIdbState()
  const assistants = [{ id: 'a1', name: '甲' }, { id: 'a2', name: '乙' }]
  const key = 'ai-home.companionCircle.chat.v1.' + circleGroupKey(assistants)
  const rows = [{ id: 'r1', authorId: null, authorName: '顾惟', text: '群里约定周六去看海' + '长'.repeat(300000) }]
  writeHeavyLocal(key, JSON.stringify(rows))
  assert.equal(globalThis.localStorage.getItem(key), null, 'spill 后 localStorage 副本已删')
  const circle = readCircleConversation(assistants)
  assert.ok(circle, '镜像层应读到群聊')
  assert.match(circle.messages[0].content, /群里约定周六去看海/)
})

test('快照键拆分类不串代：聊天/记忆/设置/世界书各拿字段，合并还原', () => {
  const snapshot = {
    version: 2, themePrefs: { theme: 'paper' },
    conversations: { a1: [{ id: 'c1' }] }, messages: { a1: [] },
    memory: { a1: '旧记忆文本' }, memoryEntries: { a1: [{ id: 'm1' }] },
    worldEntries: [{ id: 'w1' }], unknownField: '留设置',
  }
  const payload = { app: 'qijian', kind: 'full', data: {
    local: { 'ai-home.local.state': JSON.stringify(snapshot), 'ai-home.profileTraits.a1': '[]' },
    albums: { rows: [], assets: [] },
  } }
  const split = splitFullPayload(payload)
  const fields = id => Object.keys(JSON.parse(split[id].data.local['ai-home.local.state'] || '{}'))
  assert.deepEqual(fields('chat').sort(), ['conversations', 'messages'])
  assert.deepEqual(fields('memory').sort(), ['memory', 'memoryEntries'])
  assert.deepEqual(fields('world'), ['worldEntries'])
  assert.ok(fields('settings').includes('themePrefs') && fields('settings').includes('unknownField'))
  assert.ok(!fields('settings').includes('conversations'), '设置格不带聊天')
  assert.equal(split.memory.data.local['ai-home.profileTraits.a1'], '[]', '画像键归记忆类')
  assert.ok(split.memory.data.albums, '相册段归记忆类')
  assert.equal(categoryOfLocalKey('ai-home.profileTraits.a1'), 'memory')
  const merged = mergeCategoryPayloads(Object.values(split))
  assert.deepEqual(JSON.parse(merged.data.local['ai-home.local.state']), snapshot, '四类合并还原整快照')
  // 旧束整包快照在设置格：单类恢复按字段裁，不串代。
  const cropped = JSON.parse(cropSnapshotToCategory(JSON.stringify(snapshot), 'memory'))
  assert.deepEqual(Object.keys(cropped).sort(), ['memory', 'memoryEntries'])
})

test('束索引损坏保留原件再重建，不静默覆盖', () => {
  const storage = memStorage({ [BACKUP_PLAN_INDEX_KEY]: '{坏掉的索引' })
  assert.deepEqual(readBundleIndex(storage), [])
  assert.equal(storage.getItem(BACKUP_PLAN_INDEX_KEY + '.corrupt-backup'), '{坏掉的索引')
  writeBundleIndex(storage, [{ name: 'x.json' }])
  assert.equal(storage.getItem(BACKUP_PLAN_INDEX_KEY + '.corrupt-backup'), '{坏掉的索引', '重建不抹损坏原件')
  assert.deepEqual(readBundleIndex(storage), [{ name: 'x.json' }])
  const badShape = memStorage({ [BACKUP_PLAN_INDEX_KEY]: '{"not":"array"}' })
  assert.deepEqual(readBundleIndex(badShape), [])
  assert.equal(badShape.getItem(BACKUP_PLAN_INDEX_KEY + '.corrupt-backup'), '{"not":"array"}')
})

test('安全模式只认完整恢复点：每日增量/分项不算', () => {
  assert.equal(isCompleteBackupName('栖间-自动备份-每周-2026-12-14-030000.json'), true)
  assert.equal(isCompleteBackupName('栖间-手动备份-手动-2026-12-14-030000.json'), true)
  assert.equal(isCompleteBackupName('栖间-自动备份-每日-2026-12-14-030000.json'), false)
  assert.equal(isCompleteBackupName('栖间-自动快照-weekly-2026-12-14.json'), true)
  assert.equal(isCompleteBackupName('栖间-聊天备份-2026-12-14.json'), false)
  assert.equal(isCompleteBackupName('栖间-记忆备份-2026-12-14.json'), false)
})

test('每日指纹纳入记忆表内容：同条数改文本也变', async () => {
  const fakeDb = rows => ({
    objectStoreNames: { contains: name => name in rows },
    transaction: () => {
      const tx = { objectStore: name => ({ getAll: () => ({ result: rows[name] }) }) }
      queueMicrotask(() => tx.oncomplete && tx.oncomplete())
      return tx
    },
  })
  const base = { items: [{ id: '1', title: '旧题', content: '旧内容' }], userProfiles: [{ id: 'p', status: 'pending' }] }
  const edited = { items: [{ id: '1', title: '新题', content: '旧内容' }], userProfiles: [{ id: 'p', status: 'pending' }] }
  const confirmed = { items: base.items, userProfiles: [{ id: 'p', status: 'confirmed' }] }
  const a = await memoryTablesFingerprint(fakeDb(base))
  assert.notEqual(a, await memoryTablesFingerprint(fakeDb(edited)), '改标题指纹要变')
  assert.notEqual(a, await memoryTablesFingerprint(fakeDb(confirmed)), '画像确认指纹要变')
  assert.equal(a, await memoryTablesFingerprint(fakeDb(base)), '同内容同指纹')
})

test('相册进普通完整备份：导出/并集恢复/回滚恢复/撤销', async () => {
  const png = new Blob([new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 9, 9])], { type: 'image/png' })
  const first = await addAlbumPhoto('batch2-a', png, { note: '第一张' })
  const snapshot = await exportAlbumSnapshot()
  assert.ok(snapshot.rows.some(row => row.id === first.id && row.assistantId === 'batch2-a'))
  assert.ok(snapshot.assets.some(asset => asset.id === first.id && asset.data.length > 0))
  const second = await addAlbumPhoto('batch2-a', png, { note: '备份后新拍' })
  // 并集：备份后新拍保留。
  await restoreAlbumSnapshot(snapshot)
  assert.ok((await listAlbum('batch2-a')).some(row => row.id === second.id), '并集保留新照片')
  // 回滚：备份后新拍删掉；撤销恢复把它带回来。
  const rollback = await restoreAlbumSnapshot(snapshot, { replace: true })
  assert.ok(!(await listAlbum('batch2-a')).some(row => row.id === second.id), '回滚删掉备份后照片')
  await rollback()
  assert.ok((await listAlbum('batch2-a')).some(row => row.id === second.id), '撤销恢复带回照片')
  await assert.rejects(restoreAlbumSnapshot({ rows: [{ bad: true }], assets: [] }), /相册/)
})

test('按助手裁剪：快照分片/镜像/画像/相册只含本人', () => {
  const payload = { app: 'qijian', kind: 'full', data: {
    local: {
      'ai-home.local.state': JSON.stringify({
        conversations: { 'assistant-aaaa': [{ id: 'c1' }], 'assistant-bbbb': [{ id: 'c2' }] },
        memory: { 'assistant-aaaa': '甲记忆', 'assistant-bbbb': '乙记忆' },
        memoryEntries: { 'assistant-aaaa': [{ id: 'm1' }], 'assistant-bbbb': [{ id: 'm2' }] },
        themePrefs: { theme: 'x' },
      }),
      'ai-home.memory': JSON.stringify({ 'assistant-aaaa': '甲镜像', 'assistant-bbbb': '乙镜像' }),
      'ai-home.memoryEntries': JSON.stringify({ 'assistant-aaaa': [{ id: 'm1' }], 'assistant-bbbb': [{ id: 'm2' }] }),
      'ai-home.profileTraits.assistant-aaaa': '甲画像', 'ai-home.profileTraits.assistant-bbbb': '乙画像',
      'ai-home.conversations': JSON.stringify({ 'assistant-aaaa': [], 'assistant-bbbb': [] }),
    },
    albums: {
      rows: [
        { id: 'p1', assistantId: 'assistant-aaaa', conversationId: '', digest: 'd1' },
        { id: 'p2', assistantId: 'assistant-bbbb', conversationId: '', digest: 'd2' },
      ],
      assets: [
        { id: 'p1', assistantId: 'assistant-aaaa', conversationId: '', data: 'AA==' },
        { id: 'p2', assistantId: 'assistant-bbbb', conversationId: '', data: 'AA==' },
      ],
    },
  } }
  const scoped = scopeAssistantBackup(payload, 'memory', 'assistant-aaaa')
  const snap = JSON.parse(scoped.data.local['ai-home.local.state'])
  assert.deepEqual(Object.keys(snap.memory), ['assistant-aaaa'])
  assert.deepEqual(Object.keys(snap.memoryEntries), ['assistant-aaaa'])
  assert.ok(!('themePrefs' in snap) && !('conversations' in snap), '记忆分项不带设置/聊天字段')
  assert.deepEqual(Object.keys(JSON.parse(scoped.data.local['ai-home.memory'])), ['assistant-aaaa'])
  assert.equal(scoped.data.local['ai-home.profileTraits.assistant-aaaa'], '甲画像')
  assert.ok(!('ai-home.profileTraits.assistant-bbbb' in scoped.data.local))
  assert.deepEqual(scoped.data.albums.rows.map(row => row.id), ['p1'])
  const scopedChat = scopeAssistantBackup(payload, 'chat', 'assistant-bbbb')
  const chatSnap = JSON.parse(scopedChat.data.local['ai-home.local.state'])
  assert.deepEqual(Object.keys(chatSnap.conversations), ['assistant-bbbb'])
  assert.ok(!('memory' in chatSnap))
})

test('分类/分项恢复字段级合并快照，不覆盖其他助手与分类', () => {
  globalThis.localStorage = memStorage({
    'ai-home.local.state': JSON.stringify({
      themePrefs: { theme: 'now' },
      memory: { a1: '旧甲', a2: '乙不变' },
      conversations: { a2: [{ id: 'keep' }] },
    }),
  })
  const merged = mergeSnapshotRestore(globalThis.localStorage, {
    'ai-home.local.state': JSON.stringify({ memory: { a1: '恢复的甲' } }),
    'ai-home.memory': JSON.stringify({ a1: '恢复镜像' }),
  })
  const snap = JSON.parse(merged['ai-home.local.state'])
  assert.equal(snap.memory.a1, '恢复的甲')
  assert.equal(snap.memory.a2, '乙不变')
  assert.equal(snap.themePrefs.theme, 'now')
  assert.deepEqual(snap.conversations.a2, [{ id: 'keep' }])
})

test('完整恢复：并集保留备份后内容，回滚删掉且销毁不复活', async () => {
  const db = await warmupLocalMemory()
  const person = 'batch2-restore'
  const keepRecord = {
    person, id: '33333333-3333-4333-8333-333333333333', title: '备份里的', content: '在备份中',
    lifecycle: 'active', scope: 'private', category: '其他', keywords: '', sourceConversationId: '',
    sourceMessageIds: [], createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z',
  }
  const storage = memStorage({
    'ai-home.local.state': JSON.stringify({ version: 2 }),
    'ai-home.afterBackup': '备份后新建的键',
  })
  const run = mode => executeBackupRestore({
    storage,
    local: { 'ai-home.local.state': JSON.stringify({ version: 2, themePrefs: { theme: 'old' } }) },
    mode, restoreScope: 'full',
    memoryBackup: JSON.stringify([keepRecord]),
    applyIndexed: async () => async () => {},
    syncServer: async () => {},
  })
  await run('merge')
  assert.equal(storage.getItem('ai-home.afterBackup'), '备份后新建的键', '并集保留备份后键')
  assert.ok((await memoryTransaction(person)).some(row => row.id === keepRecord.id))
  await run('replace')
  assert.equal(storage.getItem('ai-home.afterBackup'), null, '回滚删掉备份后键')
  assert.ok((await memoryTransaction(person)).some(row => row.id === keepRecord.id), '备份里的记忆还在')
  void db
})

test('预热失败拒绝出包，不静默缺项', async () => {
  __resetIdbStateForTests()
  globalThis.localStorage = memStorage()
  const realIdb = globalThis.indexedDB
  globalThis.indexedDB = { open() { throw new Error('idb broken') } }
  try {
    await assert.rejects(overlayIdbBackupLocal({}), /拒绝生成可能缺项的备份/)
  } finally {
    globalThis.indexedDB = realIdb
    __resetIdbStateForTests()
    await warmupIdbState()
  }
})

test('销毁传播：向量/中期/画像/梦记/死状态清理，Latent 拦截登记', async () => {
  const person = 'batch2-destroy'
  const record = {
    id: '44444444-4444-4444-8444-444444444444', person,
    title: '秘密花园约定', content: '我们约定在秘密花园种一棵石榴树。另一件无关的事是去买菜。',
    sourceMessageIds: ['msg-secret-1'],
  }
  const storage = memStorage()
  globalThis.localStorage = storage
  writeMidTermState(person, { days: { '2026-12-20': {
    date: '2026-12-20',
    detail: '聊到秘密花园种一棵石榴树的事。今天还去买了菜。',
    highlights: ['秘密花园约定', '买菜'],
    events: [
      { text: '约定种石榴树', sourceRefs: [{ sessionId: 's1', messageId: 'msg-secret-1' }] },
      { text: '去买菜', sourceRefs: [{ sessionId: 's1', messageId: 'msg-other' }] },
    ],
    sourceRefs: [], manual: { detail: false, highlights: false }, updatedAt: 1,
  } } }, storage)
  storage.setItem('ai-home.memoryEntries', JSON.stringify({ [person]: [
    { id: record.id, title: record.title, content: record.content },
    { id: 'other', title: '无关条目', content: '完全无关的内容在这里' },
  ] }))
  storage.setItem('ai-home.memory', JSON.stringify({ [person]: '秘密花园种一棵石榴树。无关的日常记录保留。' }))
  const db = await warmupLocalMemory()
  const put = (store, row) => new Promise((resolve, reject) => {
    const req = db.transaction(store, 'readwrite').objectStore(store).put(row)
    req.onsuccess = () => resolve(); req.onerror = () => reject(req.error)
  })
  const scope = { workspaceId: 'local', userId: 'local', assistantId: person, personaVersion: '1' }
  await put('userProfiles', { ...scope, id: person + ':x', person, text: '喜欢秘密花园种一棵石榴树', evidenceMessageIds: [], updatedAt: 1 })
  await put('dreamNotes', { ...scope, id: 'dream-secret', person, text: '梦见秘密花园种一棵石榴树', createdAt: 1 })
  await put('dreamNotes', { ...scope, id: 'dream-keep', person, text: '梦见下雨天散步', createdAt: 1 })
  const vectorRows = new Map([
    ['v1', { key: 'v1', person, kind: 'memory', refId: record.id, snippet: record.content }],
    ['v2', { key: 'v2', person, kind: 'message', refId: 'msg-keep', snippet: '无关消息' }],
  ])
  const fakeVectorStore = {
    getAll: async () => [...vectorRows.values()],
    deleteKeys: async keys => { keys.forEach(key => vectorRows.delete(key)); return keys.length },
  }
  const result = await propagateDestroy(person, record, { storage, db, vectorStoreImpl: fakeVectorStore })
  assert.equal(result.latentLiveCopy, true)
  assert.deepEqual(result.failures, [])
  assert.ok(!vectorRows.has('v1') && vectorRows.has('v2'), '向量记忆副本删、无关保留')
  const mid = readMidTermState(person, storage)
  const day = mid.days['2026-12-20']
  assert.ok(day, '中期无关内容保留整天不删')
  assert.ok(!day.detail.includes('石榴树') && day.detail.includes('买了菜'))
  assert.deepEqual(day.highlights, ['买菜'])
  assert.deepEqual(day.events.map(event => event.text), ['去买菜'])
  const dead = JSON.parse(storage.getItem('ai-home.memoryEntries'))
  assert.deepEqual(dead[person].map(entry => entry.id), ['other'], '死状态条目删除')
  assert.ok(!JSON.parse(storage.getItem('ai-home.memory'))[person].includes('石榴树'))
  const get = (store, id) => new Promise(resolve => {
    const req = db.transaction(store).objectStore(store).get(['local', 'local', person, '1', id])
    req.onsuccess = () => resolve(req.result)
  })
  assert.ok((await get('userProfiles', person + ':x')).deletedAt > 0, '画像标记删除')
  assert.equal(await get('dreamNotes', 'dream-secret'), undefined, '梦记删除')
  assert.ok(await get('dreamNotes', 'dream-keep'), '无关梦记保留')
  // Latent 活副本本地拦截：同事实片段被拦、无关保留。
  const fingerprints = readDestroyedIntercept(person, storage)
  assert.ok(fingerprints.size > 0)
  const intercepted = interceptDestroyedText('他说我们约定在秘密花园种一棵石榴树。今天天气不错。', fingerprints)
  assert.equal(intercepted.hit, true)
  assert.ok(!intercepted.text.includes('石榴树') && intercepted.text.includes('天气不错'))
  assert.ok(destroyedFingerprints(record).length > 0)
})
