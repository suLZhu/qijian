import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import {
  BACKUP_CHUNK_CHARS, BACKUP_LEGACY_MAX_CHARS,
  listBackupFilesStrict, readBackupFile, saveBackupFile,
} from '../src/nativeSystem.mjs'
import {
  backupFailureNotice, backupOccupancy, buildBundle, bytesToBase64,
  dynamicBackupTargetBytes, isCapacityFailure, parseBundle,
  retentionPrunePlan, runBackupPlan, splitFullPayload, verifiedCompleteBackups,
} from '../src/backupPlan.mjs'
import { makeBackupEnvelope } from '../src/backups.mjs'

const DAY = 86400000
const payload = () => makeBackupEnvelope('full',
  { 'ai-home.theme': '"paper"', 'ai-home.conversations': '{}' }, {})
const mem = (seed = {}) => {
  const m = new Map(Object.entries(seed))
  return { get length() { return m.size }, key: i => [...m.keys()][i],
    getItem: k => m.get(k) ?? null, setItem: (k, v) => m.set(k, String(v)),
    removeItem: k => m.delete(k) }
}

function withBridge(t, bridge) {
  const previous = globalThis.AiHomeSystem
  globalThis.AiHomeSystem = { status: () => '{}', ...bridge }
  t.after(() => {
    if (previous === undefined) delete globalThis.AiHomeSystem
    else globalThis.AiHomeSystem = previous
  })
}

// 模拟 Java 分块会话：pending 与正式文件分开，abort 删 pending，
// commit 才落正式名；同名 begin 碰撞不覆盖。
function chunkBridge({ failAtChunk = 0, throwAtChunk = 0 } = {}) {
  const disk = new Map(), pending = new Map(), calls = []
  let seq = 0
  const bridge = {
    disk, pending, calls,
    saveBackupBegin: (name, expected) => {
      calls.push(['begin', name, expected])
      if (disk.has(name)) return JSON.stringify({ ok: false, collision: true, cleanupHandled: true, errorCode: 'collision', error: '备份文件已存在，未覆盖：' + name })
      const id = 'w' + (++seq)
      pending.set(id, { name, chunks: [] })
      return JSON.stringify({ ok: true, id, name })
    },
    saveBackupChunk: (id, chunk) => {
      calls.push(['chunk', chunk.length])
      const session = pending.get(id)
      if (!session) return JSON.stringify({ ok: false, cleanupHandled: false, errorCode: 'session', error: '会话已失效' })
      if (throwAtChunk && session.chunks.length + 1 === throwAtChunk) throw new Error('bridge down')
      if (failAtChunk && session.chunks.length + 1 === failAtChunk) {
        pending.delete(id) // Java 块失败自清理 pending
        return JSON.stringify({ ok: false, cleanupHandled: true, errorCode: 'oom', error: 'OutOfMemoryError：chunk' })
      }
      session.chunks.push(chunk)
      return JSON.stringify({ ok: true, bytes: session.chunks.join('').length })
    },
    saveBackupCommit: id => {
      calls.push(['commit'])
      const session = pending.get(id)
      if (!session) return JSON.stringify({ ok: false, cleanupHandled: false, errorCode: 'session', error: '会话已失效' })
      pending.delete(id)
      disk.set(session.name, session.chunks.join(''))
      return JSON.stringify({ ok: true, name: session.name })
    },
    saveBackupAbort: id => {
      calls.push(['abort'])
      const had = pending.delete(id)
      return JSON.stringify(had
        ? { ok: true, cleanupHandled: true }
        : { ok: false, cleanupHandled: false, errorCode: 'session', alreadyGone: true, error: '会话已失效' })
    },
    listBackups: () => JSON.stringify({ ok: true,
      files: [...disk].map(([name, content]) => ({ name, size: content.length, modifiedAt: 1 })) }),
  }
  return bridge
}

test('分块写：单块≤512K、代理对不切坏、内容逐字一致', t => {
  const bridge = chunkBridge()
  withBridge(t, bridge)
  // emoji 正好跨在第一块边界上，另加生僻字与中文。
  const content = 'a'.repeat(BACKUP_CHUNK_CHARS - 1) + '😀' + '栖间备份𐍈'.repeat(2000) + 'b'.repeat(1000)
  const result = saveBackupFile('栖间-整体-测试.json', content)
  assert.equal(result.ok, true)
  assert.equal(bridge.disk.get('栖间-整体-测试.json'), content)
  const chunkLengths = bridge.calls.filter(c => c[0] === 'chunk').map(c => c[1])
  assert.ok(chunkLengths.length >= 2)
  assert.ok(chunkLengths.every(n => n <= BACKUP_CHUNK_CHARS), '单块不超上限')
  // 第一块退一字符避开高代理：长度 CHUNK-1，emoji 完整落在第二块。
  assert.equal(chunkLengths[0], BACKUP_CHUNK_CHARS - 1)
  assert.equal(bridge.calls[0][2], content.length, 'begin 带预期长度')
})

