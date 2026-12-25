// 阶段0保险模拟实验（formal-adjust）：合成数据验收，不依赖模拟器/真机。
// 覆盖：契约冻结、版本迁移链（无版本/0/1/未来/非法）、旧备份各形态
// （裸JSON/束/无清单/损坏截断）、3051记忆量级往返、失败不误恢复。
import test from 'node:test'
import assert from 'node:assert/strict'
import { BACKUP_EXPORT_CONTRACT, BACKUP_VERSION, makeBackupEnvelope, migrateBackupPayload, parseBackup, localKeysForRestore } from '../src/backups.mjs'
import { BACKUP_BUNDLE_VERSION, buildBundle, decodeBundle, mergeCategoryPayloads, parseBundle, splitFullPayload } from '../src/backupPlan.mjs'
import { attachBackupManifest, verifyBackupManifest } from '../src/backupManifest.mjs'

test('契约冻结：写出v1、新方向对齐、旧备份永久可恢复', () => {
  assert.equal(BACKUP_VERSION, 1)
  assert.equal(BACKUP_BUNDLE_VERSION, 1)
  assert.equal(BACKUP_EXPORT_CONTRACT.writeVersion, 1)
  assert.deepEqual([...BACKUP_EXPORT_CONTRACT.weeklyFullKinds], ['chat', 'memory'])
  assert.deepEqual([...BACKUP_EXPORT_CONTRACT.excludedFromNewBackup], ['models', 'world', 'mcp'])
  assert.equal(BACKUP_EXPORT_CONTRACT.imagePool.nomedia, true)
  assert.equal(BACKUP_EXPORT_CONTRACT.imagePool.dedup, 'sha256')
  assert.equal(BACKUP_EXPORT_CONTRACT.oldBackupsRestorable, true)
  assert.throws(() => { BACKUP_EXPORT_CONTRACT.writeVersion = 2 }, TypeError)
})

test('迁移链：无版本/0 归一为1且不动data，1直通，未来/非法明示拒绝', () => {
  const data = { local: { 'ai-home.messages': '{}' }, server: {} }
  for (const legacy of [
    { app: 'qijian', kind: 'chat', data },
    { app: 'qijian', kind: 'chat', version: 0, data },
    { app: 'qijian', kind: 'chat', version: null, data },
  ]) {
    const migrated = parseBackup(JSON.stringify(legacy))
    assert.equal(migrated.version, 1)
    assert.equal(migrated.migratedFromVersion, 0)
    assert.deepEqual(migrated.data.local, data.local)
  }
  const v1 = makeBackupEnvelope('chat', { 'ai-home.messages': '{}' })
  assert.equal(parseBackup(JSON.stringify(v1)).migratedFromVersion, undefined)
  assert.throws(() => parseBackup(JSON.stringify({ ...v1, version: 2 })), /更新版本.*未修改本机数据/)
  assert.throws(() => migrateBackupPayload({ version: '1' }), /版本号无效/)
  assert.throws(() => migrateBackupPayload({ version: -1 }), /版本号无效/)
  assert.throws(() => migrateBackupPayload({ version: 1.5 }), /版本号无效/)
})

test('无清单旧备份：迁移后仍可恢复键、清单标legacy不冒充已校验', async () => {
  const legacy = { app: 'qijian', kind: 'chat', data: { local: { 'ai-home.messages': '{"a":[]}' } } }
  const parsed = parseBackup(JSON.stringify(legacy))
  assert.deepEqual(localKeysForRestore(parsed, 'chat'), { 'ai-home.messages': '{"a":[]}' })
  assert.deepEqual(await verifyBackupManifest(parsed), { verified: false, legacy: true })
})

test('带清单备份迁移不破校验（哈希只算data段）', async () => {
  const payload = makeBackupEnvelope('full', { 'ai-home.messages': '{}' })
  await attachBackupManifest(payload)
  const legacy = { ...payload }; delete legacy.version
  const parsed = parseBackup(JSON.stringify(legacy))
  assert.equal((await verifyBackupManifest(parsed)).verified, true)
})

test('损坏截断：拒绝且不产生可恢复载荷', () => {
  const good = JSON.stringify(makeBackupEnvelope('full', { 'ai-home.messages': '{}' }))
  assert.throws(() => parseBackup(good.slice(0, good.length - 20)), /JSON/)
  assert.throws(() => parseBackup(''), /JSON/)
  assert.throws(() => parseBackup(JSON.stringify({ app: 'qijian', kind: 'full', version: 1, data: null })), /内容为空/)
})

