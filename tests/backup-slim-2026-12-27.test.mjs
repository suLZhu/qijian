// 备份瘦身块（2026-12-27，顾惟按推荐开工）：假数据真代码。
// 覆盖：白名单/密钥不进包（假令牌验实际导出文件）、图片池去重增量、
// 缺图恢复明示、瘦 replace 不删设置/模型/世界书、旧包永久可恢复、
// 保留不挤压、状态/清理/孤儿计划、体积对比。
import test from 'node:test'
import assert from 'node:assert/strict'
import { collectBackupLocal, collectLegacyWholeLocal, parseBackup, summarizeBackup, validateRestoreCoreKeys } from '../src/backups.mjs'
import { buildBundle, bundleIndexEntry, bundleRestoreLabel, decodeBundle, isCompleteBundleCategories, mergeCategoryPayloads, parseBundle, retentionPrunePlan, runBackupPlan, splitFullPayload, backupOccupancy } from '../src/backupPlan.mjs'
import { poolOrphanPlan, inspectPoolReferences, resolveSlimRestore, syncMediaPool } from '../src/backupPool.mjs'
import { extractEmbeddedMedia, restoreSelfCheck, sha256HexBytes, slimCategoryOfKey } from '../src/backupSlim.mjs'
import { scopeAssistantBackup } from '../src/backupAssistant.mjs'
import { executeBackupRestore } from '../src/backupRestore.mjs'
import { clearRestoreCommittedForTests } from '../src/restoreWriteGate.mjs'

const SECRET = 'sk-FAKE-TOKEN-1234567890'
const IMG_B64 = Buffer.from('fake-png-bytes-' + 'x'.repeat(4000)).toString('base64')
const IMG_URL = 'data:image/png;base64,' + IMG_B64

class Storage {
  constructor(seed = {}) { this.map = new Map(Object.entries(seed)) }
  get length() { return this.map.size }
  key(i) { return [...this.map.keys()][i] ?? null }
  getItem(k) { return this.map.has(k) ? this.map.get(k) : null }
  setItem(k, v) { this.map.set(k, String(v)) }
  removeItem(k) { this.map.delete(k) }
}
const stateWith = (extra = {}) => JSON.stringify({
  assistants: [{ id: 'a1', name: '小晏' }],
  conversations: { a1: [{ id: 'c1', title: '日常', messages: [{ id: 'm1', role: 'user', text: '你好', image: IMG_URL }] }] },
  messages: { a1: [{ id: 'm1', role: 'user', text: '你好' }] },
  ...extra,
})
const conversationsKey = JSON.stringify({ a1: [{ id: 'c1', title: '日常', messages: [{ id: 'm1', role: 'user', text: '你好' }] }] })
function seedStorage() {
  return new Storage({
    'ai-home.local.state': stateWith(),
    'ai-home.assistants': JSON.stringify([{ id: 'a1', name: '小晏', avatar: IMG_URL, persona: '人物卡正文' }]),
    'ai-home.userSettings': JSON.stringify({ userAvatar: IMG_URL, userName: '顾惟' }),
    'ai-home.vendors': JSON.stringify([{ id: 'v1', apiKey: SECRET }]),
    'ai-home.apiKey': SECRET,
    'ai-home.subscriptions': JSON.stringify([{ token: SECRET }]),
    'ai-home.local.keys': JSON.stringify({ k: SECRET }),
    'ai-home.local.mcp': JSON.stringify([{ token: SECRET, headers: { Authorization: 'Bearer ' + SECRET } }]),
    'ai-home.douyin': JSON.stringify({ cookie: SECRET }),
    'ai-home.worldEntries': '[]',
    'ai-home.theme': 'huajian',
    'ai-home.memoryCore.a1': JSON.stringify({ records: [{ id: 'r1', text: '记得' }] }),
    'ai-home.chatNotebook.v1': JSON.stringify([{ id: 'n1', text: '记事' }]),
    'ai-home.transitLedger': JSON.stringify({ secret: SECRET }),
    'ai-home.unknownFutureKey': '不应进包',
  })
}
function fakePool(initial = new Map()) {
  const files = initial
  return {
    files,
    list: () => [...files.entries()].map(([name, bytes]) => ({ name, size: bytes.length, modifiedAt: 1 })),
    ensureNomedia: () => ({ ok: true }),
    save: (name, bytes) => { if (files.has(name)) return { ok: true, exists: true }; files.set(name, Uint8Array.from(bytes)); return { ok: true } },
    read: name => files.has(name) ? { ok: true, bytes: files.get(name) } : { ok: false, error: 'missing' },
    remove: name => files.delete(name),
  }
}
const descriptor = (id, bytes) => ({ id, name: id + '.png', mime: 'image/png', stamp: id + ':' + bytes.length, loadBytes: async () => bytes })

