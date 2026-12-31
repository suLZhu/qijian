import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import 'fake-indexeddb/auto'
import { indexedDB as fakeIndexedDB } from 'fake-indexeddb'
import {
  STATE_NEWER_KEY, idbDelete, idbGet, idbSet, idbStateWarmed, markStateReadDelivered, mergeColdHeavyText,
  readHeavyLocal, readLocalState, stateStorageError, warmupIdbState,
  writeHeavyLocal, writeLocalState, __resetIdbStateForTests,
} from '../src/idbStateStore.mjs'
import { readWorkflows, WORKFLOW_STORAGE_KEY } from '../src/workflows.mjs'
import { propagateDestroy } from '../src/destroyPropagation.mjs'
import { blankMemoryState, appendRecord } from '../src/memoryCore.mjs'
import { saveCoreState, readCoreState } from '../src/memoryCoreStore.mjs'

// R1 合成实验：预热闸扩到全部重键。冷启动（真值只在 IDB、缓存空、
// 未预热）读-改-写不丢旧数据也不丢新改动；首次创建不误拦；
// 预热/IDB 失败不永久静默只读。

const CIRCLE = 'ai-home.companionCircle.chat.v1.["yan","shuo"]'
function memStorage(entries = {}) {
  const m = new Map(Object.entries(entries))
  return {
    get length() { return m.size },
    key: i => [...m.keys()][i] ?? null,
    getItem: k => m.get(String(k)) ?? null,
    setItem: (k, v) => { m.set(String(k), String(v)) },
    removeItem: k => { m.delete(String(k)) },
  }
}
async function seedIdb(entries) {
  __resetIdbStateForTests()
  globalThis.localStorage = memStorage()
  for (const [key, value] of Object.entries(entries)) await idbSet('local:' + key, value)
  __resetIdbStateForTests() // 冷启动：缓存空、未预热，真值只在 IDB
  globalThis.localStorage = memStorage()
  assert.equal(idbStateWarmed(), false)
}
const msg = (id, text) => ({ id, at: '2026-12-22T10:00:00.000Z', authorId: null, authorName: '顾惟', text })

test('R1 冷启动群聊发消息（小值）：预热后旧历史与新消息都在', async () => {
  await seedIdb({ [CIRCLE]: JSON.stringify([msg('old1', '昨天的话')]) })
  assert.equal(readHeavyLocal(CIRCLE), null) // 冷读空，不代表真没历史
  const where = await writeHeavyLocal(CIRCLE, JSON.stringify([msg('new1', '冷启动新消息')]))
  assert.equal(where, 'indexed')
  // 合并结果立刻同步可读，不必等预热。
  assert.deepEqual(JSON.parse(readHeavyLocal(CIRCLE)).map(r => r.id), ['old1', 'new1'])
  await warmupIdbState()
  assert.deepEqual(JSON.parse(readHeavyLocal(CIRCLE)).map(r => r.id), ['old1', 'new1'])
  assert.deepEqual(JSON.parse((await idbGet('local:' + CIRCLE)).text).map(r => r.id), ['old1', 'new1']) // IDB 镜像 envelope {v,text}
})

test('R1 冷启动群聊大值写：不整包覆盖 IDB 真历史', async () => {
  await seedIdb({ [CIRCLE]: JSON.stringify([msg('old1', '昨天的话')]) })
  const big = JSON.stringify([msg('new-big', 'x'.repeat(300_000))])
  assert.equal(await writeHeavyLocal(CIRCLE, big), 'indexed')
  const rows = JSON.parse((await idbGet('local:' + CIRCLE)).text)
  assert.deepEqual(rows.map(r => r.id), ['old1', 'new-big'])
})

