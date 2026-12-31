import test from 'node:test'
import assert from 'node:assert/strict'
import 'fake-indexeddb/auto'
import {
  STATE_KEY, STATE_MARKER_KEY, idbEstimate, idbGet, readHeavyLocal,
  readLocalState, stripMirroredHeavyFields, warmupIdbState, writeHeavyLocal, writeLocalState,
  __resetIdbStateForTests,
} from '../src/idbStateStore.mjs'
import { localHandle } from '../src/localBackend.mjs'
import { buildBackupPayload } from '../src/backupService.mjs'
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

test('旧 localStorage 数据自动迁移至 IndexedDB：大字段迁出、轻字段同步留、结构同构', async () => {
  __resetIdbStateForTests()
  const legacy = {
    version: 2,
    themePrefs: { theme: 'paper' },
    assistants: [{ id: 'assistant-yanweixi', name: '晏未晞' }],
    timeZone: 'Asia/Shanghai',
    conversations: { 'assistant-yanweixi': [{ id: 'c1', title: '旧聊天', messages: [{ role: 'user', content: '别丢我' }] }] },
    memoryEntries: { 'assistant-yanweixi': [{ id: 'm1', title: '记忆', content: '长期记忆' }] },
    worldEntries: [{ id: 'w1', title: '世界书', content: '条目' }],
    projects: [{ id: 'p1', title: '项目' }],
  }
  globalThis.localStorage = memStorage({ [STATE_KEY]: JSON.stringify(legacy) })

  const status = await warmupIdbState()
  assert.equal(status.ok, true)
  assert.equal(status.migrated, true)
  // localStorage 只剩轻量子集：主题/助手/时区同步可读，大字段已迁出。
  const light = JSON.parse(localStorage.getItem(STATE_KEY))
  // 轻字段原子带快照 generation（P1-15 双槽仲裁），对外剥离。
  assert.equal(typeof light.__qijianGeneration, 'number')
  delete light.__qijianGeneration
  assert.deepEqual(light, {
    version: 2,
    themePrefs: { theme: 'paper' },
    assistants: legacy.assistants,
    timeZone: 'Asia/Shanghai',
  })
  assert.equal(localStorage.getItem(STATE_MARKER_KEY), 'indexed')
  // 迁移读回校验成功后保险槽已清，不留残余整份副本（阶段2）。
  assert.equal(await idbGet('state.legacyBackup'), undefined)
  // GET /api/state 合并返回与旧结构 100% 同构。
  const got = await (await localHandle('/api/state')).json()
  assert.deepEqual(got.state, legacy)
  // 瘦备份：聊天/记忆镜像+名册随包，快照整键/主题/世界书不进。
  const payload = await buildBackupPayload('full', ['assistant-yanweixi'], {
    localMode: true,
    collectMemorySnapshot: async () => ({ memories: [], emotions: [] }),
    collectIndexed: async () => ({}),
    collectAlbum: async () => ({ rows: [], assets: [] }),
  })
  assert.equal(payload.data.slim, 1)
  assert.deepEqual(JSON.parse(payload.data.local['ai-home.conversations']), legacy.conversations)
  assert.deepEqual(JSON.parse(payload.data.local['ai-home.memoryEntries']), legacy.memoryEntries)
  assert.equal(payload.data.roster.assistants[0].name, '晏未晞')
  assert.equal(payload.data.local[STATE_KEY], undefined)
  assert.ok(!JSON.stringify(payload.data.local).includes('世界书'))
  assert.equal(payload.data.local[STATE_MARKER_KEY], undefined)
})

test('超 5MB 大快照正常读写：解除 4.5MB 上限且不进 localStorage', async () => {
  const big = '史'.repeat(4_600_000) // UTF-16 约 5.6MB
  const state = {
    version: 2,
    themePrefs: { theme: 'night' },
    conversations: { 'assistant-yanshuo': [{ id: 'big', title: '大聊天', messages: [{ role: 'assistant', content: big }] }] },
    worldEntries: [{ id: 'w-big', title: '大世界书', content: '界'.repeat(600_000) }],
  }
  assert.ok(JSON.stringify(state).length > 5_000_000)
  const put = await localHandle('/api/state', { method: 'PUT', body: JSON.stringify({ state }) })
  assert.equal(put.status, 200)
  // localStorage 里只有轻量子集，远低于配额。
  assert.ok(localStorage.getItem(STATE_KEY).length < 10_000)
  const got = await (await localHandle('/api/state')).json()
  // 阶段2：快照聊天字段删写路，PUT 带的 conversations 不再落快照
  // （聊天只写专库）；大字段 worldEntries 照常冷热分离。
  assert.notEqual(got.state.conversations?.['assistant-yanshuo']?.[0]?.messages?.[0]?.content, big)
  assert.equal(got.state.worldEntries[0].content.length, 600_000)
  assert.equal(got.state.themePrefs.theme, 'night')
  const estimate = await idbEstimate()
  assert.ok(estimate.usage > 0)
})

