// 接缝 P1 A 域（数据安全 1~7）回归：群聊损坏不覆盖/竞态不丢行、
// 身份迁移先于镜像写、记忆分项备份叠镜像、情绪夜梦写闸、云快照
// 未来版本拒绝、固定目录整套退役。源码层模拟，真机未验。
import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import 'fake-indexeddb/auto'
import {
  __resetLargeChatForTests, currentGroupChat, largeChatGroupWarmupError,
  saveGroupChat, warmupLargeChats,
} from '../src/largeChatStore.mjs'
import { appendCircleRow } from '../src/circleHistory.mjs'
import {
  ensureIdentityMigrated, identityMigratedBeforeMirrorWrite, readIdentityCard,
} from '../src/memoryCoreStore.mjs'
import { buildBackupPayload } from '../src/backupService.mjs'
import {
  __resetIdbStateForTests, warmupIdbState, writeHeavyLocal, writeLocalState,
} from '../src/idbStateStore.mjs'
import { saveTurnEmotion } from '../src/emotionStore.mjs'
import { claimDreamJob } from '../src/dreamStore.mjs'
import { acquireRestoreWriteGate, RESTORE_JOURNAL_KEY } from '../src/restoreWriteGate.mjs'
import {
  CLOUD_SNAPSHOT_VERSION, cloudSnapshotFutureVersion, decideCloudLoadAction,
} from '../src/cloudRecovery.mjs'

const A = 'assistant-yanweixi', B = 'assistant-yanshuo'
const members = [{ id: A, name: '晏未晞' }, { id: B, name: '言朔' }]
const row = (id, text, at = '2026-12-26T00:00:00Z') =>
  ({ id, at, authorId: null, authorName: '用户', text })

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
async function rawSlot(mode, slot, value) {
  const db = await new Promise((resolve, reject) => {
    const req = indexedDB.open('qijian-local-chats', 1)
    req.onupgradeneeded = () => req.result.createObjectStore('snapshots')
    req.onerror = () => reject(req.error)
    req.onsuccess = () => resolve(req.result)
  })
  return new Promise((resolve, reject) => {
    const tx = db.transaction('snapshots', mode === 'get' ? 'readonly' : 'readwrite')
    const table = tx.objectStore('snapshots')
    const req = mode === 'get' ? table.get(slot)
      : mode === 'delete' ? table.delete(slot) : table.put(value, slot)
    tx.oncomplete = () => { db.close(); resolve(req.result) }
    tx.onabort = () => reject(tx.error)
  })
}
async function resetGroupStore(entries = {}) {
  __resetLargeChatForTests()
  for (const slot of ['current', 'previous', 'group.current', 'group.previous'])
    await rawSlot('delete', slot)
  globalThis.localStorage = memStorage(entries)
  return globalThis.localStorage
}

test('P1-1 群聊双槽损坏：保存/追加明示拒绝，损坏原文不被空历史覆盖；恢复 bypass 可修复', async () => {
  await resetGroupStore()
  const corruptA = { id: 'circle:x', generation: 5, messages: '坏A' }
  const corruptB = { id: 'circle:x', generation: 4, messages: [{ id: 1 }] }
  await rawSlot('put', 'group.current', corruptA)
  await rawSlot('put', 'group.previous', corruptB)
  __resetLargeChatForTests()
  await warmupLargeChats().catch(() => {})
  assert.ok(largeChatGroupWarmupError(), '预热隔离群聊并记 error')
  // 界面空历史发一条：整行保存与旁路追加都拒绝。
  await assert.rejects(
    saveGroupChat({ id: 'circle:x', memberIds: [A, B], messages: [row('n1', '新消息')] }),
    /群聊库记录形状损坏/)
  await assert.rejects(appendCircleRow(members, row('n2', '查岗行')), /群聊库记录形状损坏/)
  // 损坏原文两槽原样保留。
  assert.deepEqual(await rawSlot('get', 'group.current'), corruptA)
  assert.deepEqual(await rawSlot('get', 'group.previous'), corruptB)
  // 备份恢复（bypass）是权威修复路，可覆盖损坏写回好数据。
  const restored = await saveGroupChat(
    { id: 'circle:x', memberIds: [A, B], messages: [row('r1', '恢复的群聊')] },
    { restoreBypass: true })
  assert.equal(restored.messages[0].text, '恢复的群聊')
  assert.equal(currentGroupChat().messages.length, 1)
})