test('分块写 212MB 级：mock 只记块数与总长，不整串留存', t => {
  let chunks = 0, total = 0, maxChunk = 0, boundaryHash = 0
  withBridge(t, {
    saveBackupBegin: name => JSON.stringify({ ok: true, id: 'big', name }),
    saveBackupChunk: (id, chunk) => {
      chunks++; total += chunk.length; maxChunk = Math.max(maxChunk, chunk.length)
      boundaryHash = (boundaryHash * 31 + chunk.length + chunk.charCodeAt(0)) >>> 0
      return JSON.stringify({ ok: true, bytes: total })
    },
    saveBackupCommit: () => JSON.stringify({ ok: true, name: 'big.json', bytes: total }),
    saveBackupAbort: () => JSON.stringify({ ok: true, cleanupHandled: true }),
    listBackups: () => JSON.stringify({ ok: true, files: [] }),
  })
  const size = 212 * 1024 * 1024
  const result = saveBackupFile('big.json', 'x'.repeat(size))
  assert.equal(result.ok, true)
  assert.equal(total, size)
  assert.equal(chunks, Math.ceil(size / BACKUP_CHUNK_CHARS))
  assert.ok(maxChunk <= BACKUP_CHUNK_CHARS)
  assert.ok(boundaryHash !== 0)
})

test('第 N 块抛错：abort 清理、旧点完好、errorCode 透传、残留不当备份', t => {
  const bridge = chunkBridge({ failAtChunk: 3 })
  bridge.disk.set('栖间-自动备份-每周-旧.json', 'old-verified')
  withBridge(t, bridge)
  const result = saveBackupFile('栖间-自动备份-每周-新.json', 'x'.repeat(BACKUP_CHUNK_CHARS * 3))
  assert.equal(result.ok, false)
  assert.equal(result.errorCode, 'oom')
  assert.equal(result.cleanupHandled, true)
  assert.ok(bridge.calls.some(c => c[0] === 'abort'), '失败后调用 abort')
  assert.equal(bridge.pending.size, 0, 'pending 残文件已清')
  assert.deepEqual([...bridge.disk.keys()], ['栖间-自动备份-每周-旧.json'], '旧点完好、新份残留不在目录里')
  assert.deepEqual(listBackupFilesStrict().map(f => f.name), ['栖间-自动备份-每周-旧.json'])
})

test('块调用桥异常：abort 补清理，cleanupHandled 以 abort 为准', t => {
  const bridge = chunkBridge({ throwAtChunk: 2 })
  withBridge(t, bridge)
  const result = saveBackupFile('x.json', 'y'.repeat(BACKUP_CHUNK_CHARS + 10))
  assert.equal(result.ok, false)
  assert.equal(result.errorCode, 'bridge')
  assert.equal(result.cleanupHandled, true)
  assert.equal(bridge.pending.size, 0)
  assert.equal(bridge.disk.size, 0)
})

test('begin 碰撞：不发任何块、不覆盖旧文件', t => {
  const bridge = chunkBridge()
  bridge.disk.set('same.json', 'old')
  withBridge(t, bridge)
  const result = saveBackupFile('same.json', 'new-content')
  assert.equal(result.ok, false)
  assert.equal(result.collision, true)
  assert.equal(result.errorCode, 'collision')
  assert.equal(bridge.calls.filter(c => c[0] === 'chunk').length, 0)
  assert.equal(bridge.disk.get('same.json'), 'old')
})

test('旧桥无分块：小文件整串回退，大文件明确报错不硬塞', t => {
  let legacyCalls = 0
  withBridge(t, {
    saveBackup: (name, content) => { legacyCalls++; return JSON.stringify({ ok: true, name }) },
    listBackups: () => JSON.stringify({ ok: true, files: [] }),
  })
  assert.equal(saveBackupFile('small.json', '{}').ok, true)
  assert.equal(legacyCalls, 1)
  const big = saveBackupFile('big.json', 'x'.repeat(BACKUP_LEGACY_MAX_CHARS + 1))
  assert.equal(big.ok, false)
  assert.equal(big.errorCode, 'bridge_outdated')
  assert.equal(big.cleanupHandled, true, '没写任何文件')
  assert.equal(legacyCalls, 1, '大文件绝不整串过旧桥')
})

