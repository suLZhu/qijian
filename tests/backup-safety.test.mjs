import { afterEach as afterTestPage } from 'node:test'
import { clearRestoreCommittedForTests as simulatePageReload } from '../src/restoreWriteGate.mjs'
afterTestPage(simulatePageReload)
// 备份安全回归：新份写入→回读校验通过前不删旧恢复点；失败留旧份并
// 报明原因；成功后才轮换；每日增量不冒充完整恢复；诊断数据不进备份。
// 用临时目录真文件 + 假数据，恢复走 decode→merge→executeBackupRestore
// 真写进假 storage 后断言内容，不只看文件/索引存在。
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, readdir, rm, stat, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  backupFailureNotice, backupTextUnconfirmed, bundleFileName, bundleRestoreLabel, decodeBundle, mergeCategoryPayloads,
  buildBundle, parseBundle, readBackupPlanState, retentionPrunePlan, runBackupPlan, saveVerifiedBackupFile, splitFullPayload,
  verifiedCompleteBackups,
} from '../src/backupPlan.mjs'
import { runAutoSnapshot } from '../src/autoSnapshot.mjs'
import { collectBackupLocal, localKeysForRestore, makeBackupEnvelope, parseBackup } from '../src/backups.mjs'
import { attachBackupManifest } from '../src/backupManifest.mjs'
import { executeBackupRestore as restoreInPage } from '../src/backupRestore.mjs'
// Each fake restore here models a separate device/page; successful restore reloads it.
async function executeBackupRestore(options){const result=await restoreInPage(options);simulatePageReload();return result}
import { listBackupFiles, listBackupFilesStrict } from '../src/nativeSystem.mjs'


const DAY = 864e5
function memoryStorage(seed = {}) {
  const map = new Map(Object.entries(seed))
  return {
    map,
    get length() { return map.size },
    key: i => [...map.keys()][i] ?? null,
    getItem: key => map.has(key) ? map.get(key) : null,
    setItem: (key, value) => map.set(key, String(value)),
    removeItem: key => map.delete(key),
  }
}
function payloadFixture(marker) {
  const payload = makeBackupEnvelope('full', {
    'ai-home.conversations': JSON.stringify({ a: [{ id: 'c-' + marker, messages: [] }] }),
    'ai-home.messages': JSON.stringify({ ['c-' + marker]: [{ role: 'user', content: '聊天-' + marker }] }),
    'ai-home.local.memoryRecords': JSON.stringify([{ id: 'm-' + marker, text: '记忆-' + marker }]),
    'ai-home.vendors': JSON.stringify([{ id: 'v-' + marker }]),
    'ai-home.worldEntries': JSON.stringify([{ id: 'w-' + marker }]),
  }, {})
  payload.data.storageMode = 'local'
  return payload
}

