// 收敛工单①记忆：旧 memory/memoryEntries 死状态退出日常 React 状态与
// 普通快照写回。根因：销毁清理改了镜像/快照缓存，App state 还握着旧
// 条目，下一次普通聊天保存（getSnapshot）就写回复活，导出/重启随之复活。
// 保留：旧备份恢复仍读旧字段并迁移落盘、销毁传播仍能清存量/恢复带回的
// 旧字段。验收链：清理→普通聊天→保存→导出→重启，旧条目均不复活。
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import 'fake-indexeddb/auto'
import {
  warmupIdbState, writeLocalState, readLocalStateSync, readHeavyLocal,
  overlayIdbBackupLocal, markStateReadDelivered, __resetIdbStateForTests,
} from '../src/idbStateStore.mjs'
import { scrubDeadMemoryState } from '../src/destroyPropagation.mjs'
import { collectBackupLocal, localKeysForRestore, makeBackupEnvelope } from '../src/backups.mjs'
import { executeBackupRestore } from '../src/backupRestore.mjs'
import { clearRestoreCommittedForTests } from '../src/restoreWriteGate.mjs'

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

const person = 'converge-legacy-a'
const SECRET = '秘密花园种一棵石榴树'
const record = {
  id: 'legacy-entry-1', title: '秘密花园约定',
  content: `我们约定在${SECRET}。`,
}
const legacySnapshot = () => ({
  version: 3,
  assistants: [{ id: person, name: '甲' }],
  conversations: { [person]: [{ id: 'c1', messages: [{ id: 'm1', role: 'user', content: '你好' }] }] },
  activeConversationIds: { [person]: 'c1' },
  memory: { [person]: `${SECRET}。` },
  memoryEntries: { [person]: [{ ...record, keywords: '', pinned: false, updatedAt: '2026-01-01T00:00:00.000Z' }] },
  prompt: { [person]: '' },
})
const legacyLocal = () => ({
  'ai-home.local.state': JSON.stringify(legacySnapshot()),
  'ai-home.memory': JSON.stringify({ [person]: `${SECRET}。` }),
  'ai-home.memoryEntries': JSON.stringify({ [person]: [{ ...record }] }),
})