test('白名单：聊天/记忆小件进，设置/主题/未知键不进', () => {
  assert.equal(slimCategoryOfKey('ai-home.chatNotebook.v1'), 'chat')
  assert.equal(slimCategoryOfKey('ai-home.memoryCore.a1'), 'memory')
  assert.equal(slimCategoryOfKey('ai-home.theme'), '')
  assert.equal(slimCategoryOfKey('ai-home.vendors'), '')
  assert.equal(slimCategoryOfKey('ai-home.unknownFutureKey'), '')
  const local = collectBackupLocal(seedStorage(), 'full')
  assert.ok(!('ai-home.vendors' in local))
  assert.ok(!('ai-home.unknownFutureKey' in local))
  assert.ok('ai-home.memoryCore.a1' in local)
  assert.throws(() => collectBackupLocal(seedStorage(), 'models'), /已停用/)
  assert.throws(() => collectBackupLocal(seedStorage(), 'world'), /已停用/)
  assert.throws(() => collectBackupLocal(seedStorage(), 'mcp'), /已停用/)
})

test('图片池：同哈希去重、增量跳过、写后验哈希、目录不明中止', async () => {
  const bytes = new TextEncoder().encode('same-image')
  const pool = fakePool()
  const first = await syncMediaPool([descriptor('att1', bytes), descriptor('album1', bytes)], pool, {})
  assert.equal(first.added, 1)
  assert.equal(first.skipped, 1)
  assert.equal(first.totalFiles, 1)
  const second = await syncMediaPool([descriptor('att1', bytes)], pool, { known: first.known })
  assert.equal(second.added, 0)
  assert.equal(second.skipped, 1)
  await assert.rejects(syncMediaPool([descriptor('x', bytes)], { ...pool, list: () => { throw new Error('目录不明') } }, {}), /目录不明/)
  const badPool = fakePool()
  badPool.read = () => ({ ok: true, bytes: new TextEncoder().encode('tampered') })
  await assert.rejects(syncMediaPool([descriptor('y', bytes)], badPool, {}), /回读校验失败/)
  assert.equal(badPool.files.size, 0)
})

test('瘦束：两类完整、名册随行、媒体索引随行、旧四类口径不变', async () => {
  const payload = { app: 'qijian', version: 1, kind: 'full', data: {
    slim: 1, local: { 'ai-home.chatNotebook.v1': '[]', 'ai-home.memoryCore.a1': '{"records":[]}' },
    roster: { assistants: [{ id: 'a1', name: '小晏', avatar: 'qijian-pool://' + 'a'.repeat(64) }], userAvatar: '' },
    mediaIndex: [{ hash: 'a'.repeat(64), name: 'a'.repeat(64) + '.png', size: 3 }],
    albums: { rows: [], assets: [] }, dreaming: {}, emotionStates: {}, indexed: { attachments: [] },
  } }
  const categories = splitFullPayload(payload)
  assert.deepEqual(Object.keys(categories).sort(), ['chat', 'memory'])
  assert.equal(categories.chat.data.roster.assistants[0].name, '小晏')
  assert.equal(categories.memory.data.mediaIndex.length, 1)
  const content = await buildBundle({ mode: 'weekly', categories, slim: true })
  const bundle = parseBundle(content)
  assert.equal(bundle.slim, 1)
  assert.equal(isCompleteBundleCategories(bundle.categories, true), true)
  assert.equal(bundleRestoreLabel(bundle.categories, true), '全部')
  assert.equal(isCompleteBundleCategories({ chat: 1, memory: 1 }, false), false)
  assert.equal(isCompleteBundleCategories({ chat: 1, memory: 1, settings: 1, world: 1 }, false), true)
  const merged = mergeCategoryPayloads(await decodeBundle(bundle))
  assert.equal(merged.data.slim, 1)
  const entry = bundleIndexEntry('栖间备份-每周-2026-12-27.json', bundle)
  assert.equal(entry.slim, true)
  assert.equal(entry.mediaCount, 1)
})

