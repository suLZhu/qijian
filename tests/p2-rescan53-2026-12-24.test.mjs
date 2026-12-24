// rescan53 P2-1/2/3 行为测：云峰值内容校验（真服务器）、
// legacy 名单墓碑/滞后区分（真 IDB）、附件元数据陈旧自愈与
// DB 版本兼容（真 IDB）。
import test, { before, after } from 'node:test'
import assert from 'node:assert/strict'
import 'fake-indexeddb/auto'
import { spawn } from 'node:child_process'
import { createServer } from 'node:net'
import { mkdtempSync, rmSync, mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { DatabaseSync } from 'node:sqlite'
import {
  readLocalState, warmupIdbState, writeLocalState, __resetIdbStateForTests,
  ASSISTANT_ROSTER_META_KEY, HEAVY_VERSION_KEY, STATE_KEY,
} from '../src/idbStateStore.mjs'
import {
  applyLocalAttachments, exportLocalAttachments, localAttachmentsFingerprint,
  __attachmentFingerprintStatsForTests, __resetAttachmentDbForTests,
} from '../src/localBackend.mjs'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const memStorage = (seed = {}) => {
  const m = new Map(Object.entries(seed))
  return {
    get length() { return m.size },
    key: i => [...m.keys()][i] ?? null,
    getItem: k => m.get(String(k)) ?? null,
    setItem: (k, v) => m.set(String(k), String(v)),
    removeItem: k => { m.delete(String(k)) },
    _map: m,
  }
}
const deleteDb = name => new Promise(resolve => {
  const req = indexedDB.deleteDatabase(name)
  req.onsuccess = req.onerror = req.onblocked = () => resolve()
})

// ── P2-1 云峰值空/全零/无关字段不绕过 ─────────────────────────
const PW = 'p2-rescan53-password'
const SECRET = 'cd'.repeat(32)
let child, dbDir, BASE, token, dbPath
function freePort() {
  return new Promise((res, rej) => {
    const probe = createServer()
    probe.once('error', rej)
    probe.listen(0, '127.0.0.1', () => { const port = probe.address().port; probe.close(() => res(port)) })
  })
}
before(async () => {
  dbDir = mkdtempSync(join(tmpdir(), 'qijian-p2-rescan53-'))
  dbPath = join(dbDir, 'test.sqlite')
  const port = await freePort()
  BASE = `http://127.0.0.1:${port}`
  child = spawn(process.execPath, [join(ROOT, 'src', 'server.mjs')], {
    cwd: ROOT,
    env: { ...process.env, QIJIAN_SUBSCRIPTION_PROXY: '', AI_HOME_PASSWORD: PW, AI_HOME_SECRET_KEY: SECRET, AI_HOME_DB: dbPath, AI_HOME_PORT: String(port), AI_HOME_BIND: '127.0.0.1' },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  let stderr = ''
  child.stderr.on('data', c => { stderr += c })
  const deadline = Date.now() + 30000
  while (Date.now() < deadline) {
    if (child.exitCode !== null) throw new Error('服务提前退出：' + stderr)
    try { const r = await fetch(`${BASE}/api/session`); if (r.status) break } catch { /* 未监听 */ }
    await new Promise(r => setTimeout(r, 150))
  }
  const login = await fetch(`${BASE}/api/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ password: PW }) })
  token = (await login.json()).token
  assert.ok(token)
})
after(() => {
  try { child?.kill() } catch { /* 已退出 */ }
  try { rmSync(dbDir, { recursive: true, force: true }) } catch { /* 忽略 */ }
})
const headers = () => ({ 'Content-Type': 'application/json', Authorization: `Bearer ${token}` })
async function put(body) {
  const r = await fetch(`${BASE}/api/state`, { method: 'PUT', headers: headers(), body: JSON.stringify(body) })
  return { status: r.status, body: await r.json().catch(() => null) }
}
const repair = (state, extra = {}) =>
  put({ state, force: true, forceIntent: 'repair-cloud', forceAt: Date.now(), ...extra })
const currentStamp = async () =>
  (await fetch(`${BASE}/api/state`, { headers: headers() }).then(r => r.json())).updatedAt
function sql(fn) {
  const db = new DatabaseSync(dbPath)
  try { return fn(db) } finally { db.close() }
}
const readPeaks = () => sql(db => JSON.parse(db.prepare('SELECT peaks FROM cloud_shrink_peaks WHERE id=1').get().peaks))
const setPeaksRaw = raw => sql(db => db.prepare(
  'INSERT INTO cloud_shrink_peaks (id,peaks) VALUES (1,?) ON CONFLICT(id) DO UPDATE SET peaks=excluded.peaks').run(raw))
const corruptSnapshot = () => sql(db => db.prepare("UPDATE app_state SET payload='{bad json' WHERE id=1").run())

const YWX = 'assistant-yanweixi', YS = 'assistant-yanshuo'
function bigState(n = 100) {
  return {
    version: 3,
    assistants: [{ id: YWX, name: '晏未晞' }, { id: YS, name: '言朔' }],
    conversations: { [YWX]: [{ id: 'c1', assistantId: YWX, messages: Array.from({ length: n }, (_, i) => ({ id: 'm' + i, role: i % 2 ? 'assistant' : 'user', content: '消息' + i, at: new Date(1700000000000 + i * 1000).toISOString() })) }] },
    messages: {},
    memory: { [YWX]: '长期记忆文本' },
    memoryEntries: { [YWX]: Array.from({ length: 20 }, (_, i) => ({ id: 'e' + i, title: 't' + i, content: 'c' + i })) },
    worldEntries: Array.from({ length: 10 }, (_, i) => ({ id: 'w' + i, title: 'w' + i, content: 'x' })),
    bindings: {}, characters: {},
    projects: Array.from({ length: 6 }, (_, i) => ({ id: 'p' + i, title: 'p' + i })),
    modelProfiles: [{ id: 'mp1' }, { id: 'mp2' }, { id: 'mp3' }],
    themePrefs: { theme: 'paper' }, timeZone: 'Asia/Shanghai',
  }
}

test('P2-1 空峰值行不复活阶梯缩水：峰值按完好快照计数保留', async () => {
  let r = await put({ state: bigState(100) })
  assert.equal(r.status, 200, JSON.stringify(r.body))
  assert.equal(readPeaks().messages, 100)
  setPeaksRaw('{}')
  r = await put({ state: bigState(51), baseUpdatedAt: await currentStamp() })
  assert.equal(r.status, 200, JSON.stringify(r.body))
  assert.equal(readPeaks().messages, 100, '空峰值按损坏处理，峰值不被 51 重立')
  r = await put({ state: bigState(30), baseUpdatedAt: await currentStamp() })
  assert.equal(r.status, 409, JSON.stringify(r.body))
  assert.equal(r.body.code, 'shrink')
  assert.ok(r.body.shrink.shrinks.some(s => s.key === 'messages' && s.prev === 100 && s.next === 30),
    '累计缩水仍按历史峰值 100 拦')
})

test('P2-1 双损坏坏峰值内容走 confirmPeaksReset，滚动备份同口径恢复', async () => {
  let r = await put({ state: bigState(90), baseUpdatedAt: await currentStamp() })
  assert.equal(r.status, 200, JSON.stringify(r.body))
  const badPeaks = [
    '{}',
    JSON.stringify({ messages: 0, memoryEntries: 0, assistants: 0 }),
    JSON.stringify({ foo: 999, messages: -5 }),
    JSON.stringify({ messages: '100' }),
    JSON.stringify({ messages: 100, foo: 1 }),
    JSON.stringify({ messages: null }),
  ]
  for (const raw of badPeaks) {
    corruptSnapshot()
    setPeaksRaw(raw)
    r = await repair(bigState(5))
    assert.equal(r.status, 409, raw + ' ' + JSON.stringify(r.body))
    assert.equal(r.body.code, 'force-peaks-reset', raw + ' 不得当完好峰值放行')
    assert.equal(r.body.peaksStatus, 'corrupt')
    const still = sql(db => db.prepare('SELECT payload FROM app_state WHERE id=1').get().payload)
    assert.equal(still, '{bad json', '未确认重立时损坏原文不动')
    r = await repair(bigState(90), { confirmPeaksReset: true })
    assert.equal(r.status, 200, JSON.stringify(r.body))
    assert.equal(r.body.peaksReset, true)
    assert.equal(readPeaks().messages, 90)
  }
  // 滚动备份里有完好峰值时，坏主表峰值先恢复再验缩水，不走重立。
  r = await put({ state: bigState(100), baseUpdatedAt: await currentStamp() })
  assert.equal(r.status, 200, JSON.stringify(r.body))
  mkdirSync(join(dbDir, 'backups'), { recursive: true })
  sql(db => db.exec(`VACUUM INTO '${join(dbDir, 'backups', 'ai-home-9999-01-01.sqlite')}'`))
  corruptSnapshot()
  setPeaksRaw('{}')
  r = await repair(bigState(5))
  assert.equal(r.status, 409, JSON.stringify(r.body))
  assert.equal(r.body.code, 'force-shrink', '备份峰值可恢复时走缩水确认而非重立')
  assert.equal(r.body.peaksRecoveredFrom, 'ai-home-9999-01-01.sqlite')
  assert.ok(r.body.shrink.shrinks.some(s => s.key === 'messages' && s.prev === 100 && s.next === 5))
  r = await repair(bigState(5), {
    shrinkAck: r.body.shrink.shrinks.map(({ key, prev, next }) => ({ key, prev, next })),
  })
  assert.equal(r.status, 200, JSON.stringify(r.body))
  assert.equal(readPeaks().messages, 5)
})

// ── P2-2 legacy 名单滞后与删除墓碑 ───────────────────────────
test('P2-2 重字段含第三助手名单滞后不裁；已删只剩镜像残留不复活', async () => {
  const prior = globalThis.localStorage
  await deleteDb('qijian-idb-state')
  __resetIdbStateForTests()
  const s = memStorage()
  globalThis.localStorage = s
  const A = YWX, B = YS, T = 'assistant-third'
  try {
    await writeLocalState({
      version: 3,
      assistants: [{ id: A, name: '晏未晞' }, { id: B, name: '言朔' }],
      memory: { [A]: '晏记忆', [B]: '朔记忆' },
      characters: { [A]: { name: '晏未晞' }, [B]: { name: '言朔' } },
    }, s)
    await writeLocalState({
      version: 3,
      assistants: [{ id: A, name: '晏未晞' }, { id: B, name: '言朔' }, { id: T, name: '第三位' }],
      memory: { [A]: '晏记忆', [B]: '朔记忆', [T]: '第三位新记忆' },
      characters: { [A]: { name: '晏未晞' }, [B]: { name: '言朔' }, [T]: { name: '第三位' } },
    }, s)
    const meta = JSON.parse(s.getItem(ASSISTANT_ROSTER_META_KEY))
    assert.ok(meta.known.includes(T), '保存先落名单元数据，第三助手在 known 里')
    assert.deepEqual(meta.deleted, [])

    // 形态 (a)：重字段已 flush（含第三助手）、轻名单滞后（legacy
    // 整包快照名单只有两位）。重启读合并不得裁第三助手数据。
    s.setItem(STATE_KEY, JSON.stringify({
      version: 3,
      assistants: [{ id: A, name: '晏未晞' }, { id: B, name: '言朔' }],
      memory: { [A]: '晏记忆', [B]: '朔记忆', [T]: '第三位新记忆' },
      characters: { [A]: { name: '晏未晞' }, [T]: { name: '第三位' } },
    }))
    __resetIdbStateForTests()
    await warmupIdbState(s)
    let state = (await readLocalState(s)).state
    assert.equal(state.memory[T], '第三位新记忆', '名单滞后不裁第三助手记忆')
    assert.deepEqual(state.characters[T], { name: '第三位' }, '名单滞后不裁第三助手角色卡')

    // 形态 (b)：删除保存落墓碑后，只剩镜像残留（迟到 flush 版本
    // 更新）也不复活。
    await writeLocalState({
      version: 3,
      assistants: [{ id: A, name: '晏未晞' }],
      memory: { [A]: '晏记忆' },
      characters: { [A]: { name: '晏未晞' } },
    }, s)
    const metaAfterDelete = JSON.parse(s.getItem(ASSISTANT_ROSTER_META_KEY))
    assert.ok(metaAfterDelete.deleted.includes(B), '删除保存落墓碑')
    assert.ok(metaAfterDelete.deleted.includes(T), '曾经在名单里而本次不在的都落墓碑')
    const future = Date.now() + 100_000
    s.setItem('ai-home.memory', JSON.stringify({ [A]: '晏记忆', [B]: '镜像残留记忆', [T]: '第三残留' }))
    s.setItem('ai-home.characters', JSON.stringify({ [A]: { name: '晏未晞' }, [B]: { name: '言朔' } }))
    s.setItem(HEAVY_VERSION_KEY, JSON.stringify({ 'ai-home.memory': future, 'ai-home.characters': future }))
    __resetIdbStateForTests()
    await warmupIdbState(s)
    state = (await readLocalState(s)).state
    assert.deepEqual(state.memory, { [A]: '晏记忆' }, '已删助手镜像残留不复活')
    assert.equal(state.characters[B], undefined, '已删助手角色卡镜像残留不复活')

    // 重新加回名单清墓碑，数据照常保留；仍删除的 T 继续裁。
    await writeLocalState({
      version: 3,
      assistants: [{ id: A, name: '晏未晞' }, { id: B, name: '言朔' }],
      memory: { [A]: '晏记忆', [B]: '朔新记忆' },
      characters: { [A]: { name: '晏未晞' }, [B]: { name: '言朔' } },
    }, s)
    assert.ok(!JSON.parse(s.getItem(ASSISTANT_ROSTER_META_KEY)).deleted.includes(B),
      '重新加回清墓碑')
    __resetIdbStateForTests()
    await warmupIdbState(s)
    state = (await readLocalState(s)).state
    assert.ok(state.memory[B], '重新加回的助手数据保留')
    assert.equal(state.memory[T], undefined, '仍在墓碑里的残留继续裁')
  } finally {
    __resetIdbStateForTests()
    globalThis.localStorage = prior
  }
})

test('P2-2 无名单元数据旧数据兼容旧口径', async () => {
  const prior = globalThis.localStorage
  await deleteDb('qijian-idb-state')
  __resetIdbStateForTests()
  const s = memStorage({
    [STATE_KEY]: JSON.stringify({
      version: 3,
      assistants: [{ id: YWX, name: '晏未晞' }],
      memory: { [YWX]: '晏记忆' },
      characters: { [YWX]: { name: '晏未晞' }, [YS]: { name: '言朔' } },
    }),
    'ai-home.memory': JSON.stringify({ [YWX]: '晏记忆', [YS]: '镜像残留记忆' }),
  })
  globalThis.localStorage = s
  try {
    assert.equal(s.getItem(ASSISTANT_ROSTER_META_KEY), null)
    await warmupIdbState(s)
    const state = (await readLocalState(s)).state
    assert.equal(state.memory[YS], '镜像残留记忆', '无元数据时镜像独有保留（保新旧口径）')
    assert.equal(state.characters[YS], undefined, '无元数据时快照侧残留仍裁')
  } finally {
    __resetIdbStateForTests()
    globalThis.localStorage = prior
  }
})

// ── P2-3 附件元数据陈旧自愈与 DB 版本兼容 ────────────────────
const ATT_ID = '62345678-1234-1234-1234-123456789012'
function rawAttDb(version, upgrade) {
  return new Promise((resolve, reject) => {
    const req = version ? indexedDB.open('ai-home-local-attachments', version)
      : indexedDB.open('ai-home-local-attachments')
    req.onupgradeneeded = () => upgrade?.(req.result, req.transaction)
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => reject(req.error)
  })
}
const attPut = (db, store, value, key) => new Promise((resolve, reject) => {
  const tx = db.transaction(store, 'readwrite')
  if (key === undefined) tx.objectStore(store).put(value)
  else tx.objectStore(store).put(value, key)
  tx.oncomplete = () => resolve()
  tx.onerror = () => reject(tx.error)
})
const attGet = (db, store, key) => new Promise((resolve, reject) => {
  const req = db.transaction(store, 'readonly').objectStore(store).get(key)
  req.onsuccess = () => resolve(req.result)
  req.onerror = () => reject(req.error)
})

test('P2-3 v1 存量附件升级回填；外部同 id 改行指纹变化并自愈', async () => {
  const prior = globalThis.localStorage
  globalThis.localStorage = memStorage()
  await __resetAttachmentDbForTests()
  await deleteDb('ai-home-local-attachments')
  try {
    // v1 旧库：只有 attachments 表，行无校验戳。
    let db = await rawAttDb(1, d => d.createObjectStore('attachments'))
    await attPut(db, 'attachments',
      { id: ATT_ID, name: 'a.png', mime: 'image/png', data: 'a'.repeat(1000), createdAt: '2026-01-01' }, ATT_ID)
    db.close()

    const fp1 = await localAttachmentsFingerprint()
    let rows = await exportLocalAttachments()
    assert.equal(rows.length, 1)
    assert.equal(rows[0].data, 'a'.repeat(1000), '升级不丢附件行')
    assert.equal('fpStamp' in rows[0], false, '校验戳不进导出/备份')
    let stats = __attachmentFingerprintStatsForTests()
    assert.equal(await localAttachmentsFingerprint(), fp1)
    assert.equal(__attachmentFingerprintStatsForTests().rowsRead, stats.rowsRead,
      '回填后复扫只读元数据+行戳，不读 data 行')

    // 外部（旧版形状，无戳）同 id 同长改内容：指纹必须变化，
    // 且行内容原样保留、自愈后复扫不再读行。
    db = await rawAttDb()
    await attPut(db, 'attachments',
      { id: ATT_ID, name: 'a.png', mime: 'image/png', data: 'b'.repeat(1000), createdAt: '2026-01-01' }, ATT_ID)
    db.close()
    const staleBefore = __attachmentFingerprintStatsForTests().staleMeta
    const fp2 = await localAttachmentsFingerprint()
    assert.notEqual(fp2, fp1, '外部同长改行被检出，不误判未变化跳过备份')
    assert.ok(__attachmentFingerprintStatsForTests().staleMeta > staleBefore, '陈旧元数据被计数检出')
    rows = await exportLocalAttachments()
    assert.equal(rows[0].data, 'b'.repeat(1000), '外部写入内容不被自愈覆盖丢失')
    stats = __attachmentFingerprintStatsForTests()
    assert.equal(await localAttachmentsFingerprint(), fp2)
    assert.equal(__attachmentFingerprintStatsForTests().rowsRead, stats.rowsRead,
      '自愈后复扫不读 data 行')

    // 元数据 poly 改坏成合法整数：自洽校验检出并回填，指纹回到真值。
    db = await rawAttDb()
    const meta = await attGet(db, 'attachmentMeta', ATT_ID)
    await attPut(db, 'attachmentMeta', { ...meta, poly: meta.poly + 1 }, ATT_ID)
    db.close()
    assert.equal(await localAttachmentsFingerprint(), fp2, '坏 poly 被自愈，不污染指纹')
  } finally {
    globalThis.localStorage = prior
  }
})

test('P2-3 未来版本附件库降级打开不砖死，外部改行仍检出', async () => {
  const prior = globalThis.localStorage
  globalThis.localStorage = memStorage()
  try {
    const fpBefore = await localAttachmentsFingerprint()
    // 模拟未来版本把库升到 v5（加了本版不认识的表）。
    await __resetAttachmentDbForTests()
    let db = await rawAttDb(5, d => {
      if (!d.objectStoreNames.contains('futureDummy')) d.createObjectStore('futureDummy')
    })
    db.close()
    assert.equal(await localAttachmentsFingerprint(), fpBefore,
      '无版本打开未来库照常读，不 VersionError')
    const rows = await exportLocalAttachments()
    assert.equal(rows[0].data, 'b'.repeat(1000), '降级打开不丢附件')
    db = await rawAttDb()
    await attPut(db, 'attachments',
      { id: ATT_ID, name: 'a.png', mime: 'image/png', data: 'c'.repeat(1000), createdAt: '2026-01-01' }, ATT_ID)
    db.close()
    assert.notEqual(await localAttachmentsFingerprint(), fpBefore,
      '未来库上外部改行仍被行戳检出')
    // 正常写路径在未来库上照常工作。
    await applyLocalAttachments([{ id: ATT_ID, mime: 'image/png', data: 'd'.repeat(1000) }])
    assert.equal((await exportLocalAttachments())[0].data, 'd'.repeat(1000))
  } finally {
    globalThis.localStorage = prior
  }
})