test('R1 冷启动建工作流：预热后旧工作流与新工作流都在', async () => {
  const old = [{ id: 'wf-old', assistantId: 'yan', name: '旧工作流', enabled: true,
    trigger: { type: 'manual' }, steps: [{ id: 's1', type: 'fixed', text: 'hi' }], createdAt: 1, updatedAt: 1 }]
  await seedIdb({ [WORKFLOW_STORAGE_KEY]: JSON.stringify(old) })
  assert.deepEqual(readWorkflows(), []) // 冷读空
  // 旧工作流写入口已删；冷写合并语义用重键直写验证（迁移停用旧条目走这条路）。
  await writeHeavyLocal(WORKFLOW_STORAGE_KEY, JSON.stringify([{ id: 'wf-new', assistantId: 'yan', name: '冷启动新工作流', enabled: true,
    trigger: { type: 'manual' }, steps: [{ id: 's1', type: 'fixed', text: 'yo' }], createdAt: 2, updatedAt: 2 }]))
  await warmupIdbState() // 队列串行：合并写先落盘，预热随后
  assert.deepEqual(readWorkflows().map(r => r.id), ['wf-old', 'wf-new'])
})

test('R1 记忆镜像冷 flush：空 map 不盖真条目，新条目并集', async () => {
  const key = 'ai-home.memoryEntries'
  await seedIdb({ [key]: JSON.stringify({ yan: [{ id: 'm1', title: '旧记忆' }] }) })
  // App 初始空状态的防抖 flush：空数组不得盖掉真条目。
  await writeHeavyLocal(key, JSON.stringify({ yan: [], shuo: [] }))
  assert.deepEqual(JSON.parse(readHeavyLocal(key)), { yan: [{ id: 'm1', title: '旧记忆' }] })
  await writeHeavyLocal(key, JSON.stringify({ yan: [{ id: 'm2', title: '新记忆' }] }))
  assert.deepEqual(JSON.parse(readHeavyLocal(key)).yan.map(r => r.id), ['m1', 'm2'])
  await warmupIdbState()
  assert.deepEqual(JSON.parse(readHeavyLocal(key)).yan.map(r => r.id), ['m1', 'm2'])
})

test('R1 首次创建不误拦：IDB 与本机都真没有时照常落盘', async () => {
  __resetIdbStateForTests()
  globalThis.localStorage = memStorage()
  await idbDelete('local:' + CIRCLE)
  await idbDelete('local:' + WORKFLOW_STORAGE_KEY)
  __resetIdbStateForTests()
  globalThis.localStorage = memStorage()
  assert.equal(idbStateWarmed(), false)
  assert.equal(await writeHeavyLocal(CIRCLE, JSON.stringify([msg('first', '第一条')])), 'local')
  assert.deepEqual(JSON.parse(localStorage.getItem(CIRCLE)).map(r => r.id), ['first'])
  await writeHeavyLocal(WORKFLOW_STORAGE_KEY, JSON.stringify([{ id: 'wf-first', assistantId: 'yan', name: '第一个工作流', enabled: true,
    trigger: { type: 'manual' }, steps: [{ id: 's1', type: 'fixed', text: 'hi' }], createdAt: 1, updatedAt: 1 }]))
  await warmupIdbState()
  assert.deepEqual(JSON.parse(readHeavyLocal(CIRCLE)).map(r => r.id), ['first'])
  assert.deepEqual(readWorkflows().map(r => r.id), ['wf-first'])
})

test('R1 本机小值是权威前任时冷写正常替换，不并集复活删除', async () => {
  __resetIdbStateForTests()
  globalThis.localStorage = memStorage()
  await idbDelete('local:' + CIRCLE)
  __resetIdbStateForTests()
  globalThis.localStorage = memStorage({ [CIRCLE]: JSON.stringify([msg('a', '甲'), msg('b', '乙')]) })
  // 同步读看得到本机值，删掉 b 的写回是正常后继。
  assert.equal(await writeHeavyLocal(CIRCLE, JSON.stringify([msg('a', '甲')])), 'local')
  assert.deepEqual(JSON.parse(readHeavyLocal(CIRCLE)).map(r => r.id), ['a'])
  await warmupIdbState()
  assert.deepEqual(JSON.parse(readHeavyLocal(CIRCLE)).map(r => r.id), ['a'])
})