test('分块读：base64 任意字节界切分、UTF-8 流式解码逐字一致（数 MB）', t => {
  const content = ('栖间备份😀𐍈abc\n'.repeat(60000)) // 约 1.4M 字符、多字节
  const bytes = new TextEncoder().encode(content)
  let offset = 0
  const STEP = 100003 // 故意不对齐 UTF-8 边界
  withBridge(t, {
    readBackupBegin: name => JSON.stringify({ ok: true, id: 'r1', name }),
    readBackupChunk: () => {
      const slice = bytes.subarray(offset, Math.min(offset + STEP, bytes.length))
      offset += slice.length
      return JSON.stringify({ ok: true, data: Buffer.from(slice).toString('base64'),
        eof: offset >= bytes.length, bytes: offset })
    },
    readBackupEnd: () => JSON.stringify({ ok: true }),
    listBackups: () => JSON.stringify({ ok: true, files: [] }),
  })
  const read = readBackupFile('big.json')
  assert.equal(read.ok, true)
  assert.equal(read.content, content)
})

test('分块读中途失败：errorCode 透传且关会话；begin 失败区分 not_found', t => {
  let ended = 0, chunks = 0
  withBridge(t, {
    readBackupBegin: name => name === 'gone.json'
      ? JSON.stringify({ ok: false, cleanupHandled: true, errorCode: 'not_found', error: 'FileNotFoundException：找不到备份文件' })
      : JSON.stringify({ ok: true, id: 'r1', name }),
    readBackupChunk: () => (++chunks === 1
      ? JSON.stringify({ ok: true, data: Buffer.from('abc').toString('base64'), eof: false })
      : JSON.stringify({ ok: false, cleanupHandled: true, errorCode: 'oom', error: 'OutOfMemoryError' })),
    readBackupEnd: () => { ended++; return JSON.stringify({ ok: true }) },
    listBackups: () => JSON.stringify({ ok: true, files: [] }),
  })
  const gone = readBackupFile('gone.json')
  assert.equal(gone.ok, false)
  assert.equal(gone.errorCode, 'not_found')
  const failed = readBackupFile('big.json')
  assert.equal(failed.ok, false)
  assert.equal(failed.errorCode, 'oom')
  assert.equal(ended, 1, '失败后关读会话')
})

test('容量分类认结构化 errorCode，文案正则只作旧桥兜底', () => {
  assert.equal(isCapacityFailure({ errorCode: 'capacity', error: 'disk full xyz' }), true)
  assert.equal(isCapacityFailure({ errorCode: 'oom', error: '空间不足 OutOfMemoryError' }), false, 'OOM 不误触发腾挪')
  assert.equal(isCapacityFailure({ errorCode: 'io', error: 'ENOSPC' }), false)
  assert.equal(isCapacityFailure({ errorCode: 'collision', error: '容量' }), false)
  assert.equal(isCapacityFailure({ error: '空间不足' }), true, '旧桥无 errorCode 时文案兜底')
  assert.equal(isCapacityFailure({ error: 'bridge down' }), false)
  assert.equal(isCapacityFailure(null), false)
})

async function capacityFixture() {
  const t0 = Date.parse('2026-12-25T09:00:00+08:00')
  const files = new Map()
  const weeklyName = '栖间-自动备份-每周-2026-12-18-090000.json'
  const expiredDaily = '栖间-自动备份-每日-2026-12-01-090000.json'
  files.set(weeklyName, { content: await buildBundle({ mode: 'weekly', categories: splitFullPayload(payload()) }), modifiedAt: t0 - 7 * DAY })
  files.set(expiredDaily, { content: 'daily-expired', modifiedAt: t0 - 18 * DAY })
  const deps = {
    people: ['a'], storage: mem(), available: () => true, now: t0, forceMode: 'weekly',
    list: () => [...files].map(([name, f]) => ({ name, size: f.content.length, modifiedAt: f.modifiedAt })),
    read: name => files.has(name) ? { ok: true, content: files.get(name).content } : { ok: false, error: '找不到' },
    remove: name => files.delete(name),
    build: async () => payload(),
  }
  return { t0, files, weeklyName, expiredDaily, deps }
}