// 临时目录版原生桥：save/read/remove/list 都是真文件。
async function tempBridge(t) {
  const dir = await mkdtemp(join(tmpdir(), 'qijian-backup-safety-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const bridge = {
    dir,
    available: () => true,
    list: () => bridge.names().map(name => ({ name, size: bridge.size(name), modifiedAt: bridge.mtime(name) })),
    names: () => bridge._names || [],
    _names: [],
    _meta: new Map(),
    size: name => bridge._meta.get(name)?.size || 0,
    mtime: name => bridge._meta.get(name)?.modifiedAt || 0,
    async refresh() {
      bridge._names = await readdir(dir)
      for (const name of bridge._names) {
        const info = await stat(join(dir, name))
        bridge._meta.set(name, { size: info.size, modifiedAt: info.mtimeMs })
      }
    },
    async setMtime(name, ms) {
      await utimes(join(dir, name), new Date(ms), new Date(ms))
      await bridge.refresh()
    },
    save(name, content) {
      // 同步接口形状与原生桥一致；测试里用已刷新的内存镜像 + 落盘队列。
      bridge._contents.set(name, content)
      if (!bridge._names.includes(name)) bridge._names.push(name)
      bridge._meta.set(name, { size: Buffer.byteLength(content), modifiedAt: bridge._now || Date.now() })
      bridge._writes.push(writeFile(join(dir, name), content))
      return { ok: true, name }
    },
    read(name) {
      return bridge._contents.has(name) ? { ok: true, content: bridge._contents.get(name) } : { ok: false, error: '找不到备份文件' }
    },
    remove(name) {
      const existed = bridge._contents.delete(name)
      bridge._names = bridge._names.filter(item => item !== name)
      bridge._meta.delete(name)
      bridge._writes.push(rm(join(dir, name), { force: true }))
      return existed
    },
    _contents: new Map(),
    _writes: [],
    _now: 0,
    async seed(name, content, modifiedAt) {
      bridge._contents.set(name, content)
      if (!bridge._names.includes(name)) bridge._names.push(name)
      bridge._meta.set(name, { size: Buffer.byteLength(content), modifiedAt })
      await writeFile(join(dir, name), content)
      await utimes(join(dir, name), new Date(modifiedAt), new Date(modifiedAt))
    },
    async flush() { await Promise.all(bridge._writes.splice(0)) },
    async diskNames() { await bridge.flush(); return (await readdir(dir)).sort() },
    async diskContent(name) { await bridge.flush(); return readFile(join(dir, name), 'utf8') },
  }
  return bridge
}

// 真恢复一份束文件到假 storage，返回恢复后的 storage。
async function restoreBundleContent(content) {
  const bundle = parseBundle(content)
  assert.ok(bundle, '束文件可解析')
  const merged = mergeCategoryPayloads(await decodeBundle(bundle))
  const local = localKeysForRestore(merged, 'full')
  const storage = memoryStorage({
    'ai-home.conversations': '{"a":[{"id":"current","messages":[]}]}',
    'ai-home.local.memoryRecords': '[{"id":"current-memory"}]',
  })
  await executeBackupRestore({
    storage, local,
    applyIndexed: async () => async () => {},
    syncServer: async () => {},
  })
  return { storage, bundle, merged }
}
function assertRestoredMarker(storage, marker) {
  assert.equal(storage.getItem('ai-home.conversations'), JSON.stringify({ a: [{ id: 'c-' + marker, messages: [] }] }))
  assert.match(storage.getItem('ai-home.messages'), new RegExp('聊天-' + marker))
  assert.match(storage.getItem('ai-home.local.memoryRecords'), new RegExp('记忆-' + marker))
}

test('新备份写入失败（空间不足）：超龄旧恢复点不被先删，仍能真恢复，原因明示', async t => {
  const bridge = await tempBridge(t)
  const storage = memoryStorage()
  const t0 = Date.parse('2026-11-01T09:00:00')
  bridge._now = t0
  const deps = { people: ['a'], storage, ...bridge, build: async () => payloadFixture('old') }
  const weekly = await runBackupPlan({ ...deps, now: t0 })
  const oldName = weekly.saved[0]
  // 40 天后回来：旧每周已超 28 天保留期，旧实现会先清理再写新份。
  const t1 = t0 + 40 * DAY
  bridge._meta.get(oldName).modifiedAt = t0
  bridge._now = t1
  const failingSave = (name, content) => {
    bridge.save(name, content.slice(0, 32)) // 模拟写一半没空间留残文件
    return { ok: false, error: 'No space left on device（空间不足）' }
  }
  await assert.rejects(
    () => runBackupPlan({ ...deps, now: t1, save: failingSave, build: async () => payloadFixture('new') }),
    /空间不足.*旧恢复点已保留/,
  )
  // 旧份还在、残文件被清、状态基线没被失败推进、失败原因已记录。
  assert.deepEqual(await bridge.diskNames(), [oldName])
  const state = readBackupPlanState(storage)
  assert.equal(state.lastWeeklyAt, t0)
  assert.match(state.lastError.message, /空间不足/)
  const { storage: restored } = await restoreBundleContent(await bridge.diskContent(oldName))
  assertRestoredMarker(restored, 'old')
})

test('新备份回读校验失败：残文件清除，旧恢复点仍能真恢复', async t => {
  const bridge = await tempBridge(t)
  const storage = memoryStorage()
  const t0 = Date.parse('2026-11-01T09:00:00')
  bridge._now = t0
  const deps = { people: ['a'], storage, ...bridge, build: async () => payloadFixture('old') }
  const oldName = (await runBackupPlan({ ...deps, now: t0 })).saved[0]
  const t1 = t0 + 40 * DAY
  bridge._meta.get(oldName).modifiedAt = t0
  bridge._now = t1
  const truncatingSave = (name, content) => bridge.save(name, content.slice(0, Math.floor(content.length / 2)))
  await assert.rejects(
    () => runBackupPlan({ ...deps, now: t1, save: truncatingSave, build: async () => payloadFixture('new') }),
    /读回校验失败.*旧恢复点已保留/,
  )
  assert.deepEqual(await bridge.diskNames(), [oldName])
  assert.equal(readBackupPlanState(storage).lastWeeklyAt, t0)
  const { storage: restored } = await restoreBundleContent(await bridge.diskContent(oldName))
  assertRestoredMarker(restored, 'old')
})

test('新备份成功并回读通过后才轮换：超龄旧份这时才删，新份真恢复', async t => {
  const bridge = await tempBridge(t)
  const storage = memoryStorage()
  const t0 = Date.parse('2026-11-01T09:00:00')
  bridge._now = t0
  const deps = { people: ['a'], storage, ...bridge, build: async () => payloadFixture('old') }
  const oldName = (await runBackupPlan({ ...deps, now: t0 })).saved[0]
  const staleDaily = '栖间-自动备份-每日-2026-11-02-090000.json'
  await bridge.seed(staleDaily, '{"stale":true}', t0 + DAY)
  const t1 = t0 + 40 * DAY
  bridge._meta.get(oldName).modifiedAt = t0
  bridge._now = t1
  const result = await runBackupPlan({ ...deps, now: t1, build: async () => payloadFixture('new') })
  assert.equal(result.mode, 'weekly')
  assert.deepEqual(result.pruned.sort(), [oldName, staleDaily].sort())
  assert.deepEqual(await bridge.diskNames(), result.saved)
  assert.equal(readBackupPlanState(storage).lastError, null)
  const { storage: restored } = await restoreBundleContent(await bridge.diskContent(result.saved[0]))
  assertRestoredMarker(restored, 'new')
})

test('每日增量成功不删最后一份完整恢复点，且只恢复本次变化', async t => {
  const bridge = await tempBridge(t)
  const storage = memoryStorage()
  const t0 = Date.parse('2026-11-01T09:00:00')
  bridge._now = t0
  const deps = { people: ['a'], storage, ...bridge, build: async () => payloadFixture('old') }
  const weeklyName = (await runBackupPlan({ ...deps, now: t0 })).saved[0]
  // 每周文件已超龄，但状态记着最近存过每周 → 今天跑每日增量。
  const t1 = t0 + 40 * DAY
  bridge._meta.get(weeklyName).modifiedAt = t0
  const state = readBackupPlanState(storage)
  state.lastWeeklyAt = t1 - DAY
  state.lastDailyDate = '2026-12-10'
  storage.setItem('qijian.backupPlan.v1', JSON.stringify(state))
  bridge._now = t1
  const changed = payloadFixture('old')
  changed.data.local['ai-home.local.memoryRecords'] = JSON.stringify([{ id: 'm-new', text: '记忆-new' }])
  const daily = await runBackupPlan({ ...deps, now: t1, build: async () => changed })
  assert.equal(daily.mode, 'daily')
  assert.deepEqual(daily.categories, ['memory'])
  // 唯一完整恢复点（超龄每周）被保护，没有被每日增量的轮换删掉。
  assert.ok((await bridge.diskNames()).includes(weeklyName))
  assert.ok(!daily.pruned.includes(weeklyName))
  // 每日束只有变化分类：标签是「恢复本次变化」，恢复后聊天不被覆盖。
  const dailyContent = await bridge.diskContent(daily.saved[0])
  assert.equal(bundleRestoreLabel(parseBundle(dailyContent).categories), '恢复本次变化')
  const { storage: restored, merged } = await restoreBundleContent(dailyContent)
  assert.equal(merged.data.local['ai-home.conversations'], undefined)
  assert.match(restored.getItem('ai-home.local.memoryRecords'), /记忆-new/)
  assert.equal(restored.getItem('ai-home.conversations'), '{"a":[{"id":"current","messages":[]}]}')
  // 每周束四类齐全，标签才是「全部」，且仍能真恢复整份。
  const weeklyContent = await bridge.diskContent(weeklyName)
  assert.equal(bundleRestoreLabel(parseBundle(weeklyContent).categories), '全部')
  assertRestoredMarker((await restoreBundleContent(weeklyContent)).storage, 'old')
})

test('同名不覆盖：已有恢复点同名时新份改名保存，旧内容原样', async t => {
  const bridge = await tempBridge(t)
  const storage = memoryStorage()
  const now = Date.parse('2026-12-16T09:00:00')
  bridge._now = now
  const takenName = bundleFileName('weekly', new Date(now))
  await bridge.seed(takenName, 'OLD-VERIFIED-CONTENT', now - DAY)
  const result = await runBackupPlan({
    people: ['a'], storage, ...bridge, now, forceMode: 'weekly',
    build: async () => payloadFixture('new'),
  })
  assert.notEqual(result.saved[0], takenName)
  assert.equal(await bridge.diskContent(takenName), 'OLD-VERIFIED-CONTENT')
  assertRestoredMarker((await restoreBundleContent(await bridge.diskContent(result.saved[0]))).storage, 'new')
})

test('保留清理 protect：超龄+超上限也不删受保护的恢复点', () => {
  const now = Date.parse('2026-12-16T09:00:00')
  const files = [
    { name: '栖间-自动备份-每周-2026-10-01-090000.json', modifiedAt: now - 76 * DAY, size: 900 },
    { name: '栖间-自动备份-每日-2026-12-15-090000.json', modifiedAt: now - DAY, size: 900 },
  ]
  const plan = retentionPrunePlan(files, { now, maxTotalBytes: 500, protect: [files[0].name] })
  assert.deepEqual(plan, [files[1].name])
})

test('自动快照失败不清理超额旧份，成功后才轮换到保留份数', async t => {
  const bridge = await tempBridge(t)
  const now = Date.parse('2026-12-16T09:00:00')
  bridge._now = now
  const oldPayload = await attachBackupManifest(payloadFixture('old'))
  const oldNames = []
  for (let i = 0; i < 5; i++) {
    const name = '栖间-自动快照-recent-2026-12-1' + i + '-090000.json'
    oldNames.push(name)
    await bridge.seed(name, JSON.stringify(oldPayload), now - (5 - i) * DAY)
  }
  const storage = memoryStorage({
    'qijian.autoSnapshot.v1': JSON.stringify({ enabled: true, last: { recent: now - 2 * DAY, weekly: now, monthly: now } }),
  })
  const deps = { people: ['a'], storage, now, ...bridge, build: async () => payloadFixture('new') }
  const failed = await runAutoSnapshot({ ...deps, save: () => ({ ok: false, error: '空间不足' }) })
  assert.equal(failed.saved.length, 0)
  assert.equal(failed.pruned.length, 0)
  assert.match(failed.errors[0].error, /空间不足.*旧快照已保留/)
  assert.deepEqual(await bridge.diskNames(), oldNames.slice().sort())
  // 旧份仍能真恢复出内容。
  const restoredOld = memoryStorage()
  await executeBackupRestore({
    storage: restoredOld,
    local: localKeysForRestore(parseBackup(await bridge.diskContent(oldNames[4])), 'full'),
    applyIndexed: async () => async () => {}, syncServer: async () => {},
  })
  assertRestoredMarker(restoredOld, 'old')
  // 成功并回读校验后才轮换：recent 只留 3 份且含新份。
  const ok = await runAutoSnapshot(deps)
  assert.equal(ok.saved.length, 1)
  const names = await bridge.diskNames()
  assert.equal(names.length, 3)
  assert.ok(names.includes(ok.saved[0]))
  const restoredNew = memoryStorage()
  await executeBackupRestore({
    storage: restoredNew,
    local: localKeysForRestore(parseBackup(await bridge.diskContent(ok.saved[0])), 'full'),
    applyIndexed: async () => async () => {}, syncServer: async () => {},
  })
  assertRestoredMarker(restoredNew, 'new')
})

test('诊断原始查询与片段不进常规备份，正常聊天记忆不受影响', () => {
  const storage = memoryStorage({
    'ai-home.conversations': '{"a":[{"id":"c1","messages":[]}]}',
    'ai-home.messages': '{"c1":[{"role":"user","content":"你好"}]}',
    'ai-home.local.memoryRecords': '[{"id":"m1","text":"正常记忆"}]',
    'ai-home.memoryDebug.v1.assistant-a': JSON.stringify([{ query: '原始查询', layers: [{ name: '召回', text: '记忆片段' }] }]),
    'ai-home.requestDiag.v1': '[{"messages":[{"content":"原始请求"}]}]',
    'ai-home.toolDebug.v1': '[{"raw":"工具原始返回"}]',
    'ai-home.genDebug.v1': '[{"stage":"x"}]',
    'ai-home.bootDiag': '1',
  })
  const full = collectBackupLocal(storage, 'full')
  for (const key of Object.keys(full)) assert.ok(!/memoryDebug|requestDiag|toolDebug|genDebug|bootDiag/.test(key), key)
  assert.equal(full['ai-home.conversations'], '{"a":[{"id":"c1","messages":[]}]}')
  assert.match(full['ai-home.local.memoryRecords'], /正常记忆/)
  assert.deepEqual(Object.keys(collectBackupLocal(storage, 'memory')), ['ai-home.local.memoryRecords'])
  // 上游 payload 混入诊断键时，分类切分也剥掉；老备份恢复同样不带回。
  const payload = payloadFixture('x')
  payload.data.local['ai-home.memoryDebug.v1.assistant-a'] = '[{"query":"原始查询"}]'
  payload.data.local['ai-home.requestDiag.v1'] = '[]'
  const split = splitFullPayload(payload)
  for (const category of Object.values(split)) {
    for (const key of Object.keys(category.data.local)) assert.ok(!/memoryDebug|requestDiag/.test(key), key)
  }
  assert.ok(split.chat.data.local['ai-home.conversations'])
  assert.ok(split.memory.data.local['ai-home.local.memoryRecords'])
  const restoredKeys = localKeysForRestore(payload, 'full')
  assert.equal(restoredKeys['ai-home.memoryDebug.v1.assistant-a'], undefined)
  assert.equal(restoredKeys['ai-home.requestDiag.v1'], undefined)
  assert.ok(restoredKeys['ai-home.conversations'])
})

test('备份中心每日行文案：恢复本次变化，不冒充完整恢复（静态）', async () => {
  const source = await readFile(new URL('../src/BackupCenter.tsx', import.meta.url), 'utf8')
  assert.match(source, /恢复本次变化（仅本行有变化的分类，其他保持现状）/)
  assert.match(source, /不是完整恢复/)
  assert.match(source, /bundleRestoreLabel\(entry\.categories\)/)
  assert.ok(!source.includes("label: '全部（本行分类）'"))
  assert.ok(!source.includes("label: '全部（束内分类）'"))
})

// ── 手动备份保护（2026-12-19 拍板）：异名写入 + 回读校验，失败不动旧份 ──
async function restoreManualContent(content) {
  const payload = parseBackup(content)
  const storage = memoryStorage({ 'ai-home.conversations': '{"a":[{"id":"current","messages":[]}]}' })
  await executeBackupRestore({
    storage, local: localKeysForRestore(payload, 'full'),
    applyIndexed: async () => async () => {}, syncServer: async () => {},
  })
  return storage
}
const manualDeps = bridge => ({
  list: bridge.list, save: bridge.save, read: bridge.read, remove: bridge.remove,
  validate: text => { parseBackup(text) },
})

test('手动分项同秒连点两次：异名写入不覆盖，两份都能真恢复', async t => {
  const bridge = await tempBridge(t)
  const name = '栖间-整体-2026-12-19-091200.json'
  const first = await saveVerifiedBackupFile({ ...manualDeps(bridge), name, content: JSON.stringify(payloadFixture('one')) })
  const second = await saveVerifiedBackupFile({ ...manualDeps(bridge), name, content: JSON.stringify(payloadFixture('two')) })
  assert.equal(first, name)
  assert.notEqual(second, name)
  assertRestoredMarker(await restoreManualContent(await bridge.diskContent(first)), 'one')
  assertRestoredMarker(await restoreManualContent(await bridge.diskContent(second)), 'two')
})

test('手动备份写一半失败/回读截断：旧份仍真恢复，残文件清掉', async t => {
  const bridge = await tempBridge(t)
  const name = '栖间-记忆-2026-12-19-091200.json'
  const old = await saveVerifiedBackupFile({ ...manualDeps(bridge), name, content: JSON.stringify(payloadFixture('old')) })
  const halfSave = (n, content) => { bridge.save(n, content.slice(0, 24)); return { ok: false, error: '空间不足' } }
  await assert.rejects(
    saveVerifiedBackupFile({ ...manualDeps(bridge), save: halfSave, name, content: JSON.stringify(payloadFixture('new')) }),
    /空间不足；旧备份未动/)
  const truncRead = n => { const r = bridge.read(n); return r.ok ? { ok: true, content: r.content.slice(0, 24) } : r }
  await assert.rejects(
    saveVerifiedBackupFile({ ...manualDeps(bridge), read: truncRead, name, content: JSON.stringify(payloadFixture('new')) }),
    /读回校验失败；旧备份未动/)
  assert.deepEqual(await bridge.diskNames(), [old])
  assertRestoredMarker(await restoreManualContent(await bridge.diskContent(old)), 'old')
})

// ── 自动备份失败提醒：当天一次、重试不刷屏、无旧份明说、次日可再提醒 ──
test('自动备份失败提醒去重与文案', async t => {
  const bridge = await tempBridge(t)
  const storage = memoryStorage()
  const t0 = Date.parse('2026-12-19T09:00:00')
  bridge._now = t0
  const failSave = () => ({ ok: false, error: '空间不足' })
  const deps = { people: ['a'], storage, ...bridge, build: async () => payloadFixture('x') }
  // 无有效旧份：明确说没有。
  const first = await runBackupPlan({ ...deps, save: failSave, now: t0 }).catch(e => e)
  assert.equal(first.notice, '今天没备份成功，而且现在没有一份确认能恢复的旧备份。')
  // 同日重试失败：不再提醒。
  const retry = await runBackupPlan({ ...deps, save: failSave, now: t0 + 3600e3 }).catch(e => e)
  assert.equal(retry.notice, undefined)
  assert.equal(readBackupPlanState(storage).failureNotifiedDate, '2026-12-19')
  // 次日失败：可再提醒。
  const nextDay = await runBackupPlan({ ...deps, save: failSave, now: t0 + DAY }).catch(e => e)
  assert.equal(nextDay.notice, '今天没备份成功，而且现在没有一份确认能恢复的旧备份。')
  // 成功后不提醒且清错误。
  const ok = await runBackupPlan({ ...deps, now: t0 + DAY + 3600e3 })
  assert.equal(ok.saved.length, 1)
  assert.equal(readBackupPlanState(storage).lastError, null)
  // 有有效旧份时文案。
  assert.equal(backupFailureNotice([{ name: ok.saved[0] }], [ok.saved[0]]), '今天没备份成功，上一份有效备份还在。')
  // 只有文件名、没回读验证过，不许说还在。
  assert.equal(backupFailureNotice([{ name: ok.saved[0] }]), '今天没备份成功，而且现在没有一份确认能恢复的旧备份。')
  assert.equal(backupFailureNotice([{ name: '栖间-自动备份-每日-2026-12-19-090000.json' }]),
    '今天没备份成功，而且现在没有一份确认能恢复的旧备份。')
})

// ── 咪咪复核 6ef1503 返工回归 ──
test('坏的更新全量不能挤掉旧的好全量：每日增量轮换只认验证过的恢复点', async t => {
  const bridge = await tempBridge(t)
  const storage = memoryStorage()
  const t0 = Date.parse('2026-11-01T09:00:00')
  bridge._now = t0
  const deps = { people: ['a'], storage, ...bridge, build: async () => payloadFixture('old') }
  const goodName = (await runBackupPlan({ ...deps, now: t0 })).saved[0]
  // 更新但损坏的全量（截断束），时间比好份新。
  const corruptName = '栖间-自动备份-每周-2026-11-08-090000.json'
  const goodContent = await bridge.diskContent(goodName)
  await bridge.seed(corruptName, goodContent.slice(0, Math.floor(goodContent.length / 2)), t0 + 7 * DAY)
  const t1 = t0 + 40 * DAY
  bridge._meta.get(goodName).modifiedAt = t0
  const state = readBackupPlanState(storage)
  state.lastWeeklyAt = t1 - DAY
  state.lastDailyDate = '2026-12-10'
  storage.setItem('qijian.backupPlan.v1', JSON.stringify(state))
  bridge._now = t1
  const changed = payloadFixture('old')
  changed.data.local['ai-home.local.memoryRecords'] = JSON.stringify([{ id: 'm-new', text: '记忆-new' }])
  const daily = await runBackupPlan({ ...deps, now: t1, build: async () => changed })
  assert.equal(daily.mode, 'daily')
  assert.ok(!daily.pruned.includes(goodName), '旧的好全量不能被轮换删掉')
  assert.ok((await bridge.diskNames()).includes(goodName))
  assertRestoredMarker((await restoreBundleContent(await bridge.diskContent(goodName))).storage, 'old')
  // 下一次备份失败：好份验证过，提醒才可以说「还在」。
  const failed = await runBackupPlan({
    ...deps, now: t1 + DAY, save: () => ({ ok: false, error: '空间不足' }),
    build: async () => payloadFixture('newer'),
  }).catch(e => e)
  assert.equal(failed.notice, '今天没备份成功，上一份有效备份还在。')
})

test('只有损坏全量时失败提醒不冒充能恢复', async t => {
  const bridge = await tempBridge(t)
  const storage = memoryStorage()
  const t0 = Date.parse('2026-12-19T09:00:00')
  bridge._now = t0
  await bridge.seed('栖间-自动备份-每周-2026-12-12-090000.json', '{"app":"qijian","format":"qijian-backup-bundle","categories":{}}', t0 - 7 * DAY)
  const failed = await runBackupPlan({
    people: ['a'], storage, ...bridge, now: t0,
    save: () => ({ ok: false, error: '空间不足' }), build: async () => payloadFixture('x'),
  }).catch(e => e)
  assert.equal(failed.notice, '今天没备份成功，而且现在没有一份确认能恢复的旧备份。')
})

test('列目录失败：手动与自动备份都中止写入，不走同名覆盖，旧文件原样', async t => {
  const bridge = await tempBridge(t)
  const name = '栖间-整体-2026-12-19-091200.json'
  const old = await saveVerifiedBackupFile({ ...manualDeps(bridge), name, content: JSON.stringify(payloadFixture('old')) })
  let saveCalls = 0
  const countingSave = (n, content) => { saveCalls++; return bridge.save(n, content) }
  for (const badList of [
    () => { throw new Error('MediaStore 查询失败') },
    () => ({ ok: false, error: 'MediaStore 查询失败', files: [] }),
    () => null,
  ]) {
    await assert.rejects(
      saveVerifiedBackupFile({ ...manualDeps(bridge), list: badList, save: countingSave, name, content: JSON.stringify(payloadFixture('new')) }),
      /无法确认备份目录.*中止写入.*未覆盖/)
  }
  assert.equal(saveCalls, 0, '目录不明时绝不能调用同名先删后写的 save')
  assert.deepEqual(await bridge.diskNames(), [old])
  assertRestoredMarker(await restoreManualContent(await bridge.diskContent(old)), 'old')
  // 自动备份同样：list 失败不写、不删，提醒文案不声称旧份能恢复。
  const storage = memoryStorage()
  const failed = await runBackupPlan({
    people: ['a'], storage, ...bridge, now: Date.parse('2026-12-19T10:00:00'),
    list: () => { throw new Error('MediaStore 查询失败') }, save: countingSave,
    build: async () => payloadFixture('new'),
  }).catch(e => e)
  assert.match(failed.message, /无法确认备份目录.*中止写入.*未覆盖/)
  assert.equal(failed.notice, '今天没备份成功，而且现在没有一份确认能恢复的旧备份。')
  assert.equal(saveCalls, 0)
  assert.deepEqual(await bridge.diskNames(), [old])
})

test('原生桥列目录失败与空目录可区分（strict 抛错，展示版仍回空）', () => {
  const previous = globalThis.AiHomeSystem
  try {
    globalThis.AiHomeSystem = {
      status: () => '{}',
      listBackups: () => JSON.stringify({ ok: false, error: 'MediaStore 查询失败', files: [] }),
    }
    assert.throws(() => listBackupFilesStrict(), /MediaStore 查询失败/)
    assert.deepEqual(listBackupFiles(), [])
    globalThis.AiHomeSystem.listBackups = () => JSON.stringify({ ok: true, files: [] })
    assert.deepEqual(listBackupFilesStrict(), [])
    globalThis.AiHomeSystem.listBackups = () => 'not-json'
    assert.throws(() => listBackupFilesStrict(), /无法确认备份目录/)
  } finally {
    if (previous === undefined) delete globalThis.AiHomeSystem
    else globalThis.AiHomeSystem = previous
  }
})

// ── 无清单旧备份（咪咪复核 0e91435 最小收尾）：保留手动恢复入口标
// 「未确认」，不作删其他全量或报「有效备份还在」的依据 ──
test('无清单旧全量不挤掉已验证全量：每日轮换两者都留、都能真恢复', async t => {
  const bridge = await tempBridge(t)
  const storage = memoryStorage()
  const t0 = Date.parse('2026-11-01T09:00:00')
  bridge._now = t0
  const deps = { people: ['a'], storage, ...bridge, build: async () => payloadFixture('good') }
  const goodName = (await runBackupPlan({ ...deps, now: t0 })).saved[0]
  // 更新的无清单旧全量（整份 payload、无 manifest），时间比已验证份新。
  const legacyName = '栖间-自动快照-weekly-2026-11-08-090000.json'
  await bridge.seed(legacyName, JSON.stringify(payloadFixture('legacy')), t0 + 7 * DAY)
  const scan = await verifiedCompleteBackups(bridge.list(), bridge.read)
  assert.deepEqual(scan.verified, [goodName], '无清单份不能挡住已验证份被认出来')
  assert.deepEqual(scan.unconfirmed, [legacyName])
  const t1 = t0 + 40 * DAY
  bridge._meta.get(goodName).modifiedAt = t0
  const state = readBackupPlanState(storage)
  state.lastWeeklyAt = t1 - DAY
  state.lastDailyDate = '2026-12-10'
  storage.setItem('qijian.backupPlan.v1', JSON.stringify(state))
  bridge._now = t1
  const changed = payloadFixture('good')
  changed.data.local['ai-home.local.memoryRecords'] = JSON.stringify([{ id: 'm-new', text: '记忆-new' }])
  const daily = await runBackupPlan({ ...deps, now: t1, build: async () => changed })
  assert.equal(daily.mode, 'daily')
  assert.ok(!daily.pruned.includes(goodName), '不能因无清单份把已验证全量轮换掉')
  assert.ok(!daily.pruned.includes(legacyName), '无清单旧份保留手动恢复入口，不被轮换删')
  assertRestoredMarker((await restoreBundleContent(await bridge.diskContent(goodName))).storage, 'good')
  assertRestoredMarker(await restoreManualContent(await bridge.diskContent(legacyName)), 'legacy')
})

test('只有无清单旧份时失败提醒不说「有效备份还在」', async t => {
  const bridge = await tempBridge(t)
  const storage = memoryStorage()
  const t0 = Date.parse('2026-12-19T09:00:00')
  bridge._now = t0
  await bridge.seed('栖间-自动快照-weekly-2026-12-12-090000.json', JSON.stringify(payloadFixture('legacy')), t0 - 7 * DAY)
  const failed = await runBackupPlan({
    people: ['a'], storage, ...bridge, now: t0,
    save: () => ({ ok: false, error: '空间不足' }), build: async () => payloadFixture('x'),
  }).catch(e => e)
  assert.equal(failed.notice, '今天没备份成功，而且现在没有一份确认能恢复的旧备份。')
})

test('无清单旧备份标「未确认」且手动恢复可走（真恢复）', async t => {
  const bridge = await tempBridge(t)
  const legacyText = JSON.stringify(payloadFixture('legacy'))
  const withManifest = JSON.stringify(await attachBackupManifest(payloadFixture('new')))
  assert.equal(backupTextUnconfirmed(legacyText), true)
  assert.equal(backupTextUnconfirmed(withManifest), false)
  assert.equal(backupTextUnconfirmed('not-json'), false)
  // 列表标注与恢复确认文案（静态），恢复入口保留。
  const source = await readFile(new URL('../src/BackupCenter.tsx', import.meta.url), 'utf8')
  assert.match(source, /未确认（无完整性清单）/)
  assert.match(source, /未确认（旧备份无完整性清单，未校验）/)
  assert.match(source, /backupTextUnconfirmed/)
  // 手动恢复真走通：无清单不等于拒绝恢复。
  const name = '栖间-整体-2026-11-01-090000.json'
  await bridge.seed(name, legacyText, Date.parse('2026-11-01T09:00:00'))
  assertRestoredMarker(await restoreManualContent(await bridge.diskContent(name)), 'legacy')
})

test('34 写入失败只腾过期每日增量重试，完整恢复点不动，失败报明大小与原因', async t => {
  const bridge = await tempBridge(t)
  const storage = memoryStorage()
  const t0 = Date.parse('2026-12-19T19:59:00')
  bridge._now = t0
  const weeklyName = '栖间-自动备份-每周-2026-12-12-090000.json'
  const expiredDaily = '栖间-自动备份-每日-2026-12-01-090000.json'
  const freshDaily = '栖间-自动备份-每日-2026-12-18-090000.json'
  // 已验证完整点必须是真束（scan77 P2 容量腾挪只认它取代的增量）：
  // 假内容 weekly 不算完整点，腾挪不会据此删增量。
  await bridge.seed(weeklyName, await buildBundle({ mode: 'weekly', categories: splitFullPayload(payloadFixture('old')) }), t0 - 7 * DAY)
  await bridge.seed(expiredDaily, 'daily-expired', t0 - 18 * DAY)
  await bridge.seed(freshDaily, 'daily-fresh', t0 - DAY)
  let attempts = 0
  const result = await runBackupPlan({
    people: ['a'], storage, ...bridge, now: t0, forceMode: 'weekly',
    save: (name, content) => (++attempts === 1 ? { ok: false, error: '空间不足' } : bridge.save(name, content)),
    build: async () => payloadFixture('retry'),
  })
  assert.equal(attempts, 2, '腾空间后重试一次')
  assert.equal(result.saved.length, 1)
  assert.ok(!bridge.names().includes(expiredDaily), '过期每日增量被腾掉')
  assert.ok(bridge.names().includes(weeklyName), '完整恢复点不动')
  assert.ok(bridge.names().includes(freshDaily), '未过期增量不动')
  // 一直失败时错误带新份大小/总量/上限与原生原因。
  const failed = await runBackupPlan({
    people: ['a'], storage, ...bridge, now: t0 + DAY, forceMode: 'weekly',
    save: () => ({ ok: false, error: '空间不足' }), build: async () => payloadFixture('y'),
  }).catch(e => e)
  assert.match(failed.message, /备份写入失败（新份约 .+，本机备份共 .+ \/ 上限 500\.0MB.*）：空间不足/)
  assert.ok(bridge.names().includes(weeklyName), '失败也不删完整恢复点')
})

test('恢复提交待刷新窗口：备份收集被拒，刷新后恢复', async () => {
  const { markRestoreCommittedAwaitingReload } = await import('../src/restoreWriteGate.mjs')
  const { buildBackupPayload } = await import('../src/backupService.mjs')
  const rows = new Map()
  const storage = { get length() { return rows.size }, key: i => [...rows.keys()][i] ?? null,
    getItem: k => rows.get(k) ?? null, setItem: (k, v) => rows.set(k, String(v)), removeItem: k => rows.delete(k) }
  markRestoreCommittedAwaitingReload()
  try {
    await assert.rejects(buildBackupPayload('full', ['a'], { storage, localMode: true,
      collectMemorySnapshot: async () => ({ memories: [], emotions: [], dreams: [] }),
      collectIndexed: async () => ({}), collectAlbum: async () => ({ rows: [], assets: [] }) }), /恢复已完成/)
  } finally { simulatePageReload() }
  const payload = await buildBackupPayload('full', ['a'], { storage, localMode: true,
    collectMemorySnapshot: async () => ({ memories: [], emotions: [], dreams: [] }),
    collectIndexed: async () => ({}), collectAlbum: async () => ({ rows: [], assets: [] }) })
  assert.equal(payload.kind, 'full')
})