test('缺图恢复：文字照常、缺图明示、池里有图换回', async () => {
  const albumBytes = new TextEncoder().encode('album-bytes')
  const attBytes = new TextEncoder().encode('att-bytes')
  const albumHash = await sha256HexBytes(albumBytes)
  const attHash = await sha256HexBytes(attBytes)
  const payload = { app: 'qijian', version: 1, kind: 'full', data: {
    slim: 1,
    local: { 'ai-home.conversations': conversationsKey },
    roster: { assistants: [{ id: 'a1', name: '小晏', avatar: '' }], userAvatar: '' },
    mediaIndex: [{ hash: albumHash, mime: 'image/png' }, { hash: attHash, mime: 'image/png' }],
    albums: { rows: [{ id: 'k1', assistantId: 'a1', title: '照片' }], assets: [{ id: 'k1', assistantId: 'a1', pool: albumHash, mime: 'image/png' }] },
    indexed: { attachments: [{ id: 'att1', name: '图.png', pool: attHash }] },
  } }
  const missing = await resolveSlimRestore(structuredClone(payload), fakePool(), {})
  assert.equal(missing.missing.length, 2)
  assert.equal(missing.keepAlbumKeys.length, 1)
  assert.deepEqual(missing.keepAttachmentIds, ['att1'])
  assert.equal(missing.payload.data.albums.assets.length, 0)
  assert.ok(missing.payload.data.local['ai-home.conversations'].includes('你好'))
  const pool = fakePool(new Map([
    [albumHash + '.png', albumBytes],
    [attHash + '.png', attBytes],
  ]))
  const ok = await resolveSlimRestore(structuredClone(payload), pool, {})
  assert.equal(ok.missing.length, 0)
  assert.ok(ok.payload.data.albums.assets[0].data.length > 0)
  assert.ok(ok.payload.data.indexed.attachments[0].data.length > 0)
})

test('内嵌媒体抽池往返 + 自检计数', async () => {
  const local = { 'ai-home.local.state': stateWith() }
  const { local: slimLocal, media: descriptors } = await extractEmbeddedMedia(local)
  assert.equal(descriptors.length, 1)
  assert.ok(!JSON.stringify(slimLocal).includes(IMG_B64))
  assert.ok(JSON.stringify(slimLocal).includes('qijian-pool://'))
  const pool = fakePool()
  await syncMediaPool(descriptors, pool, {})
  const payload = { data: { slim: 1, local: slimLocal, roster: { assistants: [] }, mediaIndex: [], albums: { rows: [], assets: [] }, indexed: { attachments: [] } } }
  const resolved = await resolveSlimRestore(payload, pool, {})
  assert.equal(resolved.missing.length, 0)
  assert.ok(JSON.stringify(resolved.payload.data.local).includes(IMG_B64))
  assert.deepEqual(restoreSelfCheck({ 'ai-home.conversations': conversationsKey, 'ai-home.memoryCore.a1': '{"records":[{"id":"r1"}]}' }), { conversations: 1, messages: 1, memoryRecords: 1 })
})

test('瘦 replace 不删设置/模型/世界书，聊天记忆回到那一天', async () => {
  const storage = seedStorage()
  storage.setItem('ai-home.conversations', '{"a1":[{"id":"new","messages":[]}]}')
  storage.setItem('ai-home.memoryCore.assistant-a1xx', '{"records":[{"id":"new","text":"新记忆"}]}')
  await executeBackupRestore({
    storage,
    local: { 'ai-home.conversations': conversationsKey, 'ai-home.memoryCore.assistant-a1xx': '{"records":[{"id":"old","text":"旧记忆"}]}' },
    mode: 'replace', restoreScope: 'full', slim: true, applyIndexed: async () => async () => {}, syncServer: async () => {},
  })
  clearRestoreCommittedForTests()
  assert.ok(storage.getItem('ai-home.vendors').includes(SECRET))
  assert.equal(storage.getItem('ai-home.worldEntries'), '[]')
  assert.equal(storage.getItem('ai-home.theme'), 'huajian')
  assert.ok(storage.getItem('ai-home.memoryCore.assistant-a1xx').includes('旧记忆'))
  assert.ok(storage.getItem('ai-home.conversations').includes('c1'))
})