test('R1 预热后删除照常生效，不被合并复活', async () => {
  await seedIdb({ [CIRCLE]: JSON.stringify([msg('old1', '昨天的话')]) })
  await warmupIdbState()
  assert.equal(idbStateWarmed(), true)
  assert.equal(await writeHeavyLocal(CIRCLE, '[]'), 'local')
  assert.equal(readHeavyLocal(CIRCLE), '[]')
  __resetIdbStateForTests()
  globalThis.localStorage = memStorage({ [CIRCLE]: '[]' })
  await warmupIdbState()
  assert.equal(readHeavyLocal(CIRCLE), '[]')
})

test('R1 快照冷保存：空大字段不盖 IDB 真大字段，缺失字段保留', async () => {
  __resetIdbStateForTests()
  globalThis.localStorage = memStorage()
  await idbSet('state.heavy', { fields: {
    memoryEntries: { yan: [{ id: 'm1', title: '旧记忆' }] },
    worldEntries: [{ id: 'w1', title: '世界书' }],
  }, updatedAt: null })
  __resetIdbStateForTests()
  globalThis.localStorage = memStorage()
  await writeLocalState({ version: 2, themePrefs: { theme: 'paper' }, memoryEntries: { yan: [] } })
  const { state } = await readLocalState()
  assert.deepEqual(state.memoryEntries, { yan: [{ id: 'm1', title: '旧记忆' }] })
  assert.deepEqual(state.worldEntries, [{ id: 'w1', title: '世界书' }])
  assert.deepEqual(state.themePrefs, { theme: 'paper' })
})

test('R1 预热/IDB 失败：合并类改动先落本机打标记，恢复预热自动合并；跳过类明示只读', async () => {
  await seedIdb({ [CIRCLE]: JSON.stringify([msg('old1', '昨天的话')]) })
  const storage = globalThis.localStorage
  globalThis.indexedDB = {
    open() {
      const req = {}
      queueMicrotask(() => { req.error = new Error('IDB 暂时不可用'); req.onerror?.() })
      return req
    },
  }
  try {
    __resetIdbStateForTests()
    globalThis.localStorage = storage
    const status = await warmupIdbState()
    assert.equal(status.ok, false)
    assert.equal(status.backupSafe, false)
    assert.equal(idbStateWarmed(), false)
    // 合并类：改动不丢，先落本机 + newer 标记 + 错误明示。
    const where = await writeHeavyLocal(CIRCLE, JSON.stringify([msg('new1', '失败期间的新消息')]))
    assert.equal(where, 'local-fallback')
    assert.deepEqual(JSON.parse(storage.getItem(CIRCLE)).map(r => r.id), ['new1'])
    assert.deepEqual(JSON.parse(storage.getItem(STATE_NEWER_KEY)), [CIRCLE])
    assert.match(stateStorageError(storage), /暂时无法读取/)
    // 跳过类（小手机）：空读派生值不写任何地方，只读明示。
    assert.equal(await writeHeavyLocal('ai-home.miniPhone.v1', '{"spaces":{}}'), 'skipped-unwarmed')
    assert.equal(storage.getItem('ai-home.miniPhone.v1'), null)
    assert.match(stateStorageError(storage), /小手机暂时只读/)
  } finally {
    globalThis.indexedDB = fakeIndexedDB
  }
  // IDB 恢复：预热把本机新值与 IDB 真历史合并，标记清除。
  __resetIdbStateForTests()
  globalThis.localStorage = storage
  const recovered = await warmupIdbState()
  assert.equal(recovered.ok, true)
  assert.equal(idbStateWarmed(), true)
  assert.deepEqual(JSON.parse(readHeavyLocal(CIRCLE)).map(r => r.id), ['old1', 'new1'])
  assert.equal(storage.getItem(STATE_NEWER_KEY), null)
  assert.equal(storage.getItem(CIRCLE), null) // 已合并落回 IDB
})