test('束形态：无版本束归一、未来束不可恢复、分类往返无损', async () => {
  const full = makeBackupEnvelope('full', {
    'ai-home.messages': '{"a":[{"id":"m1","text":"你好"}]}',
    'ai-home.local.memoryRecords': '[{"id":"r1","text":"记得"}]',
    'ai-home.vendors': '[]',
  })
  const bundleText = await buildBundle({ mode: 'weekly', categories: splitFullPayload(full) })
  const bundle = parseBundle(bundleText)
  assert.equal(bundle.version, 1)
  const legacyBundle = { ...bundle }; delete legacyBundle.version
  assert.equal(parseBundle(JSON.stringify(legacyBundle)).version, 1)
  assert.equal(parseBundle(JSON.stringify({ ...bundle, version: 2 })), null)
  assert.equal(parseBundle(JSON.stringify({ ...bundle, version: 'x' })), null)
  const merged = mergeCategoryPayloads(await decodeBundle(bundle))
  assert.equal(merged.data.local['ai-home.messages'], full.data.local['ai-home.messages'])
  assert.equal(merged.data.local['ai-home.local.memoryRecords'], full.data.local['ai-home.local.memoryRecords'])
})

test('3051记忆量级：束往返条数与内容不丢', async () => {
  const records = Array.from({ length: 3051 }, (_, i) => ({ id: 'r' + i, text: '记忆条目' + i + '，顾惟与晏未晞的日常片段，带时间与出处。', at: 1700000000000 + i }))
  const messages = { a: Array.from({ length: 2000 }, (_, i) => ({ id: 'm' + i, role: i % 2 ? 'assistant' : 'user', text: '第' + i + '条消息内容，模拟长聊。' })) }
  const full = makeBackupEnvelope('full', {
    'ai-home.messages': JSON.stringify(messages),
    'ai-home.local.memoryRecords': JSON.stringify(records),
  })
  const bundle = parseBundle(await buildBundle({ mode: 'weekly', categories: splitFullPayload(full) }))
  const merged = mergeCategoryPayloads(await decodeBundle(bundle))
  const restored = JSON.parse(merged.data.local['ai-home.local.memoryRecords'])
  assert.equal(restored.length, 3051)
  assert.equal(restored[0].id, 'r0'); assert.equal(restored[3050].id, 'r3050')
  assert.equal(JSON.parse(merged.data.local['ai-home.messages']).a.length, 2000)
})

test('P1回归：迁移不捏造data、local-only带清单不破校验、空data仍拒绝', async () => {
  assert.throws(() => parseBackup(JSON.stringify({ app: 'qijian', kind: 'full', data: null })), /内容为空/)
  assert.throws(() => parseBackup(JSON.stringify({ app: 'qijian', kind: 'full' })), /内容为空/)
  const payload = makeBackupEnvelope('chat', { 'ai-home.messages': '{}' })
  delete payload.data.server
  await attachBackupManifest(payload)
  const legacy = { ...payload }; delete legacy.version
  const parsed = parseBackup(JSON.stringify(legacy))
  assert.equal(Object.hasOwn(parsed.data, 'server'), false)
  assert.equal((await verifyBackupManifest(parsed)).verified, true)
})

test('P1回归：未来版本识别与轮换保护分类', async () => {
  const { backupFutureVersion } = await import('../src/backups.mjs')
  const { verifyCompleteBackupFile } = await import('../src/backupPlan.mjs')
  const futureBundle = JSON.stringify({ app: 'qijian', format: 'qijian-backup-bundle', version: 2, categories: {} })
  const futurePayload = JSON.stringify({ app: 'qijian', kind: 'full', version: 2, data: { local: {} } })
  assert.equal(backupFutureVersion(futureBundle), 2)
  assert.equal(backupFutureVersion(futurePayload), 2)
  assert.equal(backupFutureVersion('not json'), 0)
  const read = content => () => ({ ok: true, content })
  assert.equal(await verifyCompleteBackupFile('栖间-自动备份-每周-x.json', read(futureBundle)), 'unknown')
  assert.equal(await verifyCompleteBackupFile('栖间-自动备份-每周-x.json', read(futurePayload)), 'unknown')
  assert.equal(await verifyCompleteBackupFile('栖间-自动备份-每周-x.json', read('{"app":"qijian","kind":"full","version":1,"data":')), 'corrupt')
})
