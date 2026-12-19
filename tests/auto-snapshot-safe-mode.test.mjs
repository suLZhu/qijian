import test from 'node:test'
import assert from 'node:assert/strict'
import { attachBackupManifest, verifyBackupManifest, canonicalJson } from '../src/backupManifest.mjs'
import { dueSnapshotTiers, runAutoSnapshot, snapshotFileName, snapshotPrunePlan, snapshotTierFromName, readAutoSnapshotState, latestSnapshotTimes } from '../src/autoSnapshot.mjs'
import { savePreRestoreBackup } from '../src/backupService.mjs'
import { enterSafeMode, exitSafeMode, markBootOk, recordBootAttempt, recordCrash, lastCrash, safeModeState, loadErrorLog, recordError, clearErrorLog, formatErrorEntry, recordUserNotice } from '../src/safeMode.mjs'
import { makeBackupEnvelope, parseBackup } from '../src/backups.mjs'

function memoryStorage(seed = {}) {
  const map = new Map(Object.entries(seed))
  return {
    get length() { return map.size },
    key: i => [...map.keys()][i] ?? null,
    getItem: key => map.has(key) ? map.get(key) : null,
    setItem: (key, value) => map.set(key, String(value)),
    removeItem: key => map.delete(key),
  }
}

test('完整性清单：附带后校验通过，改动任一段拒绝，旧备份标 legacy', async () => {
  const payload = makeBackupEnvelope('full', { 'ai-home.conversations': '[]' }, {})
  payload.data.indexed = { attachments: [] }
  await attachBackupManifest(payload)
  assert.equal(payload.manifest.algorithm, 'sha256')
  assert.deepEqual(Object.keys(payload.manifest.sections).sort(), ['indexed', 'local', 'server'])
  assert.equal((await verifyBackupManifest(payload)).verified, true)
  const tampered = JSON.parse(JSON.stringify(payload))
  tampered.data.local['ai-home.conversations'] = '[{"id":"x"}]'
  await assert.rejects(() => verifyBackupManifest(tampered), /完整性校验失败/)
  const truncated = JSON.parse(JSON.stringify(payload))
  delete truncated.data.indexed
  await assert.rejects(() => verifyBackupManifest(truncated), /不一致/)
  assert.deepEqual(await verifyBackupManifest(makeBackupEnvelope('full', {}, {})), { verified: false, legacy: true })
  assert.equal(canonicalJson({ b: 1, a: [2, { d: 4, c: 3 }] }), canonicalJson({ a: [2, { c: 3, d: 4 }], b: 1 }))
})

test('自动快照三档到期与保留清理只动自己的文件', () => {
  const now = Date.UTC(2026, 11, 15)
  assert.deepEqual(dueSnapshotTiers({ enabled: true, last: {} }, now), ['recent', 'weekly', 'monthly'])
  assert.deepEqual(dueSnapshotTiers({ enabled: true, last: { recent: now - 1000, weekly: now - 8 * 864e5, monthly: now - 1000 } }, now), ['weekly'])
  assert.deepEqual(dueSnapshotTiers({ enabled: false, last: {} }, now), [])
  assert.equal(snapshotTierFromName(snapshotFileName('weekly', new Date(now))), 'weekly')
  assert.equal(snapshotTierFromName('栖间-整体-2026-12-15-120000.json'), '')
  const files = [
    ...[1, 2, 3, 4, 5].map(n => ({ name: '栖间-自动快照-recent-2026-12-1' + n + '-000000.json', modifiedAt: n })),
    { name: '栖间-整体-2026-12-15-120000.json', modifiedAt: 99 },
    { name: '栖间-整体-2026-12-15-120000-恢复前保险-x.json', modifiedAt: 98 },
  ]
  assert.deepEqual(snapshotPrunePlan(files), [
    '栖间-自动快照-recent-2026-12-12-000000.json',
    '栖间-自动快照-recent-2026-12-11-000000.json',
  ])
})

test('自动快照运行：到期存三档读回校验，未到期跳过，失败不记时间', async () => {
  const storage = memoryStorage()
  const store = new Map()
  const payload = await attachBackupManifest(makeBackupEnvelope('full', { 'ai-home.x': '1' }, {}))
  const deps = {
    people: ['a'], storage, now: Date.UTC(2026, 11, 15, 12),
    available: () => true,
    list: () => [...store.keys()].map((name, i) => ({ name, modifiedAt: i })),
    save: (name, content) => { store.set(name, content); return { ok: true, name } },
    read: name => ({ ok: true, content: store.get(name) }),
    remove: name => store.delete(name),
    build: async () => payload,
  }
  const first = await runAutoSnapshot(deps)
  assert.equal(first.saved.length, 3)
  assert.equal(readAutoSnapshotState(storage).last.recent, deps.now)
  const second = await runAutoSnapshot({ ...deps, now: deps.now + 3600e3 })
  assert.equal(second.skipped, 'not-due')
  store.clear()
  const failing = await runAutoSnapshot({
    ...deps, storage: memoryStorage(), now: deps.now,
    save: () => ({ ok: false, error: '磁盘满' }),
  })
  assert.equal(failing.saved.length, 0)
  assert.equal(failing.errors.length, 3)
})