test('P1-2 群聊竞态：整行保存与旁路追加并发不丢行，waiter resolve 实际写入行，删除不复活', async () => {
  await resetGroupStore()
  const g1 = row('g1', '第一条', '2026-12-26T00:00:00Z')
  await saveGroupChat({ id: 'circle:race', memberIds: [A, B], messages: [g1] })
  const g2 = row('g2', '整行保存', '2026-12-26T00:01:00Z')
  const g4 = row('g4', '第二份整行', '2026-12-26T00:03:00Z')
  // 三路并发：整行(base g1) → 旁路追加 g3 → 整行(base g1+g2)。
  const p1 = saveGroupChat(
    { id: 'circle:race', memberIds: [A, B], messages: [g1, g2] }, { baseMessages: [g1] })
  const p2 = appendCircleRow(members, row('g3', '旁路查岗行', '2026-12-26T00:02:00Z'))
  const p3 = saveGroupChat(
    { id: 'circle:race', memberIds: [A, B], messages: [g1, g2, g4] },
    { baseMessages: [g1, g2] })
  const [r1, , r3] = await Promise.all([p1, p2, p3])
  assert.ok(r1.messages.some(m => m.id === 'g2'), 'waiter resolve 的是实际写入行')
  assert.deepEqual(currentGroupChat().messages.map(m => m.id), ['g1', 'g2', 'g3', 'g4'])
  assert.ok(r3.messages.some(m => m.id === 'g3'), '并发追加并回整行保存结果')
  // 删除：base 含 g2、incoming 删 g2，并发追加 g5 保留，g2 不复活。
  const before = currentGroupChat().messages
  const pDel = saveGroupChat(
    { id: 'circle:race', memberIds: [A, B], messages: before.filter(m => m.id !== 'g2') },
    { baseMessages: before })
  const pAdd = appendCircleRow(members, row('g5', '删除期间追加', '2026-12-26T00:04:00Z'))
  await Promise.all([pDel, pAdd])
  assert.deepEqual(currentGroupChat().messages.map(m => m.id), ['g1', 'g3', 'g4', 'g5'])
  // 同 id 追加重试幂等。
  await appendCircleRow(members, row('g5', '重复重试', '2026-12-26T00:05:00Z'))
  assert.equal(currentGroupChat().messages.filter(m => m.id === 'g5').length, 1)
})

test('P1-3 身份迁移先于镜像写：只有镜像存量不丢，卡损坏时守卫保原文，快照源补缺', () => {
  const mirrorOnly = memStorage({
    'ai-home.userSettings': JSON.stringify({
      [A]: { avatar: '', callName: '惟惟', pronoun: '她', notes: '镜像独有' },
    }),
  })
  globalThis.localStorage = mirrorOnly
  // 挂载写回 avatar-only 前守卫先迁移。
  assert.equal(identityMigratedBeforeMirrorWrite({ [A]: { avatar: '' } }, '', mirrorOnly), true)
  const card = readIdentityCard(mirrorOnly)
  assert.equal(card.fields.callName, '惟惟')
  assert.equal(card.fields.pronoun, '她')
  assert.equal(card.fields.notes, '镜像独有')
  assert.equal(mirrorOnly.getItem('ai-home.identityMigrated'), '2')

  // 身份卡损坏：迁移不成，守卫拒绝写回，镜像原文原样保留。
  const corrupt = memStorage({
    'ai-home.identityCard': '{"fields":',
    'ai-home.userSettings': JSON.stringify({ [A]: { callName: '别抹我' } }),
  })
  globalThis.localStorage = corrupt
  assert.equal(identityMigratedBeforeMirrorWrite({ [A]: { avatar: '' } }, '', corrupt), false)
  assert.match(corrupt.getItem('ai-home.userSettings'), /别抹我/)
  assert.equal(corrupt.getItem('ai-home.identityMigrated'), null)

  // 只有快照存量 + 镜像补另一字段：两源合并。
  const snapshotOnly = memStorage({
    'ai-home.userSettings': JSON.stringify({ [A]: { avatar: '', relationship: '镜像关系' } }),
    'ai-home.local.state': JSON.stringify({
      userSettings: { [A]: { userName: '快照名字', callName: '快照称呼' } },
    }),
  })
  globalThis.localStorage = snapshotOnly
  const migrated = ensureIdentityMigrated({ [A]: { avatar: '' } }, '', snapshotOnly)
  assert.equal(migrated.fields.name, '快照名字')
  assert.equal(migrated.fields.callName, '快照称呼')
  assert.equal(migrated.fields.relationship, '镜像关系')
})

test('P1-4 手动记忆分项备份叠 IDB 镜像：spill 旧记忆与快照分片不缺项、不夹带聊天', async () => {
  __resetIdbStateForTests()
  const storage = memStorage()
  globalThis.localStorage = storage
  await warmupIdbState(storage)
  // 旧记忆镜像超阈值 spill 到 IDB（localStorage 无此键）。
  const spilled = JSON.stringify({ [A]: 'spill旧记忆-' + 'x'.repeat(300_000) })
  await writeHeavyLocal('ai-home.memory', spilled, storage)
  assert.equal(storage.getItem('ai-home.memory'), null, '已 spill，镜像键不在 localStorage')
  // 快照里 core/身份分片 + 聊天（分项文件不得夹带聊天明文）。
  await writeLocalState({
    version: 3,
    identityCard: { fields: { callName: '惟惟' } },
    memoryCore: { [A]: { records: [{ id: 'c1', text: '快照core' }] } },
    conversations: { [A]: [{ id: 'chat1', messages: [{ role: 'user', content: '聊天秘密' }] }] },
  }, storage)
  const payload = await buildBackupPayload('memory', [A], {
    storage, localMode: true,
    collectMemorySnapshot: async () => ({ memories: [], emotions: [], dreams: {}, tombstones: [] }),
    collectAlbum: async () => ({ rows: [], assets: [] }),
  })
  assert.match(payload.data.local['ai-home.memory'] || '', /spill旧记忆/, 'spill 镜像叠回')
  assert.match(payload.data.local['ai-home.identityCard'] || '', /惟惟/, '快照身份分片补镜像键')
  assert.match(payload.data.local['ai-home.memoryCore.' + A] || '', /快照core/, '快照 core 补镜像键')
  assert.equal(payload.data.local['ai-home.local.state'], undefined, '快照整键不进瘦包')
  assert.ok(!JSON.stringify(payload.data.local).includes('聊天秘密'), '记忆分项不夹带聊天')
})