test('App 接线：旧字段不进 state/快照/镜像，旧快照字段不进 extras 带回', () => {
  const app = readFileSync(new URL('../src/App.tsx', import.meta.url), 'utf8')
  assert.ok(!/useState[^\n]*ai-home\.memory/.test(app), 'memory/memoryEntries 不再进 React 状态')
  assert.ok(!app.includes('setMemory'), 'applySnapshot/水合不再把旧字段落回 state')
  assert.ok(!/writeMirror\('ai-home\.memory/.test(app), '不再写旧镜像键')
  const snapshotLine = app.split('\n').find(line => line.includes('const getSnapshot'))
  assert.ok(snapshotLine, 'getSnapshot 存在')
  assert.ok(!/\bmemory(Entries)?\b/.test(snapshotLine), '普通快照不带 memory/memoryEntries')
  const knownLine = app.split('\n').find(line => line.includes('const knownFields'))
  assert.ok(knownLine.includes("'memory'") && knownLine.includes("'memoryEntries'"),
    '旧字段仍算已知字段被丢弃，不进 extras 原样带回重存')
})

test('清理→普通聊天→保存→导出→重启，旧条目不复活', async () => {
  __resetIdbStateForTests()
  clearRestoreCommittedForTests()
  const storage = memStorage(legacyLocal())
  globalThis.localStorage = storage
  await warmupIdbState()
  markStateReadDelivered()

  // 清理（销毁传播的死状态兼容清理）：镜像 + 快照缓存同清。
  const changed = await scrubDeadMemoryState(person, record, storage)
  assert.ok(changed >= 1, '清理命中旧条目')
  assert.deepEqual(JSON.parse(readHeavyLocal('ai-home.memoryEntries', storage))[person], [])
  assert.ok(!readHeavyLocal('ai-home.memory', storage).includes(SECRET))

  // 普通聊天保存：新 getSnapshot 形状（无 memory/memoryEntries）整包落盘。
  const { memory, memoryEntries, ...ordinary } = legacySnapshot()
  ordinary.conversations = { [person]: [{ id: 'c1', messages: [
    { id: 'm1', role: 'user', content: '你好' },
    { id: 'm2', role: 'user', content: '今天聊点别的' },
  ] }] }
  await writeLocalState(ordinary, storage)

  // 导出：完整收集 + IDB 叠回，旧条目 id/标题/正文均不在文件里。
  const exported = await overlayIdbBackupLocal(collectBackupLocal(storage, 'full'), storage)
  const exportedText = JSON.stringify(exported)
  assert.ok(!exportedText.includes(record.id), '导出不含已清理条目 id')
  assert.ok(!exportedText.includes(SECRET), '导出不含已清理正文')
  const exportedSnapshot = JSON.parse(exported['ai-home.local.state'])
  assert.ok(!('memory' in exportedSnapshot) && !('memoryEntries' in exportedSnapshot),
    '导出快照不再带旧字段')

  // 重启：重置内存缓存重新预热读回，旧条目不复活、新聊天还在。
  __resetIdbStateForTests()
  await warmupIdbState()
  const restarted = readLocalStateSync(storage)
  assert.ok(restarted, '重启读到快照')
  assert.ok(!JSON.stringify(restarted).includes(SECRET), '重启快照不含已清理正文')
  assert.ok(!JSON.stringify(restarted).includes(record.id), '重启快照不含已清理条目')
  for (const list of Object.values(restarted.memoryEntries || {}))
    assert.deepEqual(list, [], '重启后旧条目列表为空')
  assert.equal(restarted.conversations[person][0].messages.at(-1).content, '今天聊点别的')
})

test('旧备份含 memoryEntries 恢复仍迁移落盘，且恢复后仍可销毁清理', async () => {
  __resetIdbStateForTests()
  clearRestoreCommittedForTests()
  const storage = memStorage({
    'ai-home.local.state': JSON.stringify({ version: 3, assistants: [{ id: person, name: '甲' }] }),
  })
  globalThis.localStorage = storage
  await warmupIdbState()
  markStateReadDelivered()

  const payload = makeBackupEnvelope('full', legacyLocal())
  const local = localKeysForRestore(payload, 'full')
  assert.ok(local['ai-home.memoryEntries'].includes(record.id), '旧备份旧字段可读')
  await executeBackupRestore({
    storage, local, mode: 'merge', restoreScope: 'full',
    applyIndexed: async () => async () => {},
    syncServer: async () => {},
  })
  // 模拟恢复后 reload：清 committed 标记、重置缓存重新预热。
  clearRestoreCommittedForTests()
  __resetIdbStateForTests()
  await warmupIdbState()
  markStateReadDelivered()
  const migrated = JSON.parse(readHeavyLocal('ai-home.memoryEntries', storage))
  assert.deepEqual(migrated[person].map(entry => entry.id), [record.id], '旧条目迁移落镜像')
  const exported = await overlayIdbBackupLocal(collectBackupLocal(storage, 'full'), storage)
  assert.ok(JSON.stringify(exported).includes(record.id), '恢复迁移后导出仍带旧条目（兼容保留）')

  // 销毁兼容：恢复带回的旧条目照样能被清理，清理后导出不再复活。
  await scrubDeadMemoryState(person, record, storage)
  const after = await overlayIdbBackupLocal(collectBackupLocal(storage, 'full'), storage)
  assert.ok(!JSON.stringify(after).includes(record.id), '销毁清理后导出不复活')
  assert.ok(!JSON.stringify(after).includes(SECRET), '销毁清理后正文不复活')
})
