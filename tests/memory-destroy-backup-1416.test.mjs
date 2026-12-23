// 记忆再扫 P1-14..16 回归：销毁跨助手传播+短事实+向量 snippet+
// Latent 拦截明示、恢复不删销毁指纹、世界书分项备份裁剪。
import test from 'node:test'
import assert from 'node:assert/strict'
import 'fake-indexeddb/auto'
import {
  propagateDestroy, destroyedPhrases, destroyedFingerprints, interceptDestroyedText,
  readDestroyedIntercept, DESTROYED_INTERCEPT_KEY, DESTROYED_INTERCEPT_NOTICE,
} from '../src/destroyPropagation.mjs'
import { writeMidTermState, readMidTermState } from '../src/midTermMemory.mjs'
import { warmupLocalMemory, memoryTransaction } from '../src/memoryDatabase.mjs'
import { executeBackupRestore, mergeDestroyedInterceptRestore } from '../src/backupRestore.mjs'
import { categoryOfLocalKey, splitFullPayload } from '../src/backupPlan.mjs'
import { cropBackupLocalToKind, localKeysForRestore, makeBackupEnvelope } from '../src/backups.mjs'
import { buildBackupPayload } from '../src/backupService.mjs'
import { writeHeavyLocal, warmupIdbState, __resetIdbStateForTests } from '../src/idbStateStore.mjs'

function memStorage(entries = {}) {
  const m = new Map(Object.entries(entries))
  return {
    get length() { return m.size },
    key: i => [...m.keys()][i] ?? null,
    getItem: k => m.get(String(k)) ?? null,
    setItem: (k, v) => { m.set(String(k), String(v)) },
    removeItem: k => { m.delete(String(k)) },
  }
}
const scope = person => ({ workspaceId: 'local', userId: 'local', assistantId: person, personaVersion: '1' })
const putRow = (db, store, row) => new Promise((resolve, reject) => {
  const req = db.transaction(store, 'readwrite').objectStore(store).put(row)
  req.onsuccess = () => resolve(); req.onerror = () => reject(req.error)
})
const getRow = (db, store, person, id) => new Promise(resolve => {
  const req = db.transaction(store).objectStore(store).get(['local', 'local', person, '1', id])
  req.onsuccess = () => resolve(req.result)
})