test('旧包永久可恢复：旧整体校验口径、未来版本拒绝、旧束四类', async () => {
  assert.equal(validateRestoreCoreKeys({ 'ai-home.local.state': stateWith() }, { replace: true }), true)
  assert.throws(() => validateRestoreCoreKeys({ 'ai-home.chatNotebook.v1': '[]' }, { replace: true }), /核心快照/)
  assert.equal(validateRestoreCoreKeys({ 'ai-home.conversations': conversationsKey }, { replace: true, slim: true }), true)
  const old = JSON.stringify({ app: 'qijian', version: 1, kind: 'full', data: { local: { 'ai-home.local.state': stateWith(), 'ai-home.vendors': '[]' } } })
  assert.equal(parseBackup(old).kind, 'full')
  assert.equal(summarizeBackup(parseBackup(old)).slim, false)
  const future = JSON.stringify({ app: 'qijian', version: 99, kind: 'full', data: { local: {} } })
  assert.throws(() => parseBackup(future), /版本|更新/)
  const whole = collectLegacyWholeLocal(seedStorage())
  assert.ok(whole['ai-home.vendors'].includes(SECRET))
})

test('按助手瘦包：名册只留本人、媒体索引随行', () => {
  const payload = { app: 'qijian', version: 1, kind: 'full', data: {
    slim: 1, local: { 'ai-home.local.state': stateWith(), 'ai-home.memoryCore.assistant-a1xx': '{"records":[]}', 'ai-home.memoryCore.assistant-a2xx': '{"records":[]}' },
    roster: { assistants: [{ id: 'assistant-a1xx', name: '小晏' }, { id: 'assistant-a2xx', name: '言朔' }] },
    mediaIndex: [{ hash: 'd'.repeat(64), name: 'd'.repeat(64) + '.png', size: 1 }],
    indexed: { attachments: [] }, albums: { rows: [], assets: [] },
  } }
  const scoped = scopeAssistantBackup(payload, 'memory', 'assistant-a1xx', { name: '小晏' })
  assert.equal(scoped.data.slim, 1)
  assert.equal(scoped.data.roster.assistants.length, 1)
  assert.equal(scoped.data.mediaIndex.length, 1)
  assert.ok(!('ai-home.memoryCore.assistant-a2xx' in scoped.data.local))
})

test('保留：手动/保险不挤压自动，自动按天数清理', () => {
  const now = Date.parse('2026-12-27T12:00:00')
  const files = [
    { name: '栖间-自动备份-每日-2026-12-01-120000.json', size: 10, modifiedAt: now - 26 * 864e5 },
    { name: '栖间-自动备份-每日-2026-12-26-120000.json', size: 10, modifiedAt: now - 864e5 },
    { name: '栖间-手动备份-手动-2026-11-01-120000.json', size: 999999, modifiedAt: now - 56 * 864e5 },
    { name: '恢复前保险-2026-11-01-120000.json', size: 999999, modifiedAt: now - 56 * 864e5 },
  ]
  const prune = retentionPrunePlan(files, { now })
  assert.deepEqual(prune, ['栖间-自动备份-每日-2026-12-01-120000.json'])
  const occupancy = backupOccupancy(files, [{ name: 'x.png', size: 100 }])
  assert.equal(occupancy.poolBytes, 100)
  assert.equal(occupancy.targetBytes, 0)
})

