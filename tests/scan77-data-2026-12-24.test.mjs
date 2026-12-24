// scan77 数据片故障注入行为测：云缩水献祭字段、vendors/chatDisplay
// 默认派生壳、三窗口写闸、完整备份验证含恢复核心校验，及 P2
// （legacy 镜像复活、工具策略修复、恢复闸假成功/重复注入、备份
// 状态备忘/容量腾挪、assetStore 尾写）。全部真执行，不做字符串断言。
import test, { before, after } from 'node:test'
import assert from 'node:assert/strict'
import 'fake-indexeddb/auto'
import { spawn } from 'node:child_process'
import { createServer } from 'node:net'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { guardCorruptOverwrite, defaultShellValue } from '../src/corruptBackup.mjs'
import { normalizeVendors } from '../src/vendors.mjs'
import { DEFAULT_CHAT_DISPLAY } from '../src/chatDisplayPrefs.mjs'
import {
  acquireRestoreWriteGate, markRestoreCommittedAwaitingReload, clearRestoreCommittedForTests,
  ordinaryRestoreWriteError, assertNoLeftoverRestoreJournal, RESTORE_JOURNAL_KEY,
  abandonRestoreJournal, restoreJournalStatus,
} from '../src/restoreWriteGate.mjs'
import { migrateLocalStorage } from '../src/assistantIdentity.ts'
import { enqueueWorkflowDelivery } from '../src/workflowDelivery.ts'
import {
  runBackupPlan, verifyCompleteBackupFile, saveVerifiedBackupFile,
  splitFullPayload, buildBundle, BACKUP_PLAN_STATE_KEY,
} from '../src/backupPlan.mjs'
import { makeBackupEnvelope } from '../src/backups.mjs'
import { FISH_KEY } from '../src/fishpond.mjs'
import { readLocalState, warmupIdbState, __resetIdbStateForTests } from '../src/idbStateStore.mjs'
import { runMemorySelfTool } from '../src/memorySelfTools.mjs'
import { takeDreamTrace } from '../src/nightDream.mjs'
import { saveBackupFile } from '../src/nativeSystem.mjs'
import { saveCustomAssets, __resetAssetStoreForTests, CUSTOM_ASSETS_FINGERPRINT_KEY } from '../src/assetStore.mjs'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
function memStorage(seed = {}, { failKeys = null } = {}) {
  const m = new Map(Object.entries(seed))
  return {
    get length() { return m.size },
    key: i => [...m.keys()][i] ?? null,
    getItem: k => m.get(String(k)) ?? null,
    setItem: (k, v) => {
      if (failKeys && failKeys(String(k))) throw new Error('QuotaExceededError')
      m.set(String(k), String(v))
    },
    removeItem: k => { m.delete(String(k)) },
    _map: m,
  }
}