test('R1 销毁清理 core：已销毁条目 scrub 且墓碑留存不复活', async () => {
  const storage = globalThis.localStorage
  let state = blankMemoryState()
  state = appendRecord(state, { text: '他怕猫', level: 'L1', legacyId: 'm-del' }).state
  state = appendRecord(state, { text: '他喜欢喝茶', level: 'L1', legacyId: 'm-keep' }).state
  saveCoreState('yan', state, storage)
  const result = await propagateDestroy('yan', { id: 'm-del', legacyId: 'm-del', text: '他怕猫' }, { storage, people: ['yan'] })
  assert.ok(result)
  const after = readCoreState('yan', storage)
  assert.deepEqual(after.records.map(r => r.legacyId), ['m-keep'])
  assert.ok(after.tombstones.length >= 1)
})

test('R1 合并原语：文本冲突保留两边、空值不盖真值、非 JSON 冲突拒绝合并', () => {
  assert.equal(mergeColdHeavyText('{"yan":"旧记忆文本"}', '{"yan":""}'), '{"yan":"旧记忆文本"}')
  assert.equal(JSON.parse(mergeColdHeavyText('{"yan":"旧记忆"}', '{"yan":"新补充"}')).yan, '旧记忆\n新补充')
  assert.equal(mergeColdHeavyText('不是JSON的旧值', '也不是JSON的新值'), null)
  assert.equal(mergeColdHeavyText('不是JSON的旧值', '[]'), '不是JSON的旧值')
})

test('R1 接线：合并广播重读、恢复先等预热、小手机失败提示重试', () => {
  const circle = readFileSync(new URL('../src/CompanionCircle.tsx', import.meta.url), 'utf8')
  // 群聊已迁入独立聊天专库，公共日历走小键；通用旧 rows hook 已退役。
  assert.match(circle, /window\.addEventListener\(GROUP_CHAT_EVENT/)
  const homeLife = readFileSync(new URL('../src/HomeLife.tsx', import.meta.url), 'utf8')
  assert.match(homeLife, /window\.addEventListener\(PUBLIC_CALENDAR_EVENT/)
  const workflows = readFileSync(new URL('../src/workflows.mjs', import.meta.url), 'utf8')
  assert.match(workflows, /HEAVY_LOCAL_MERGED_EVENT/)
  const restore = readFileSync(new URL('../src/backupRestore.mjs', import.meta.url), 'utf8')
  assert.match(restore, /await warmupIdbState\(storage\)/)
  const desktop = readFileSync(new URL('../src/PhoneDesktop.tsx', import.meta.url), 'utf8')
  assert.match(desktop, /小手机数据加载失败，房间暂时只读/)
  assert.match(desktop, /attemptWarmup/)
})

test('冷读窗内编辑世界书：id 全覆盖权威落盘不拼接旧正文，后续删除不复活', async () => {
  const key = 'ai-home.worldEntries'
  const before = [{ id: 'wb-a', title: '甲', content: '旧正文' }, { id: 'wb-b', title: '乙', content: '乙正文' }]
  __resetIdbStateForTests()
  globalThis.localStorage = memStorage({ [key]: JSON.stringify(before) })
  readHeavyLocal(key) // 冷读登记
  await warmupIdbState()
  markStateReadDelivered() // 进入 5 秒冷读收尾窗
  const edited = [{ ...before[0], content: '新正文' }, before[1]]
  assert.equal(await writeHeavyLocal(key, JSON.stringify(edited)), 'local')
  assert.deepEqual(JSON.parse(globalThis.localStorage.getItem(key)), edited)
  assert.deepEqual(JSON.parse(readHeavyLocal(key)), edited)
  // 全覆盖写已证明持有全量值：随后删除 wb-b 是真删除，不并集复活。
  assert.equal(await writeHeavyLocal(key, JSON.stringify([edited[0]])), 'local')
  assert.deepEqual(JSON.parse(readHeavyLocal(key)).map(r => r.id), ['wb-a'])
  // 合并原语：全覆盖返回 incoming 原文；缺 id 仍并集保真条目。
  assert.equal(mergeColdHeavyText(JSON.stringify(before), JSON.stringify(edited)), JSON.stringify(edited))
  const partial = JSON.parse(mergeColdHeavyText(JSON.stringify(before), JSON.stringify([{ ...before[0], content: '又改' }])))
  assert.deepEqual(partial.map(r => r.id), ['wb-a', 'wb-b'])
})