test('清理计划：保险留3、孤儿只删没人引用的', async () => {
  const files = [1, 2, 3, 4, 5].map(i => ({ name: `恢复前保险-2026-12-2${i}-120000.json`, size: 1, modifiedAt: i }))
  const { insuranceFiles } = await import('../src/backupPlan.mjs')
  assert.equal(insuranceFiles(files).length, 5)
  const pool = [{ name: 'a'.repeat(64) + '.png', size: 10 }, { name: 'b'.repeat(64) + '.png', size: 20 }, { name: '.nomedia', size: 0 }]
  const orphans = poolOrphanPlan(pool, new Set(['a'.repeat(64)]))
  assert.equal(orphans.count, 1)
  assert.equal(orphans.bytes, 20)
  const bytes = new TextEncoder().encode('verified-image')
  const hash = await sha256HexBytes(bytes)
  const actualPool = fakePool()
  actualPool.files.set(hash + '.png', bytes)
  const check = await inspectPoolReferences({mediaIndex:[{hash},{hash:'c'.repeat(64)}]},actualPool,{includeIndex:true})
  assert.equal(check.missing, 1)
})

test('自动计划瘦写路：假令牌不进实际文件、池增量、状态说真话', async () => {
  const storage = new Storage()
  const saved = new Map()
  const pool = fakePool()
  const bytes = new TextEncoder().encode(IMG_B64)
  const build = async () => ({
    app: 'qijian', version: 1, kind: 'full',
    data: {
      slim: 1,
      local: { 'ai-home.local.state': stateWith(), 'ai-home.memoryCore.a1': '{"records":[]}' },
      roster: { assistants: [{ id: 'a1', name: '小晏', avatar: '' }] },
      albums: { rows: [], assets: [] }, dreaming: {}, emotionStates: {},
      indexed: { attachments: [{ id: 'att1', name: '图.png' }] },
    },
    __mediaDescriptors: [descriptor('att1', bytes)],
  })
  const deps = {
    people: ['a1'], storage,
    available: () => true,
    list: () => [...saved.entries()].map(([name, content]) => ({ name, size: content.length, modifiedAt: Date.now() })),
    save: (name, content) => { saved.set(name, content); return { ok: true } },
    read: name => saved.has(name) ? { ok: true, content: saved.get(name) } : { ok: false },
    remove: name => saved.delete(name),
    build, pool, now: Date.parse('2026-12-27T12:00:00'),
  }
  const result = await runBackupPlan(deps)
  assert.equal(result.saved.length, 1)
  const content = [...saved.values()][0]
  assert.ok(!content.includes(SECRET))
  assert.ok(!content.includes(IMG_B64))
  assert.equal(pool.files.size, 1)
  const state = JSON.parse(storage.getItem('qijian.backupPlan.v1') || '{}')
  assert.ok(state.lastVerifiedAt > 0)
  assert.equal((await inspectPoolReferences({mediaIndex: [{hash: await sha256HexBytes(bytes)}]}, pool, {includeIndex:true})).missing, 0)
})

test('体积对比：同一份假数据旧内嵌三份 vs 新文字包+池一份', async () => {
  const oldPayload = { data: { local: { 'ai-home.local.state': stateWith() },
    indexed: { attachments: [{ id: 'att1', data: IMG_URL }] },
    albums: { rows: [{ key: 'k1' }], assets: [{ key: 'k1', data: IMG_URL }] } } }
  const oldBytes = Buffer.byteLength(JSON.stringify(oldPayload))
  const { local, media: descriptors } = await extractEmbeddedMedia({ 'ai-home.local.state': stateWith() })
  const pool = fakePool()
  const synced = await syncMediaPool(descriptors, pool, {})
  const slimPayload = { app: 'qijian', version: 1, kind: 'full', data: {
    slim: 1, local, roster: { assistants: [] }, mediaIndex: synced.index,
    albums: { rows: [{ key: 'k1', pool: synced.index[0].hash }], assets: [] },
    indexed: { attachments: [{ id: 'att1', pool: synced.index[0].hash }] },
    dreaming: {}, emotionStates: {},
  } }
  const bundle = await buildBundle({ mode: 'weekly', categories: splitFullPayload(slimPayload), slim: true })
  const newBundleBytes = Buffer.byteLength(bundle)
  const poolBytes = synced.totalBytes
  console.log(`体积对比（假数据）: 旧包 ${oldBytes}B；新文字束 ${newBundleBytes}B + 图片池 ${poolBytes}B = ${newBundleBytes + poolBytes}B`)
  assert.ok(newBundleBytes < oldBytes / 2)
  assert.ok(newBundleBytes + poolBytes < oldBytes)
})