test('P1-14 销毁跨助手传播：另一位那份记忆/中期/画像/梦记/向量/死状态/Latent 拦截一并清', async () => {
  const A = 'd1416-a', B = 'd1416-b'
  const storage = memStorage({ 'ai-home.assistants': JSON.stringify([{ id: A }, { id: B }]) })
  globalThis.localStorage = storage
  const record = {
    id: 'd1416-rec', person: A, title: '秘密花园约定',
    content: '我们约定在秘密花园种一棵石榴树。', keywords: '石榴树约定',
    sourceMessageIds: ['d1416-msg-1'],
  }
  for (const person of [A, B]) writeMidTermState(person, { days: { '2026-12-20': {
    date: '2026-12-20', detail: '聊到秘密花园种一棵石榴树的事。今天还去买了菜。',
    highlights: ['秘密花园约定', '买菜'], events: [], sourceRefs: [], updatedAt: 1,
  } } }, storage)
  storage.setItem('ai-home.memoryEntries', JSON.stringify({
    [A]: [{ id: record.id, title: record.title, content: record.content }],
    [B]: [{ id: 'd1416-copy', title: record.title, content: record.content },
      { id: 'd1416-keep', title: '无关条目', content: '完全无关的内容在这里' }],
  }))
  storage.setItem('ai-home.memory', JSON.stringify({ [B]: '秘密花园种一棵石榴树。无关的日常记录保留。' }))
  const db = await warmupLocalMemory()
  await putRow(db, 'items', { ...scope(B), id: 'd1416-copy', person: B, title: record.title, content: record.content, lifecycle: 'active', sourceMessageIds: ['d1416-msg-1'] })
  await putRow(db, 'items', { ...scope(B), id: 'd1416-keep', person: B, title: '无关', content: '完全无关的内容在这里哦', lifecycle: 'active' })
  await putRow(db, 'userProfiles', { ...scope(B), id: 'd1416-prof', person: B, text: '喜欢秘密花园种一棵石榴树', evidenceMessageIds: [], updatedAt: 1 })
  await putRow(db, 'dreamNotes', { ...scope(B), id: 'd1416-dream', person: B, text: '梦见秘密花园种一棵石榴树', createdAt: 1 })
  const vectorRows = new Map([
    ['v-msg', { key: 'v-msg', person: A, kind: 'message', refId: 'd1416-msg-1', snippet: '我们约定在秘密花园种一棵石榴树', title: '群聊' }],
    ['v-src', { key: 'v-src', person: B, kind: 'message', refId: 'd1416-msg-1', snippet: '截断后看不到正文', title: '群聊' }],
    ['v-copy', { key: 'v-copy', person: B, kind: 'memory', refId: 'd1416-copy', snippet: record.content, title: record.title }],
    ['v-keep', { key: 'v-keep', person: B, kind: 'message', refId: 'msg-keep', snippet: '无关消息内容', title: '日常' }],
  ])
  const fakeVectorStore = {
    getAll: async person => [...vectorRows.values()].filter(row => row.person === person),
    deleteKeys: async keys => { keys.forEach(key => vectorRows.delete(key)); return keys.length },
  }
  const result = await propagateDestroy(A, record, { storage, db, vectorStoreImpl: fakeVectorStore })
  assert.deepEqual(result.failures, [])
  assert.deepEqual(result.persons, [A, B])
  assert.equal(result.memoryCopies, 1, '另一位 items 副本删除')
  const bItems = await memoryTransaction(B)
  assert.ok(!bItems.some(row => row.id === 'd1416-copy') && bItems.some(row => row.id === 'd1416-keep'))
  const control = await getRow(db, 'memoryControls', B, 'destroyed:d1416-copy')
  assert.ok(control?.destroyedAt, '副本作用域写销毁标记，旧备份不复活')
  for (const person of [A, B]) {
    const day = readMidTermState(person, storage).days['2026-12-20']
    assert.ok(day && !day.detail.includes('石榴树') && day.detail.includes('买了菜'), person + ' 中期清理且无关保留')
    assert.ok(readDestroyedIntercept(person, storage).size > 0, person + ' Latent 拦截登记')
  }
  assert.ok((await getRow(db, 'userProfiles', B, 'd1416-prof')).deletedAt > 0, '另一位画像标记删除')
  assert.equal(await getRow(db, 'dreamNotes', B, 'd1416-dream'), undefined, '另一位梦记删除')
  assert.deepEqual([...vectorRows.keys()], ['v-keep'], '消息 snippet/来源消息/副本向量全删，无关保留')
  const dead = JSON.parse(storage.getItem('ai-home.memoryEntries'))
  assert.deepEqual(dead[B].map(entry => entry.id), ['d1416-keep'], '另一位死状态清理')
  assert.ok(!JSON.parse(storage.getItem('ai-home.memory'))[B].includes('石榴树'))
})

test('P1-14 短事实：标题正文全 <6 字也有短语/指纹/清理，长事实短标题不扩大误伤', async () => {
  const short = { id: 'd1416-short', title: '猫毛过敏', content: '他怕猫', keywords: '怕猫' }
  assert.ok(destroyedPhrases(short).includes('猫毛过敏'))
  assert.ok(destroyedPhrases(short).includes('他怕猫'))
  const fingerprints = new Set(destroyedFingerprints(short))
  assert.ok(fingerprints.size > 0)
  const hit = interceptDestroyedText('记录里写他怕猫，平时注意。今天天气不错。', fingerprints)
  assert.equal(hit.hit, true)
  assert.ok(!hit.text.includes('怕猫') && hit.text.includes('天气不错'))
  const person = 'd1416-short-person'
  const storage = memStorage()
  globalThis.localStorage = storage
  writeMidTermState(person, { days: { '2026-12-20': {
    date: '2026-12-20', detail: '他怕猫，所以没去朋友家。今天买了菜。',
    highlights: ['猫毛过敏', '买菜'], events: [], sourceRefs: [], updatedAt: 1,
  } } }, storage)
  const result = await propagateDestroy(person, short, {
    storage, vectorStoreImpl: { getAll: async () => [], deleteKeys: async () => 0 },
  })
  assert.deepEqual(result.failures, [])
  const day = readMidTermState(person, storage).days['2026-12-20']
  assert.ok(!day.detail.includes('怕猫') && day.detail.includes('买了菜'), '短事实中期清理')
  assert.deepEqual(day.highlights, ['买菜'])
  // 长事实的泛短标题不进短语：销毁它不能顺手删所有含「日常」的句子。
  const long = { id: 'x', title: '日常', content: '我们约定在秘密花园种一棵石榴树', keywords: '' }
  assert.ok(!destroyedPhrases(long).includes('日常'))
})