test('恢复前保险：写入读回校验，写失败抛错中止恢复', async () => {
  const payload = await attachBackupManifest(makeBackupEnvelope('full', {}, {}))
  const store = new Map()
  const name = await savePreRestoreBackup(['a'], {
    available: () => true,
    build: async () => payload,
    save: (n, content) => { store.set(n, content); return { ok: true, name: n } },
    read: n => ({ ok: true, content: store.get(n) }),
  })
  assert.match(name, /恢复前保险/)
  assert.equal(parseBackup(store.get(name)).kind, 'full')
  await assert.rejects(() => savePreRestoreBackup(['a'], {
    available: () => true,
    build: async () => payload,
    save: () => ({ ok: false, error: '磁盘满' }),
    read: () => null,
  }), /已取消恢复/)
  await assert.rejects(() => savePreRestoreBackup(['a'], { available: () => false }), /已取消恢复/)
})

test('安全模式：连崩三次触发，正常挂载清零，进出与崩溃记录', () => {
  const storage = memoryStorage()
  const now = Date.now()
  assert.equal(recordBootAttempt(storage, now).crashLoop, false)
  assert.equal(recordBootAttempt(storage, now + 1000).crashLoop, false)
  assert.equal(recordBootAttempt(storage, now + 2000).crashLoop, true)
  markBootOk(storage)
  assert.equal(recordBootAttempt(storage, now + 3000).attempts, 1)
  enterSafeMode(storage, '连崩')
  assert.deepEqual(safeModeState(storage).active, true)
  assert.equal(safeModeState(storage).reason, '连崩')
  exitSafeMode(storage)
  assert.equal(safeModeState(storage).active, false)
  recordCrash(storage, new Error('boom'))
  assert.equal(lastCrash(storage).message, 'boom')
})


test('自动快照状态丢失时认已有文件，不在同一天三档重存，未到期也不清理旧份', async () => {
  const now = new Date(2026, 11, 15, 19, 10).getTime()
  const store = new Map()
  for (const tier of ['recent', 'weekly', 'monthly']) {
    for (const time of ['162833', '172229', '172303', '172723']) {
      store.set('栖间-自动快照-' + tier + '-2026-12-15-' + time + '.json', '{}')
    }
  }
  assert.equal(latestSnapshotTimes([...store.keys()].map(name => ({ name }))).recent,
    new Date(2026, 11, 15, 17, 27, 23).getTime())
  const result = await runAutoSnapshot({
    people: ['a'], storage: memoryStorage(), now,
    available: () => true,
    list: () => [...store.keys()].map(name => ({ name, modifiedAt: 0 })),
    save: () => { throw new Error('不应重存') },
    read: () => null,
    remove: name => store.delete(name),
    build: async () => { throw new Error('不应构建备份') },
  })
  assert.equal(result.skipped, 'not-due')
  assert.equal(result.saved.length, 0)
  // 新份校验通过前不删旧份：未到期没有新份，超额旧份也先留着，
  // 等下一次到期存成功并回读校验通过后才轮换。
  assert.equal(result.pruned.length, 0)
  assert.equal(store.size, 12)
})

test('31 报错日志：统一记录、重复合并、重启可读、可清空', () => {
  const data = new Map()
  const storage = {
    getItem: k => data.get(k) ?? null,
    setItem: (k, v) => data.set(k, String(v)),
    removeItem: k => data.delete(k),
  }
  const now = Date.now()
  recordCrash(storage, new Error('boom-1'), now, { source: 'window.onerror', page: '/#chat' })
  recordError(storage, new Error('boom-1'), { source: 'unhandledrejection', now: now + 1000 })
  recordError(storage, new Error('boom-2'), { source: 'unhandledrejection', page: '/#settings', now: now + 2000 })
  const log = loadErrorLog(storage)
  assert.equal(log.length, 2, '同错 1 分钟内合并')
  assert.equal(log[0].message, 'boom-2')
  assert.equal(log[1].count, 2)
  assert.equal(log[1].source, 'window.onerror')
  assert.match(formatErrorEntry(log[1]), /boom-1/)
  assert.match(formatErrorEntry(log[1]), /页面：\/#chat/)
  // 上限 30 条
  for (let i = 0; i < 40; i++) recordError(storage, new Error('e' + i), { now: now + 100000 + i * 61000 })
  assert.equal(loadErrorLog(storage).length, 30)
  clearErrorLog(storage)
  assert.equal(loadErrorLog(storage).length, 0)
})

test('35 用户可见提示统一进应用报错记录', () => {
  const data = new Map()
  globalThis.localStorage = {
    getItem: k => data.get(k) ?? null,
    setItem: (k, v) => data.set(k, String(v)),
    removeItem: k => data.delete(k),
  }
  try {
    recordUserNotice('今天没备份成功，上一份有效备份还在。', '提示弹窗 · 备份提醒')
    recordUserNotice('没能复制，请重试', '短暂提示 · 复制')
    recordUserNotice('', '短暂提示 · 空')
    const log = loadErrorLog(globalThis.localStorage)
    assert.equal(log.length, 2)
    assert.equal(log[0].source, '短暂提示 · 复制')
    assert.equal(log[1].source, '提示弹窗 · 备份提醒')
    assert.match(log[1].message, /备份/)
  } finally { delete globalThis.localStorage }
})
