import test from 'node:test'
import assert from 'node:assert/strict'
import { attachBackupManifest, verifyBackupManifest, canonicalJson } from '../src/backupManifest.mjs'
import { snapshotTierFromName } from '../src/autoSnapshot.mjs'
import { readBackupPlanState } from '../src/backupPlan.mjs'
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

test('旧自动快照文件名与状态仍可解析（历史展示/旧开关）', () => {
  assert.equal(snapshotTierFromName('栖间-自动快照-weekly-2026-12-15-120000.json'), 'weekly')
  assert.equal(snapshotTierFromName('栖间-自动快照-recent-2026-12-15-120000.json'), 'recent')
  assert.equal(snapshotTierFromName('栖间-整体-2026-12-15-120000.json'), '')
  const storage = memoryStorage({ 'qijian.autoSnapshot.v1': JSON.stringify({ enabled: false, last: { recent: 123 } }) })
  assert.equal(readBackupPlanState(storage).enabled, false, '旧开关关着升级后仍关')
})

test('恢复前保险：写入读回校验，写失败抛错中止恢复', async () => {
  const payload = await attachBackupManifest(makeBackupEnvelope('full', { 'ai-home.conversations': '{}' }, {}))
  payload.data.slim = 1; payload.data.roster = { assistants: [] }; payload.data.albums = { rows: [], assets: [] }
  payload.data.dreaming = {}; payload.data.emotionStates = {}; payload.data.indexed = { attachments: [] }
  const store = new Map()
  const name = await savePreRestoreBackup(['a'], {
    available: () => true,
    build: async () => payload,
    list: () => [...store.keys()].map(name => ({ name, size: 1, modifiedAt: 1 })),
    pool: { list: () => [], ensureNomedia: () => ({ ok: true }), save: () => ({ ok: true }), read: () => ({ ok: false }), remove: () => true },
    save: (n, content) => { store.set(n, content); return { ok: true, name: n } },
    read: n => ({ ok: true, content: store.get(n) }),
  })
  assert.match(name, /恢复前保险/)
  assert.match(store.get(name), /"slim":1/)
  await assert.rejects(() => savePreRestoreBackup(['a'], {
    available: () => true,
    build: async () => payload,
    list: () => [],
    pool: { list: () => [], ensureNomedia: () => ({ ok: true }), save: () => ({ ok: true }), read: () => ({ ok: false }), remove: () => true },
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

test('局部表情包导入提示只留诊断，真正存储异常仍显示全局提示',async()=>{
  const {globalErrorNotice}=await import('../src/safeMode.mjs')
  assert.equal(globalErrorNotice({message:'已导入35张；部分GIF超限',source:'短暂提示 · 表情包'}),false)
  assert.equal(globalErrorNotice({message:'自动备份失败',source:'备份'}),true)
  assert.equal(globalErrorNotice({message:'断点失败',source:'unhandledrejection'}),true)
})