test('P1-14 Latent 拦截明示：占位写清活副本，关键词/改述/旧指纹都拦得住', () => {
  assert.match(DESTROYED_INTERCEPT_NOTICE, /Latent 服务器上仍有活副本/)
  assert.match(DESTROYED_INTERCEPT_NOTICE, /没有删除工具/)
  // 7 字关键词出现在长句里（旧实现整段哈希对不上 10 字滑窗）。
  const keywordPrints = new Set(destroyedFingerprints(
    { id: 'k', title: '约定', content: '短', keywords: '石榴树约定地点' }))
  const byKeyword = interceptDestroyedText('他昨天提到了石榴树约定地点这件事，还聊了别的。', keywordPrints)
  assert.equal(byKeyword.hit, true)
  assert.ok(byKeyword.text.includes(DESTROYED_INTERCEPT_NOTICE), '拦截明示不静默')
  // 改述副本只共享 8 字连续片段。
  const paraPrints = new Set(destroyedFingerprints(
    { id: 'p', title: '花园约定事项', content: '我们约定在秘密花园种一棵石榴树', keywords: '' }))
  assert.equal(interceptDestroyedText('改述：秘密花园种一棵石榴，后来没再提。', paraPrints).hit, true)
  assert.equal(interceptDestroyedText('今天去菜市场买了青菜和豆腐。', paraPrints).hit, false, '无关不误拦')
  // 旧存量无标记指纹（6–9 字整段哈希）升级后仍认。
  const hashWindow = text => {
    let a = 2166136261, b = 2166136261
    for (let i = 0; i < text.length; i++) {
      a = Math.imul(a ^ text.charCodeAt(i), 16777619) >>> 0
      b = Math.imul(b ^ text.charCodeAt(text.length - 1 - i), 16777619) >>> 0
    }
    return a.toString(36) + '.' + b.toString(36)
  }
  const legacy = new Set([hashWindow('石榴树约定地点')])
  assert.equal(interceptDestroyedText('他昨天提到了石榴树约定地点这件事。', legacy).hit, true)
})

test('P1-15 恢复不删销毁指纹：replace/旧设置/并集都只增不减，归记忆类', async () => {
  const key = DESTROYED_INTERCEPT_KEY + encodeURIComponent('d1416-a')
  assert.equal(categoryOfLocalKey(key), 'memory', '拦截指纹归记忆类不归设置')
  const split = splitFullPayload({ app: 'qijian', kind: 'full', data: { local: { [key]: '["p1"]', 'ai-home.themePrefs': '{}' }, server: {} } })
  assert.equal(split.memory.data.local[key], '["p1"]')
  assert.equal(split.settings.data.local[key], undefined)
  const memoryRestore = localKeysForRestore(makeBackupEnvelope('full', { [key]: '["p1"]' }), 'memory')
  assert.equal(memoryRestore[key], '["p1"]', '记忆分项恢复带指纹')
  const run = (storage, local, mode) => executeBackupRestore({
    storage, local, mode, restoreScope: 'full', applyIndexed: async () => async () => {}, syncServer: async () => {},
  })
  // 回到那一天：销毁前备份里没有指纹键，当前指纹不被删。
  const s1 = memStorage({ [key]: '["newprint"]', 'ai-home.theme': 'x' })
  globalThis.localStorage = s1
  await run(s1, { 'ai-home.theme': 'old', 'ai-home.local.state': '{"version":2}' }, 'replace')
  assert.equal(s1.getItem(key), '["newprint"]', 'replace 不删销毁指纹')
  // 旧备份带旧指纹：并集，新的不被盖掉。
  const s2 = memStorage({ [key]: '["newprint"]' })
  globalThis.localStorage = s2
  await run(s2, { [key]: '["oldprint"]' }, 'merge')
  assert.deepEqual(JSON.parse(s2.getItem(key)).sort(), ['newprint', 'oldprint'])
  // 恢复失败回滚：指纹回到恢复前原样，不留半并集。
  const s3 = memStorage({ [key]: '["newprint"]' })
  globalThis.localStorage = s3
  await assert.rejects(executeBackupRestore({
    storage: s3, local: { [key]: '["oldprint"]' }, mode: 'merge',
    applyIndexed: async () => async () => {},
    syncServer: async () => { throw new Error('offline') },
  }), /offline/)
  assert.equal(s3.getItem(key), '["newprint"]', '回滚恢复原指纹')
  // 纯函数：当前有、包里没有时补进 restored，replace 删键清单才不会命中它。
  const merged = mergeDestroyedInterceptRestore(s1, { 'ai-home.theme': 'old' })
  assert.equal(merged[key], '["newprint"]')
})