test('P1-5 情绪/夜梦写闸：恢复三窗口明示拒绝，释放后照常', async () => {
  globalThis.localStorage = memStorage()
  const emotion = {
    assistantId: A, sessionId: 's-gate', assistantMessageId: 'm-gate',
    turnOrder: 1, state: { primaryEmotion: '偏爱', emotionIntensity: 2, innerPhrase: '记住' },
  }
  const release = acquireRestoreWriteGate('备份恢复')
  try {
    await assert.rejects(saveTurnEmotion(emotion), error => error.code === 'RESTORE_WRITE_GATE')
    await assert.rejects(
      claimDreamJob(A, { id: 'job-gate', owner: 'o1', now: Date.now() }),
      error => error.code === 'RESTORE_WRITE_GATE')
  } finally { release() }
  // 残留 journal 窗口同样拒绝。
  globalThis.localStorage = memStorage({
    [RESTORE_JOURNAL_KEY]: JSON.stringify({ id: 'leftover-1', at: 1, mode: 'merge', scope: 'full' }),
  })
  await assert.rejects(saveTurnEmotion(emotion), error => error.code === 'RESTORE_JOURNAL_LEFTOVER')
  await assert.rejects(
    claimDreamJob(A, { id: 'job-gate-2', owner: 'o1', now: Date.now() }),
    error => error.code === 'RESTORE_JOURNAL_LEFTOVER')
  // 闸释放后照常写入。
  globalThis.localStorage = memStorage()
  assert.equal(await saveTurnEmotion(emotion), true)
})

test('P1-6 云快照未来版本：拒绝 apply 明示升级，现行/旧版照常', () => {
  assert.equal(CLOUD_SNAPSHOT_VERSION, 3)
  assert.equal(cloudSnapshotFutureVersion({ version: 4 }), 4)
  assert.equal(cloudSnapshotFutureVersion({ version: 3 }), 0)
  assert.equal(cloudSnapshotFutureVersion({}), 0)
  assert.equal(cloudSnapshotFutureVersion(null), 0)
  assert.equal(decideCloudLoadAction({ cloudState: { version: 4, conversations: {} } }), 'future-version')
  assert.equal(decideCloudLoadAction({ cloudState: { version: 3, conversations: {} } }), 'apply-cloud')
  assert.equal(decideCloudLoadAction({ cloudState: { conversations: {} } }), 'apply-cloud')
  assert.equal(decideCloudLoadAction({ cloudState: null }), 'upload-local')
  // App 两路接线：load 抛错明示、409 合并停同步不降级重存。
  const app = readFileSync(new URL('../src/App.tsx', import.meta.url), 'utf8')
  assert.match(app, /loadAction === 'future-version'.*cloudFutureVersionError/s)
  assert.match(app, /cloudSnapshotFutureVersion\(cloudState\)[\s\S]{0,300}setCloudReady\(false\)/)
  assert.match(app, /version: CLOUD_SNAPSHOT_VERSION/)
})

test('P1-7 固定目录整套退役：文件与启动 checkpoint/resume 零引用，旧标记只明示不删', () => {
  for (const gone of [
    'src/fixedMemoryDirectory.mjs', 'src/fixedMemoryDirectory.d.mts',
    'src/fixedMemoryFormat.mjs', 'src/memoryDirectoryBridge.mjs',
    'src/memoryJournal.mjs',
    'android/app/src/main/java/com/sulzhu/aihome/MemoryDirectoryPlugin.java',
  ]) assert.equal(existsSync(new URL('../' + gone, import.meta.url)), false, gone + ' 已删')
  const main = readFileSync(new URL('../src/main.tsx', import.meta.url), 'utf8')
  assert.doesNotMatch(main, /checkpointBeforeMemoryUpgrade|resumeFixedRestore|fixedMemoryDirectory/)
  assert.match(main, /ai-home\.fixedRestorePending[\s\S]{0,200}recordUserNotice/)
  const activity = readFileSync(
    new URL('../android/app/src/main/java/com/sulzhu/aihome/MainActivity.java', import.meta.url), 'utf8')
  assert.doesNotMatch(activity, /MemoryDirectoryPlugin/)
  for (const name of ['albumStore.mjs', 'emotionStore.mjs', 'dreamStore.mjs']) {
    const src = readFileSync(new URL('../src/' + name, import.meta.url), 'utf8')
    assert.doesNotMatch(src, /journalStore|journalStores|memoryJournal/, name + ' 无 journal 引用')
  }
})