test('结构化 capacity 失败：只腾被已验证完整点取代的过期增量后重试', async () => {
  const { files, weeklyName, expiredDaily, deps } = await capacityFixture()
  let attempts = 0, expiredGoneAtRetry = false
  const save = (name, content) => {
    attempts++
    if (attempts === 1) return { ok: false, cleanupHandled: true, errorCode: 'capacity', error: 'IOException：手机存储空间不足' }
    expiredGoneAtRetry = !files.has(expiredDaily)
    files.set(name, { content, modifiedAt: deps.now })
    return { ok: true, name }
  }
  const result = await runBackupPlan({ ...deps, save })
  assert.equal(attempts, 2)
  assert.equal(expiredGoneAtRetry, true, '重试前已腾过期增量')
  assert.equal(result.saved.length, 1)
  assert.ok(files.has(weeklyName), '完整恢复点不动')
})

test('结构化 oom 失败（文案含空间不足）：不腾挪、不重试、errorCode 透传', async () => {
  const { files, weeklyName, expiredDaily, deps } = await capacityFixture()
  let attempts = 0
  const save = () => { attempts++; return { ok: false, cleanupHandled: true, errorCode: 'oom', error: 'OutOfMemoryError：空间不足' } }
  const failed = await runBackupPlan({ ...deps, save }).catch(e => e)
  assert.equal(attempts, 1, 'OOM 不靠腾挪重试')
  assert.equal(failed.errorCode, 'oom')
  assert.ok(files.has(expiredDaily), '过期增量未被误腾')
  assert.ok(files.has(weeklyName))
  assert.equal(failed.notice, '今天没备份成功，上一份有效备份还在。')
})

test('动态清理目标：468MB 存量+212MB 新份装得下双全量，手动/保险不动', () => {
  const MB = 1024 * 1024, now = Date.parse('2026-12-25T09:00:00+08:00')
  const files = [
    { name: '栖间-自动备份-每周-2026-12-18-090000.json', size: 212 * MB, modifiedAt: now - 7 * DAY },
    { name: '栖间-手动备份-手动-2026-12-20-090000.json', size: 100 * MB, modifiedAt: now - 5 * DAY },
    { name: '栖间-整体-2026-12-24-090000-恢复前保险-abc.json', size: 80 * MB, modifiedAt: now - DAY },
    { name: '栖间-自动备份-每日-2026-12-23-090000.json', size: 38 * MB, modifiedAt: now - 2 * DAY },
    { name: '栖间-自动备份-每日-2026-12-24-090000.json', size: 38 * MB, modifiedAt: now - DAY },
    { name: '栖间-自动备份-每周-2026-12-25-090000.json', size: 212 * MB, modifiedAt: now },
  ]
  const total = files.reduce((s, f) => s + f.size, 0)
  assert.equal(total, 680 * MB, '468MB 存量 + 212MB 新份')
  const target = dynamicBackupTargetBytes(files, { verifiedNames: [files[5].name] })
  assert.equal(target, Math.ceil(2.2 * 212 * MB) + 53 * MB)
  assert.ok(target > 500 * MB, '动态目标高于旧固定上限')
  const prune = retentionPrunePlan(files, { now, protect: [files[5].name], verifiedNames: [files[5].name] })
  assert.deepEqual(prune, [files[0].name], '只删被新已验证全量取代的旧自动全量')
  const remaining = total - prune.reduce((s, name) => s + files.find(f => f.name === name).size, 0)
  assert.ok(remaining <= target, '轮换后收敛到清理目标内')
  const occupancy = backupOccupancy(files)
  assert.equal(occupancy.manualBytes, 100 * MB)
  assert.equal(occupancy.insuranceBytes, 80 * MB)
  assert.equal(occupancy.autoBytes, 500 * MB)
  assert.equal(occupancy.targetBytes, target)
  // 小库仍是 500MB 地板。
  assert.equal(dynamicBackupTargetBytes([{ name: files[0].name, size: 10 * MB }]), 500 * MB)
})