test('P1-16 世界书/聊天分项备份裁剪：不夹带聊天记忆明文，本类数据不缺项', async () => {
  __resetIdbStateForTests()
  const A = 'd1416-a'
  const storage = memStorage({
    'ai-home.worldEntries': JSON.stringify([{ id: 'w1', text: '世界书条目' }]),
    'ai-home.worldbook': '{}',
    'ai-home.local.state': JSON.stringify({
      version: 2,
      conversations: { [A]: [{ id: 'c1', messages: [{ content: '聊天秘密XYZ' }] }] },
      messages: { [A]: '聊天秘密XYZ' },
      memory: { [A]: '记忆秘密XYZ' }, memoryEntries: { [A]: [{ content: '记忆秘密XYZ' }] },
      worldEntries: [{ id: 'w1', text: '世界书条目' }], worldbook: {},
      characters: [{ name: '角色秘密XYZ' }], themePrefs: { theme: 'paper' },
    }),
    'ai-home.messages': JSON.stringify({ [A]: '聊天秘密XYZ' }),
    'ai-home.conversations': JSON.stringify({ [A]: [{ id: 'c1' }] }),
  })
  globalThis.localStorage = storage
  await warmupIdbState(storage)
  await writeHeavyLocal('ai-home.memory', JSON.stringify({ [A]: '记忆秘密XYZ' }), storage)
  await writeHeavyLocal('ai-home.companionCircle.chat.v1.g1', JSON.stringify([{ text: '群聊秘密XYZ' }]), storage)
  await writeHeavyLocal('ai-home.miniPhone.v1', JSON.stringify({ note: '小手机秘密XYZ' }), storage)

  const world = await buildBackupPayload('world', [A], { storage, localMode: true })
  const worldText = JSON.stringify(world)
  assert.ok(!worldText.includes('秘密XYZ'), '世界书备份不夹带聊天/记忆/角色/小手机明文')
  assert.ok(world.data.local['ai-home.worldEntries'].includes('世界书条目'), '世界书条目在')
  assert.deepEqual(Object.keys(JSON.parse(world.data.local['ai-home.local.state'])).sort(),
    ['worldEntries', 'worldbook'], '快照只带世界书字段')

  const chat = await buildBackupPayload('chat', [A], {
    storage, localMode: true, collectIndexed: async () => ({ attachments: [] }),
  })
  const chatText = JSON.stringify(chat)
  assert.ok(!chatText.includes('记忆秘密XYZ') && !chatText.includes('小手机秘密XYZ')
    && !chatText.includes('角色秘密XYZ'), '聊天备份不夹带记忆/小手机/角色')
  assert.ok(chatText.includes('群聊秘密XYZ'), '群聊随聊天类走')
  assert.deepEqual(Object.keys(JSON.parse(chat.data.local['ai-home.local.state'])).sort(),
    ['conversations', 'messages'], '聊天快照只带聊天字段')

  // 只存快照的旧数据：镜像缺失时从快照补本类字段，分项不缺项。
  const cropped = cropBackupLocalToKind({
    'ai-home.local.state': JSON.stringify({ worldEntries: [{ id: 'w-only' }], memory: { [A]: '记忆秘密XYZ' } }),
    'ai-home.memory': JSON.stringify({ [A]: '记忆秘密XYZ' }),
  }, 'world')
  assert.equal(JSON.parse(cropped['ai-home.worldEntries'])[0].id, 'w-only')
  assert.ok(!JSON.stringify(cropped).includes('记忆秘密XYZ'))
})