// ── P1-1 云缩水献祭字段：确认 bindings 只重置 bindings 峰值 ──
const PW = 'scan77-data-password'
const SECRET = 'ab'.repeat(32)
let child, dbDir, BASE, token
function freePort() {
  return new Promise((res, rej) => {
    const probe = createServer()
    probe.once('error', rej)
    probe.listen(0, '127.0.0.1', () => { const port = probe.address().port; probe.close(() => res(port)) })
  })
}
before(async () => {
  dbDir = mkdtempSync(join(tmpdir(), 'qijian-scan77-'))
  const port = await freePort()
  BASE = `http://127.0.0.1:${port}`
  child = spawn(process.execPath, [join(ROOT, 'src', 'server.mjs')], {
    cwd: ROOT,
    env: { ...process.env, QIJIAN_SUBSCRIPTION_PROXY: '', AI_HOME_PASSWORD: PW, AI_HOME_SECRET_KEY: SECRET, AI_HOME_DB: join(dbDir, 'test.sqlite'), AI_HOME_PORT: String(port), AI_HOME_BIND: '127.0.0.1' },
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
async function put(body) {
  const r = await fetch(`${BASE}/api/state`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    body: JSON.stringify(body),
  })
  return { status: r.status, body: await r.json().catch(() => null) }
}
const cloudState = (msgCount, bindingCount) => ({
  version: 3,
  assistants: [{ id: 'assistant-yanweixi', name: '晏未晞' }, { id: 'assistant-yanshuo', name: '言朔' }],
  conversations: {
    'assistant-yanweixi': [{
      id: 'c1', assistantId: 'assistant-yanweixi',
      messages: Array.from({ length: msgCount }, (_, i) => ({ id: 'm' + i, role: 'user', content: '消'.repeat(20) })),
    }],
  },
  bindings: bindingCount === 2
    ? { 'assistant-yanweixi': { modelProfileId: 'mp1' }, 'assistant-yanshuo': { modelProfileId: 'mp2' } }
    : { 'assistant-yanweixi': { modelProfileId: 'mp1' } },
})

test('P1-1 献祭字段：确认 bindings 缩水不重置 messages 峰值，累计删 74% 被拦', async () => {
  let r = await put({ state: cloudState(100, 2) })
  assert.equal(r.status, 200, JSON.stringify(r.body))
  let base = r.body.updatedAt

  // 100→51 条 + 绑定 2→1：只命中 bindings，确认它放行。
  r = await put({ state: cloudState(51, 1), baseUpdatedAt: base })
  assert.equal(r.status, 409, JSON.stringify(r.body))
  assert.deepEqual(r.body.shrink.shrinks.map(x => x.key), ['bindings'])
  r = await put({
    state: cloudState(51, 1), baseUpdatedAt: base, intentionalShrink: true,
    shrinkAck: r.body.shrink.shrinks.map(({ key, prev, next }) => ({ key, prev, next })),
  })
  assert.equal(r.status, 200, JSON.stringify(r.body))
  base = r.body.updatedAt

  // 再删到 26 条（累计删 74%）：messages 峰值仍是 100，必须进确认框。
  r = await put({ state: cloudState(26, 1), baseUpdatedAt: base })
  assert.equal(r.status, 409, '献祭字段洗掉 messages 峰值：' + JSON.stringify(r.body))
  assert.ok(r.body.shrink.shrinks.some(x => x.key === 'messages' && x.prev === 100),
    JSON.stringify(r.body.shrink))

  // 确认 messages 等命中字段后放行，且只重置已确认字段：
  // 再减半到 13 条不再被历史峰值反复拦。
  const ack = r.body.shrink.shrinks.map(({ key, prev, next }) => ({ key, prev, next }))
  r = await put({ state: cloudState(26, 1), baseUpdatedAt: base, intentionalShrink: true, shrinkAck: ack })
  assert.equal(r.status, 200, JSON.stringify(r.body))
  r = await put({ state: cloudState(13, 1), baseUpdatedAt: r.body.updatedAt })
  assert.equal(r.status, 200, '已确认字段峰值应已重置：' + JSON.stringify(r.body))
})

// ── P1-2 vendors/chatDisplay 默认派生壳 ──
test('P1-2 vendors 预置壳+订阅派生行、chatDisplay 默认整包在保留失败时拒写，真改放行', () => {
  const corruptFull = (key, raw) => memStorage({ [key]: raw }, { failKeys: k => k.includes('.corrupt-backup') })

  const builtinShell = normalizeVendors(null)
  assert.equal(defaultShellValue('ai-home.vendors', builtinShell), true)
  let s = corruptFull('ai-home.vendors', '{"broken":true}')
  assert.equal(guardCorruptOverwrite(s, 'ai-home.vendors', builtinShell).blocked, true)
  assert.equal(s.getItem('ai-home.vendors'), '{"broken":true}', '含 Key 原文保住')

  const withSubscriptionRow = [...builtinShell, {
    id: 'sub-gpt-a', name: 'GPT · a', endpoint: 'https://example.com', builtin: false, enabled: true,
    subscription: true, subscriptionChannel: 'gpt', subscriptionAccountId: 'a',
    keys: [{ id: 'k1', label: 'a', value: 'token-value', role: 'primary' }],
    models: [{ id: 'm1', name: 'm1', selected: true }],
  }]
  s = corruptFull('ai-home.vendors', '{"broken":true}')
  assert.equal(guardCorruptOverwrite(s, 'ai-home.vendors', withSubscriptionRow).blocked, true,
    '订阅派生行不能证明 vendors 原文可弃')
  assert.equal(s.getItem('ai-home.vendors'), '{"broken":true}')

  const withRealKey = normalizeVendors(null)
  withRealKey[0] = { ...withRealKey[0], keys: [{ id: 'k', label: 'Key', value: 'sk-real', role: 'primary' }] }
  s = corruptFull('ai-home.vendors', '{"broken":true}')
  const realGuard = guardCorruptOverwrite(s, 'ai-home.vendors', withRealKey)
  assert.equal(realGuard.blocked, false, '用户真填 Key 不锁死')
  assert.equal(realGuard.unpreservedOverwrite, true)

  const customVendor = [...builtinShell, { id: 'custom-1', name: '中转', endpoint: 'https://relay.example.com', keys: [], models: [] }]
  assert.equal(defaultShellValue('ai-home.vendors', customVendor), false)

  s = corruptFull('ai-home.chatDisplay', '[1,2]')
  assert.equal(guardCorruptOverwrite(s, 'ai-home.chatDisplay', { ...DEFAULT_CHAT_DISPLAY }).blocked, true)
  assert.equal(s.getItem('ai-home.chatDisplay'), '[1,2]')
  s = corruptFull('ai-home.chatDisplay', '[1,2]')
  assert.equal(guardCorruptOverwrite(s, 'ai-home.chatDisplay', { ...DEFAULT_CHAT_DISPLAY, fontSize: 14 }).blocked, false,
    '真改字号放行')
  s = corruptFull('ai-home.chatDisplay', '[1,2]')
  assert.equal(guardCorruptOverwrite(s, 'ai-home.chatDisplay', { ...DEFAULT_CHAT_DISPLAY, weatherCity: '上海' }).blocked, false)
})

// ── P1-3 三窗口写闸（ts 层真执行）──
test('P1-3 恢复进行中/提交待刷新/残留 journal 三窗口都拦普通写入，解除后放行', () => {
  const oldStorage = globalThis.localStorage
  try {
    const seed = () => memStorage({ 'ai-home.memory': JSON.stringify({ '晏未晞': '记忆甲' }) })

    // 窗口一：恢复进行中
    globalThis.localStorage = seed()
    const release = acquireRestoreWriteGate('备份恢复')
    try {
      assert.ok(ordinaryRestoreWriteError(globalThis.localStorage))
      migrateLocalStorage()
      assert.equal(globalThis.localStorage.getItem('ai-home.memory'), JSON.stringify({ '晏未晞': '记忆甲' }),
        '恢复进行中迁移写被拦')
      assert.throws(() => enqueueWorkflowDelivery({ id: 'd1', assistantId: 'a', conversationId: 'c', text: 't', at: 1, notify: false }))
      assert.throws(() => assertNoLeftoverRestoreJournal(globalThis.localStorage, '订阅登录任务保存'))
    } finally { release() }
    migrateLocalStorage()
    assert.equal(globalThis.localStorage.getItem('ai-home.memory'), JSON.stringify({ 'assistant-yanweixi': '记忆甲' }),
      '闸解除后迁移照常')

    // 窗口二：提交待刷新
    globalThis.localStorage = seed()
    markRestoreCommittedAwaitingReload()
    try {
      migrateLocalStorage()
      assert.equal(globalThis.localStorage.getItem('ai-home.memory'), JSON.stringify({ '晏未晞': '记忆甲' }),
        '提交待刷新窗口迁移写被拦，不把恢复前状态写回')
      assert.throws(() => assertNoLeftoverRestoreJournal(globalThis.localStorage, '供应商/订阅写入'))
    } finally { clearRestoreCommittedForTests() }

    // 窗口三：残留 journal + abandon 出口
    globalThis.localStorage = seed()
    globalThis.localStorage.setItem(RESTORE_JOURNAL_KEY, JSON.stringify({ id: 'leftover-1', at: 1, mode: 'merge' }))
    assert.equal(restoreJournalStatus(globalThis.localStorage).leftover, true)
    migrateLocalStorage()
    assert.equal(globalThis.localStorage.getItem('ai-home.memory'), JSON.stringify({ '晏未晞': '记忆甲' }))
    assert.throws(() => abandonRestoreJournal(globalThis.localStorage, {}), /acknowledged/)
    abandonRestoreJournal(globalThis.localStorage, { acknowledged: true })
    assert.equal(restoreJournalStatus(globalThis.localStorage).leftover, false)
    migrateLocalStorage()
    assert.equal(globalThis.localStorage.getItem('ai-home.memory'), JSON.stringify({ 'assistant-yanweixi': '记忆甲' }))
  } finally {
    clearRestoreCommittedForTests()
    globalThis.localStorage = oldStorage
  }
})

// ── P1-4 完整备份验证含恢复核心校验 ──
test('P1-4 束内游戏核心键损坏不再 verified，手动保存坏核心键被拒且旧份不动', async () => {
  const validFish = JSON.stringify({ version: 1, round: null, records: [], pack: {} })
  const bundleOf = async fishRaw => {
    const payload = makeBackupEnvelope('full', {
      'ai-home.conversations': '{}', [FISH_KEY]: fishRaw,
    }, {})
    return buildBundle({ mode: 'weekly', categories: splitFullPayload(payload) })
  }
  const good = await bundleOf(validFish)
  const bad = await bundleOf('{}')
  const read = content => () => ({ ok: true, content })
  assert.equal(await verifyCompleteBackupFile('栖间-自动备份-每周-x.json', read(good)), 'verified')
  assert.equal(await verifyCompleteBackupFile('栖间-自动备份-每周-x.json', read(bad)), 'corrupt',
    '鱼塘形状损坏的束恢复必被拒，不能标已验证')

  const files = new Map([['栖间-整体-旧.json', '旧份原文']])
  const deps = {
    list: () => [...files].map(([name, content]) => ({ name, size: content.length, modifiedAt: 1 })),
    save: (name, content) => { files.set(name, content); return { ok: true, name } },
    read: name => ({ ok: files.has(name), content: files.get(name) }),
    remove: name => files.delete(name),
  }
  const badPayload = JSON.stringify(makeBackupEnvelope('full', { [FISH_KEY]: '{}' }, {}))
  await assert.rejects(
    saveVerifiedBackupFile({ ...deps, name: '栖间-整体-新.json', content: badPayload }),
    /核心数据损坏/)
  assert.equal(files.get('栖间-整体-旧.json'), '旧份原文')
  assert.equal(files.has('栖间-整体-新.json'), false, '坏核心键新份已清理，不冒充恢复点')
})

// ── P2 legacy 镜像复活已删助手 ──
test('P2 legacy 双0镜像合并：已删助手数据不复活，旧名键映射且即时镜像优先', async () => {
  const oldStorage = globalThis.localStorage
  try {
    __resetIdbStateForTests()
    const s = memStorage({
      'ai-home.local.state': JSON.stringify({
        version: 3,
        assistants: [{ id: 'assistant-yanweixi', name: '晏未晞' }],
        memory: { 'assistant-yanweixi': '快照记忆', 'assistant-yanshuo': '已删助手快照记忆' },
        characters: { 'assistant-yanshuo': { name: '言朔', description: '已删角色卡' } },
      }),
      'ai-home.memory': JSON.stringify({ '晏未晞': '即时镜像记忆', 'assistant-yanshuo': '已删助手镜像记忆' }),
    })
    globalThis.localStorage = s
    await warmupIdbState(s)
    const state = (await readLocalState(s)).state
    assert.deepEqual(state.memory, { 'assistant-yanweixi': '即时镜像记忆' },
      '已删助手 memory 不复活，旧名键映射到 id 且镜像优先')
    assert.deepEqual(state.characters, {}, '已删助手角色卡不复活')
  } finally {
    __resetIdbStateForTests()
    globalThis.localStorage = oldStorage
  }
})

// ── P2-7 legacy 镜像 prune 名单滞后不裁第三助手 ──
test('P2-7 名单滞后：只在镜像侧的第三助手数据保留，快照侧已删残留仍裁', async () => {
  const oldStorage = globalThis.localStorage
  const read = async seed => {
    // fake IDB 跨测残留会让 generation 变新、legacy 双 0 形态消失，先删库隔离。
    await new Promise(resolve => {
      const req = indexedDB.deleteDatabase('qijian-idb-state')
      req.onsuccess = req.onerror = req.onblocked = () => resolve()
    })
    __resetIdbStateForTests()
    const s = memStorage(seed)
    globalThis.localStorage = s
    await warmupIdbState(s)
    return (await readLocalState(s)).state
  }
  try {
    // 第三位助手已建记忆/角色卡进即时镜像，快照名单还没更新
    // （legacy 双 0）：镜像侧独有的键不许被名单裁掉。
    let state = await read({
      'ai-home.local.state': JSON.stringify({
        version: 3,
        assistants: [{ id: 'assistant-yanweixi', name: '晏未晞' }, { id: 'assistant-yanshuo', name: '言朔' }],
        memory: { 'assistant-yanweixi': '晏记忆', 'assistant-yanshuo': '朔记忆' },
        characters: { 'assistant-yanweixi': { name: '晏未晞' } },
      }),
      'ai-home.memory': JSON.stringify({
        'assistant-yanweixi': '晏记忆', 'assistant-yanshuo': '朔记忆', 'assistant-third': '第三位新记忆',
      }),
      'ai-home.characters': JSON.stringify({
        'assistant-yanweixi': { name: '晏未晞' }, 'assistant-third': { name: '第三位' },
      }),
    })
    assert.equal(state.memory['assistant-third'], '第三位新记忆', '名单滞后不裁第三助手记忆')
    assert.deepEqual(state.characters['assistant-third'], { name: '第三位' }, '名单滞后不裁第三助手角色卡')

    // 逐字段判来源：同一已删 id 在 memory 只剩镜像残留（镜像比
    // 快照新，保留待名单对齐）、在 characters 是快照侧残留（裁）。
    state = await read({
      'ai-home.local.state': JSON.stringify({
        version: 3,
        assistants: [{ id: 'assistant-yanweixi', name: '晏未晞' }],
        memory: { 'assistant-yanweixi': '晏记忆' },
        characters: { 'assistant-yanweixi': { name: '晏未晞' }, 'assistant-yanshuo': { name: '言朔' } },
      }),
      'ai-home.memory': JSON.stringify({ 'assistant-yanweixi': '晏记忆', 'assistant-yanshuo': '镜像残留记忆' }),
    })
    assert.equal(state.memory['assistant-yanshuo'], '镜像残留记忆', '只在镜像侧的键保留，不跨字段借删')
    assert.equal(state.characters['assistant-yanshuo'], undefined, '快照侧已删残留仍裁，不复活')
  } finally {
    __resetIdbStateForTests()
    globalThis.localStorage = oldStorage
  }
})

// ── P2 工具策略损坏修复入口 ──
test('P2 工具策略损坏：GET/PUT 明示 code，确认修复保留原文后重置，未确认不改', async () => {
  const { localHandle } = await import('../src/localBackend.mjs')
  const oldStorage = globalThis.localStorage
  try {
    const corrupt = '[{"person":"a","tool":"t","mode":"invalid"}]'
    const s = memStorage({ 'ai-home.local.policies': corrupt })
    globalThis.localStorage = s
    const get = () => localHandle('/api/agent/policies?person=a', { method: 'GET' })
    const putPolicy = () => localHandle('/api/agent/policies', {
      method: 'PUT', body: JSON.stringify({ person: 'a', tool: 't', mode: 'deny' }),
    })
    const repair = body => localHandle('/api/agent/policies/repair', { method: 'POST', body: JSON.stringify(body) })

    let r = await get()
    assert.equal(r.status, 409)
    assert.equal((await r.json()).code, 'policy-corrupt')
    r = await putPolicy()
    assert.equal(r.status, 409, '普通 PUT 仍 fail-closed')
    r = await repair({})
    assert.equal(r.status, 400, '未确认不重置')
    assert.equal(s.getItem('ai-home.local.policies'), corrupt)

    r = await repair({ acknowledged: true })
    assert.equal(r.status, 200, JSON.stringify(await r.clone().json().catch(() => null)))
    assert.equal(s.getItem('ai-home.local.policies.corrupt-backup'), corrupt, '原文保留')
    assert.deepEqual(await (await get()).json(), { policies: [] })
    assert.equal((await putPolicy()).status, 200, '修复后可重新设置')
    assert.deepEqual(await (await get()).json(), { policies: [{ tool: 't', mode: 'deny' }] })

    // 原文保留失败（配额）拒绝重置，不毁唯一原文
    const s2 = memStorage({ 'ai-home.local.policies': corrupt }, { failKeys: k => k.includes('.corrupt-backup') })
    globalThis.localStorage = s2
    r = await repair({ acknowledged: true })
    assert.equal(r.status, 409)
    assert.equal(s2.getItem('ai-home.local.policies'), corrupt)
  } finally { globalThis.localStorage = oldStorage }
})

// ── P2 恢复闸假成功/重复注入 ──
test('P2 reindex 状态落盘失败如实报 persisted:false，写闸期间不启动不假成功', async () => {
  const store = { read: async () => [], write: async () => {} }
  const quotaStorage = memStorage({}, { failKeys: () => true })
  const started = await runMemorySelfTool('memory_reindex', { operation: 'start' },
    { assistantId: 'scan77-reindex-a', store, storage: quotaStorage, awaitReindex: true })
  assert.equal(started.ok, true)
  assert.equal(started.job.status, 'done')
  assert.equal(started.job.persisted, false, '状态没落盘必须明示')
  assert.match(started.note, /未能落盘/)
  const status = await runMemorySelfTool('memory_reindex', { operation: 'status' },
    { assistantId: 'scan77-reindex-a', store, storage: quotaStorage })
  assert.equal(status.job.status, 'done', '本会话 status 查得到，不报无任务')
  assert.equal(status.job.persisted, false)

  const release = acquireRestoreWriteGate('备份恢复')
  try {
    const gated = await runMemorySelfTool('memory_reindex', { operation: 'start' },
      { assistantId: 'scan77-reindex-b', store, storage: memStorage() })
    assert.equal(gated.ok, false)
    assert.equal(gated.job.status, 'not-started')
  } finally { release() }
})

test('P2 梦痕消耗标记写不进就不注入，不重复注入；能写时只注入一次', () => {
  const now = Date.now()
  const notes = [{ id: 'dream-1', nonFactual: true, createdAt: now - 3600000, summary: '梦见窗边下雨' }]
  const quotaStorage = memStorage({}, { failKeys: () => true })
  assert.equal(takeDreamTrace(notes, { now, assistantId: 'a', storage: quotaStorage }), null)
  assert.equal(takeDreamTrace(notes, { now, assistantId: 'a', storage: quotaStorage }), null,
    '标记写不进时反复调用也不重复注入')
  const s = memStorage()
  assert.ok(takeDreamTrace(notes, { now, assistantId: 'a', storage: s }))
  assert.equal(takeDreamTrace(notes, { now, assistantId: 'a', storage: s }), null, '消耗后不再注入')
})

test('P2 原生备份桥无响应/异常不假报 cleanupHandled', () => {
  const oldBridge = globalThis.AiHomeSystem
  try {
    globalThis.AiHomeSystem = { status: () => '{}', saveBackup: () => 'not-json' }
    assert.equal(saveBackupFile('x.json', '{}').cleanupHandled, false)
    globalThis.AiHomeSystem = { status: () => '{}', saveBackup: () => { throw new Error('bridge down') } }
    assert.equal(saveBackupFile('x.json', '{}').cleanupHandled, false)
    delete globalThis.AiHomeSystem
    assert.equal(saveBackupFile('x.json', '{}').cleanupHandled, true, '桥不可用没建文件，清理口径成立')
  } finally {
    if (oldBridge === undefined) delete globalThis.AiHomeSystem
    else globalThis.AiHomeSystem = oldBridge
  }
})

// ── P2 备份 saveRunState 备忘 / 容量腾挪 ──
const DAY = 86400000
const t0 = Date.parse('2026-12-24T09:00:00+08:00')
const backupDeps = (storage, files, extra = {}) => ({
  storage, people: ['a'], available: () => true,
  list: () => [...files].map(([name, f]) => ({ name, size: f.content.length, modifiedAt: f.modifiedAt })),
  save: (name, content) => { files.set(name, { content, modifiedAt: t0 }); return { ok: true, name } },
  read: name => ({ ok: files.has(name), content: files.get(name)?.content }),
  remove: name => files.delete(name),
  build: async () => makeBackupEnvelope('full', { 'ai-home.conversations': '{}' }, {}),
  ...extra,
})

test('P2 备份状态落盘失败：本会话备忘到期判断，不重复全量收集', async () => {
  const storage = memStorage({}, { failKeys: k => k === BACKUP_PLAN_STATE_KEY })
  const files = new Map()
  let buildCalls = 0
  const deps = backupDeps(storage, files, {
    build: async () => { buildCalls++; return makeBackupEnvelope('full', { 'ai-home.conversations': '{}' }, {}) },
  })
  const first = await runBackupPlan({ ...deps, now: t0 })
  assert.equal(first.saved.length, 1)
  assert.match(first.warning || '', /状态未能保存/)
  const second = await runBackupPlan({ ...deps, now: t0 + 3600000 })
  assert.equal(second.skipped, 'not-due', JSON.stringify(second))
  assert.equal(buildCalls, 1, '状态写不进也不每查全量收集哈希')
})

test('P2 容量腾挪只删已被已验证完整点取代的过期增量；无完整点不删', async () => {
  const weeklyContent = await buildBundle({
    mode: 'weekly',
    categories: splitFullPayload(makeBackupEnvelope('full', { 'ai-home.conversations': '{}' }, {})),
  })
  const weeklyName = '栖间-自动备份-每周-2026-12-16-090000.json'
  const dailyOld = '栖间-自动备份-每日-2026-12-15-090000.json'
  const dailyNewer = '栖间-自动备份-每日-2026-12-16-120000.json'

  const files = new Map([
    [weeklyName, { content: weeklyContent, modifiedAt: t0 - 8 * DAY }],
    [dailyOld, { content: 'old-daily', modifiedAt: t0 - 9 * DAY }],
    [dailyNewer, { content: 'newer-daily', modifiedAt: t0 - 7.5 * DAY }],
  ])
  let saveCalls = 0
  const removed = []
  let removedBeforeRetry = null
  const deps = backupDeps(memStorage(), files, {
    save: (name, content) => {
      saveCalls++
      if (saveCalls === 1) return { ok: false, error: '手机存储空间不足' }
      removedBeforeRetry = [...removed]
      files.set(name, { content, modifiedAt: t0 })
      return { ok: true, name }
    },
    remove: name => { removed.push(name); return files.delete(name) },
  })
  const result = await runBackupPlan({ ...deps, now: t0, forceMode: 'weekly' })
  assert.equal(result.saved.length, 1)
  // 验证前腾挪只删完整点之前的过期增量；新份验证后的正常轮换
  // 删过期增量不在此列（那时已有新完整点）。
  assert.deepEqual((removedBeforeRetry || []).filter(n => n.includes('每日')), [dailyOld],
    '验证前只腾完整点之前的过期增量，完整点之后的增量保留到验证后')

  // 没有已验证完整点：过期增量一份不删，备份失败明示
  const files2 = new Map([[dailyOld, { content: 'only-daily', modifiedAt: t0 - 9 * DAY }]])
  const removed2 = []
  const deps2 = backupDeps(memStorage(), files2, {
    save: () => ({ ok: false, error: '手机存储空间不足' }),
    remove: name => { removed2.push(name); return files2.delete(name) },
  })
  await assert.rejects(runBackupPlan({ ...deps2, now: t0, forceMode: 'weekly' }), /空间不足|写入失败/)
  assert.deepEqual(removed2.filter(n => n === dailyOld), [], '无完整点时验证前不删增量')
  assert.ok(files2.has(dailyOld))
})

// ── P2 assetStore 尾写复查闸 ──
test('P2 assetStore 保存尾部删 legacy 键前复查写闸，闸内不删', async () => {
  const oldStorage = globalThis.localStorage
  try {
    __resetAssetStoreForTests()
    let releaseGate = null
    const s = memStorage({ 'ai-home.customAssets': JSON.stringify({ background: 'legacy-bg' }) })
    const rawSet = s.setItem
    let fingerprintWrites = 0
    s.setItem = (k, v) => {
      rawSet(k, v)
      // 故障注入：保存前严格读取先写一次指纹戳，IDB 落盘后尾部
      // 再写一次——第二次写时恢复开始，尾删 legacy 必须复查闸。
      if (k === CUSTOM_ASSETS_FINGERPRINT_KEY && ++fingerprintWrites === 2 && !releaseGate)
        releaseGate = acquireRestoreWriteGate('备份恢复')
    }
    globalThis.localStorage = s
    assert.equal(await saveCustomAssets({ background: 'new-bg' }), 'saved')
    assert.ok(releaseGate, '故障注入已触发')
    assert.notEqual(s.getItem('ai-home.customAssets'), null, '写闸期间尾部不删 legacy 键拼代')
    releaseGate(); releaseGate = null
    s.setItem = rawSet
    assert.equal(await saveCustomAssets({ background: 'new-bg-2' }), 'saved')
    assert.equal(s.getItem('ai-home.customAssets'), null, '闸解除后下次保存清理 legacy')
  } finally {
    __resetAssetStoreForTests()
    globalThis.localStorage = oldStorage
  }
})