test('大镜像键 spill 进 IndexedDB 并可同步读回；备份恢复大快照不爆 localStorage', async () => {
  const bigWorld = JSON.stringify([{ id: 'w', content: '书'.repeat(300_000) }])
  const where = await writeHeavyLocal('ai-home.worldEntries', bigWorld)
  assert.equal(where, 'indexed')
  assert.equal(localStorage.getItem('ai-home.worldEntries'), null)
  assert.equal(readHeavyLocal('ai-home.worldEntries'), bigWorld)

  // 恢复一份含大快照+大镜像键的整体备份：大体积部分落 IndexedDB，
  // 同步 persist 只写轻量，恢复后 GET 仍是完整结构；失败可回滚。
  const restored = {
    version: 2,
    themePrefs: { theme: 'forest' },
    conversations: { 'assistant-yanweixi': [{ id: 'r1', messages: [{ role: 'user', content: '恢复后' }] }] },
  }
  await executeBackupRestore({
    storage: localStorage,
    local: { [STATE_KEY]: JSON.stringify(restored), 'ai-home.worldEntries': bigWorld },
    applyIndexed: async () => async () => {},
    syncServer: async () => {},
  })
  { const light = JSON.parse(localStorage.getItem(STATE_KEY)); assert.equal(typeof light.__qijianGeneration, 'number'); delete light.__qijianGeneration; assert.equal(light.version,2); assert.deepEqual(light.themePrefs,{ theme: 'forest' }); assert.equal(light.conversations,undefined) }
  const { state } = await readLocalState()
  assert.deepEqual(state.themePrefs,restored.themePrefs)
  assert.ok(state.conversations['assistant-yanweixi'].some(c=>c.id==='r1'&&c.messages[0].content==='恢复后'))
  assert.equal(readHeavyLocal('ai-home.worldEntries'), bigWorld)

  await assert.rejects(executeBackupRestore({
    storage: localStorage,
    local: { [STATE_KEY]: JSON.stringify({ version: 2, conversations: { x: [] } }) },
    applyIndexed: async () => async () => {},
    syncServer: async () => { throw new Error('fixture failure') },
  }), /fixture failure/)
  // 回滚后仍是恢复成功那一代，未被失败恢复污染。
  const after = await readLocalState()
  assert.deepEqual(after.state, state)
  // 恢复成功后真机必 reload（committed 标记随页面重建清零）；
  // 后续测试模拟 reload 后继续写。
  clearRestoreCommittedForTests()
})

test('writeLocalState 直写与迁移幂等：重复预热不重复迁移、不丢字段', async () => {
  await writeLocalState({ version: 2, themePrefs: { theme: 'paper' }, memory: { a: '记住' } })
  const again = await warmupIdbState()
  assert.equal(again.ok, true)
  const { state } = await readLocalState()
  assert.deepEqual(state, { version: 2, themePrefs: { theme: 'paper' }, memory: { a: '记住' } })
})

test('启动去重：已有镜像的大字段不走 settingsOnly 往返，缺镜像的仍返回', async () => {
  await writeLocalState({ version: 2, themePrefs: { theme: 'paper' },
    memoryEntries: { a: [{ id: 'm1' }] }, projects: [{ id: 'p1' }] })
  await writeHeavyLocal('ai-home.memoryEntries', JSON.stringify({ a: [{ id: 'm1' }] }))
  const { state } = await readLocalState()
  const settings = stripMirroredHeavyFields(state)
  assert.equal(settings.memoryEntries, undefined)
  assert.deepEqual(settings.projects, [{ id: 'p1' }])
  assert.deepEqual(settings.themePrefs, { theme: 'paper' })
})

test('lightOnly 保存只写轻字段：大字段原样保留不被清空', async () => {
  await writeLocalState({ version: 2, themePrefs: { theme: 'paper' },
    memoryEntries: { a: [{ id: 'keep-me' }] }, worldEntries: [{ id: 'w-keep' }] })
  const put = await localHandle('/api/state', { method: 'PUT',
    body: JSON.stringify({ state: { version: 2, themePrefs: { theme: 'night' } }, lightOnly: true }) })
  assert.equal(put.status, 200)
  const { state } = await readLocalState()
  assert.deepEqual(state.themePrefs, { theme: 'night' })
  assert.deepEqual(state.memoryEntries, { a: [{ id: 'keep-me' }] })
  assert.deepEqual(state.worldEntries, [{ id: 'w-keep' }])
  // 完整 GET 仍同构返回大字段。
  const got = await (await localHandle('/api/state')).json()
  assert.deepEqual(got.state.memoryEntries, { a: [{ id: 'keep-me' }] })
})