test('提醒文案三态分开说，未验完明示，与旧文件未清理不矛盾', () => {
  const files = [{ name: '栖间-自动备份-每周-x.json' }]
  assert.match(backupFailureNotice(files, [], { unknown: ['a'], exhausted: true }),
    /旧备份文件还在，但这次没能读回验成.*旧文件未清理/)
  assert.match(backupFailureNotice(files, [], { unconfirmed: ['a'], exhausted: true }),
    /没有完整性清单、未确认能恢复（可以手动试恢复）/)
  assert.match(backupFailureNotice(files, [], { corrupt: ['a'], exhausted: true }),
    /已损坏或截断、校验不过/)
  const combined = backupFailureNotice(files, [],
    { unknown: ['a'], corrupt: ['b'], exhausted: false })
  assert.match(combined, /没能读回验成/)
  assert.match(combined, /已损坏或截断/)
  assert.match(combined, /还有更旧的备份这次没验完/)
  assert.equal(backupFailureNotice(files, []),
    '今天没备份成功，而且现在没有一份确认能恢复的旧备份。', '无 detail 时保持旧口径')
})

test('验证扫描限份数/限总量：unknown/unconfirmed/corrupt 分开记，未验完明示', async () => {
  const MB = 1024 * 1024, now = Date.now()
  const verifiedContent = await buildBundle({ mode: 'weekly', categories: splitFullPayload(payload()) })
  const names = {
    unknown: '栖间-自动备份-每周-2026-12-25-090000.json',
    unconfirmed: '栖间-自动快照-weekly-2026-12-24-090000.json',
    corrupt: '栖间-自动备份-每周-2026-12-23-090000.json',
    verified: '栖间-自动备份-每周-2026-12-22-090000.json',
  }
  const contents = {
    [names.unconfirmed]: JSON.stringify(payload()), // 无清单旧整体
    [names.corrupt]: verifiedContent.slice(0, Math.floor(verifiedContent.length / 2)), // 截断
    [names.verified]: verifiedContent,
  }
  const files = Object.values(names).map((name, i) =>
    ({ name, size: 300 * MB, modifiedAt: now - i * DAY }))
  let reads = 0
  const read = name => {
    reads++
    return name === names.unknown
      ? { ok: false, errorCode: 'oom', error: 'OutOfMemoryError' }
      : { ok: true, content: contents[name] }
  }
  const limited = await verifiedCompleteBackups(files, read, { maxCandidates: 2, maxTotalBytes: 768 * MB })
  assert.equal(limited.checked, 2)
  assert.equal(limited.exhausted, false, '限额停下明示未验完')
  assert.deepEqual(limited.unknown, [names.unknown])
  assert.deepEqual(limited.unconfirmed, [names.unconfirmed])
  assert.deepEqual(limited.verified, [])
  assert.equal(reads, 2, '不连读全部大候选')
  const byBytes = await verifiedCompleteBackups(files, read, { maxCandidates: 99, maxTotalBytes: 768 * MB })
  assert.equal(byBytes.checked, 2, '300MB×2 后第三份超总量上限停下')
  assert.equal(byBytes.exhausted, false)
  const full = await verifiedCompleteBackups(files, read)
  assert.deepEqual(full.verified, [names.verified])
  assert.deepEqual(full.corrupt, [names.corrupt], '截断归 corrupt')
  assert.equal(full.exhausted, true)
  // unknown/unconfirmed 受 protect 时轮换不删（哪怕超龄超目标）。
  const old = files.map(f => ({ ...f, modifiedAt: now - 90 * DAY }))
  const prune = retentionPrunePlan(old, { now, maxTotalBytes: 1,
    protect: [names.unknown, names.unconfirmed] })
  assert.ok(!prune.includes(names.unknown) && !prune.includes(names.unconfirmed))
})

test('手动/保险紧凑序列化，束手工拼 JSON 与旧格式同构', async () => {
  for (const file of ['../src/BackupCenter.tsx', '../src/SafeModePage.tsx', '../src/backupService.mjs']) {
    const source = readFileSync(new URL(file, import.meta.url), 'utf8')
    assert.doesNotMatch(source, /JSON\.stringify\(payload, null, 2\)/, file + ' 不 pretty')
  }
  assert.match(readFileSync(new URL('../src/BackupCenter.tsx', import.meta.url), 'utf8'),
    /32 \* 1024 \* 1024/, '开页标未确认不整读大文件')
  const bundle = parseBundle(await buildBundle({ mode: 'weekly', categories: splitFullPayload(payload()) }))
  assert.ok(bundle)
  assert.deepEqual(Object.keys(bundle.categories).sort(), ['chat', 'memory', 'settings', 'world'])
  const bytes = new Uint8Array(200000).map((_, i) => i % 251)
  assert.equal(bytesToBase64(bytes), Buffer.from(bytes).toString('base64'))
})
