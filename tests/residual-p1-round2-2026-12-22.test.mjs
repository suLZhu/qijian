// 残留 P1 两项回归（2026-12-22 复扫）：web_read fit 零正文死循环
// （limit 大/链接多/转义多时迭代砍法一刀砍空、nextOffset 原地打转）与
// applyIdbRestore 镜像键先落拼代（persist 轻字段前镜像以新戳落 IDB/
// 清 IDB，被杀重启恢复镜像盖旧快照或旧镜像凭新戳盖快照）。
// 先探针复现（四形态正文 0、镜像拼代）后修，这里固化修后断言。
// 真机未验，测试只证明代码层形态。
import test from 'node:test'
import assert from 'node:assert/strict'
import 'fake-indexeddb/auto'
import { fitWebReadResult, pageResult } from '../src/webRead.mjs'
import { executeBackupRestore } from '../src/backupRestore.mjs'
import { isWholeBackupKey } from '../src/backups.mjs'
import {
  applyIdbRestore, readHeavyLocal, readLocalState, RESTORE_MIRROR_COMMIT_KEY,
  warmupIdbState, writeHeavyLocal, writeLocalState, __resetIdbStateForTests,
} from '../src/idbStateStore.mjs'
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
async function freshStorage() {
  __resetIdbStateForTests()
  clearRestoreCommittedForTests()
  const storage = memStorage()
  globalThis.localStorage = storage
  await warmupIdbState(storage)
  return storage
}
async function restart(storage) {
  __resetIdbStateForTests()
  clearRestoreCommittedForTests()
  globalThis.localStorage = storage
  await warmupIdbState(storage)
}
const persistAll = (storage, values) => {
  for (const [key, value] of Object.entries(values))
    if (typeof value === 'string') storage.setItem(key, value)
}

const githubLinks = Array.from({ length: 30 }, (_, i) => ({
  text: 'src/components/some/deep/path/file-' + i + '.tsx',
  url: 'https://github.com/some-owner/some-repository/blob/main/src/components/some/deep/path/file-' + i + '.tsx',
}))
const prose = ('这是一个段落，包含“引用”和标点符号，讲页面正文内容。\n\n').repeat(1200)
const code = 'const x = "a\\\\b"; // \\"quote\\" and \\\\path\n'.repeat(1000)

test('P1-1 web_read fit 零正文形态：先牺牲链接保正文，nextOffset 必推进', () => {
  const forms = [
    // 群聊 4100 + limit=20000 + GitHub 30 链接（复扫实测正文 0）
    ['群聊4100+limit20000+GitHub30链接', 4100, 20000,
      { title: 'owner/repo', url: 'https://github.com/owner/repo', description: '', markdown: prose, links: githubLinks }, 1200],
    // 总量 1500 + 30 链接（复扫实测正文 0、链接留 21 条，顺序反了）
    ['总量1500+30链接', 1500, 6000,
      { title: '新闻页', url: 'https://example.com/news', description: '简介', markdown: prose, links: githubLinks }, 300],
    // 总量 1500 + limit=20000 普通散文（换行转义膨胀，复扫实测正文 0）
    ['总量1500+limit20000散文', 1500, 20000,
      { title: '长文', url: 'https://example.com/long', description: '', markdown: prose, links: [] }, 500],
    // 代码类正文引号/反斜杠/换行转义，limit=20000 时 1500 档归零
    ['代码转义1500+limit20000', 1500, 20000,
      { title: '源码', url: 'https://example.com/code', description: '', markdown: code, links: [] }, 100],
  ]
  for (const [name, cap, limit, full, minBody] of forms) {
    const fitted = fitWebReadResult(pageResult(full, 0, limit), cap)
    assert.ok(JSON.stringify(fitted).length <= cap, name + ' size ' + JSON.stringify(fitted).length)
    assert.ok(fitted.markdown.length >= minBody, name + ' body ' + fitted.markdown.length)
    assert.equal(fitted.nextOffset, fitted.offset + fitted.markdown.length, name)
    assert.ok(fitted.nextOffset > fitted.offset, name + ' 续读必推进')
    assert.match(fitted.continueHint, new RegExp('offset=' + fitted.nextOffset), name)
    assert.match(fitted.continueHint, /不要从头重读/, name + ' hint 引导')
    assert.match(fitted.continueHint, /不用改小 limit/, name + ' hint 引导')
    assert.equal(fitted.markdown, full.markdown.slice(0, fitted.markdown.length), name + ' 正文是原文前缀')
  }
  // 链接多时先牺牲链接：1500 档不再保 21 条链接饿死正文
  const squeezed = fitWebReadResult(pageResult(
    { title: '新闻页', url: 'https://example.com/news', description: '', markdown: prose, links: githubLinks }, 0, 6000), 1500)
  assert.ok(squeezed.links.length < 30, '链接被牺牲，留 ' + squeezed.links.length)
  assert.ok(squeezed.markdown.length > 0)
})

test('P1-1b web_read 三档 6000/4100/1500 续读不跳不重（散文+链接/代码转义）', () => {
  for (const [name, markdown, links] of [['散文+30链接', prose, githubLinks], ['代码转义', code, []]]) {
    for (const cap of [6000, 4100, 1500]) {
      let offset = 0, joined = '', rounds = 0
      while (offset < markdown.length && rounds < 500) {
        const fitted = fitWebReadResult(pageResult(
          { title: 't', url: 'https://example.com/x', description: '简介', markdown, links }, offset, 20000), cap)
        assert.ok(JSON.stringify(fitted).length <= cap, name + ' cap ' + cap)
        assert.ok(fitted.markdown.length > 0, name + ' cap ' + cap + ' offset ' + offset + ' 正文不为零')
        assert.equal(fitted.offset, offset)
        assert.equal(fitted.nextOffset, offset + fitted.markdown.length)
        joined += fitted.markdown
        offset = fitted.nextOffset
        rounds++
      }
      assert.equal(joined, markdown, name + ' cap ' + cap + ' 拼回原文不跳不重')
    }
  }
  // emoji 代理对不切半：交付末尾不是孤立高代理，续读拼回原文
  const emoji = '😀🎉'.repeat(5000)
  let offset = 0, joined = ''
  while (offset < emoji.length) {
    const fitted = fitWebReadResult(pageResult(
      { title: 't', url: 'https://example.com/e', description: '', markdown: emoji, links: [] }, offset, 20000), 1500)
    const last = fitted.markdown.charCodeAt(fitted.markdown.length - 1)
    assert.ok(!(last >= 0xd800 && last <= 0xdbff), '不切代理对')
    joined += fitted.markdown
    offset = fitted.nextOffset
  }
  assert.equal(joined, emoji)
  // 正文真空时才允许交付 0，且无续读提示、不死循环
  const empty = fitWebReadResult(pageResult(
    { title: 't', url: 'https://example.com/empty', description: '', markdown: '', links: githubLinks }, 0, 6000), 1500)
  assert.equal(empty.markdown.length, 0)
  assert.equal(empty.hasMore, false)
  assert.equal(empty.continueHint, undefined)
})

test('P1-1c 长 URL 超 cap：截断展示保正文推进，hint 指回原 url', () => {
  const full = { title: 't', url: 'https://example.com/' + 'a'.repeat(3000),
    description: '', markdown: prose, links: [] }
  const fitted = fitWebReadResult(pageResult(full, 0, 6000), 1500)
  assert.ok(JSON.stringify(fitted).length <= 1500, 'size ' + JSON.stringify(fitted).length)
  assert.ok(fitted.markdown.length > 0, '正文推进')
  assert.ok(fitted.nextOffset > 0)
  assert.match(fitted.url, /已截断/)
  assert.match(fitted.continueHint, /原 url/)
  assert.match(fitted.continueHint, new RegExp('offset=' + fitted.nextOffset))
})

const MIRROR = 'ai-home.worldEntries'
const largeMirror = id => JSON.stringify([{ id, pad: 'x'.repeat(300_000) }])
const smallMirror = id => JSON.stringify([{ id }])
const snapshot = (theme, id) => JSON.stringify({ version: 2, themePrefs: { theme }, worldEntries: [{ id }] })

test('P1-2 大镜像：persist 前被杀回旧完整代，persist 后轻重镜像同恢复代', async () => {
  const setup = async () => {
    const storage = await freshStorage()
    await writeLocalState({ version: 2, themePrefs: { theme: 'ONE' }, worldEntries: [{ id: 'snap-one' }] }, storage)
    await writeHeavyLocal(MIRROR, largeMirror('mirror-one'), storage)
    const { values } = await applyIdbRestore(storage, {
      'ai-home.local.state': snapshot('RESTORED', 'restored-snap'),
      [MIRROR]: largeMirror('restored-mirror'),
    })
    return { storage, values }
  }
  // persist 轻字段前被杀：不写 values，重启回旧完整代，恢复镜像不盖旧快照
  {
    const { storage } = await setup()
    await restart(storage)
    const state = (await readLocalState(storage)).state
    assert.equal(state.themePrefs.theme, 'ONE')
    assert.equal(JSON.parse(readHeavyLocal(MIRROR, storage))[0].id, 'mirror-one')
    assert.equal(state.worldEntries[0].id, 'mirror-one', '旧代镜像与旧快照同代，不拼恢复值')
  }
  // persist 完成（提交标记最后落）后、commit 前被杀：重启晋升暂存
  {
    const { storage, values } = await setup()
    persistAll(storage, values)
    await restart(storage)
    const state = (await readLocalState(storage)).state
    assert.equal(state.themePrefs.theme, 'RESTORED')
    assert.equal(JSON.parse(readHeavyLocal(MIRROR, storage))[0].id, 'restored-mirror')
    assert.equal(state.worldEntries[0].id, 'restored-mirror')
    assert.equal(storage.getItem(RESTORE_MIRROR_COMMIT_KEY), null, '提交标记晋升后清掉')
  }
})

test('P1-2b 小镜像：persist 前被杀旧镜像不凭新戳盖快照，persist 后同恢复代', async () => {
  const setup = async () => {
    const storage = await freshStorage()
    await writeHeavyLocal(MIRROR, smallMirror('mirror-old'), storage)
    // 快照后写、generation 比镜像戳新（避开同毫秒镜像胜的仲裁）：
    // 旧镜像本不该盖快照字段
    await new Promise(r => setTimeout(r, 3))
    await writeLocalState({ version: 2, themePrefs: { theme: 'ONE' }, worldEntries: [{ id: 'snap-newer' }] }, storage)
    const { values } = await applyIdbRestore(storage, {
      'ai-home.local.state': snapshot('RESTORED', 'restored-snap'),
      [MIRROR]: smallMirror('restored-small'),
    })
    return { storage, values }
  }
  {
    const { storage } = await setup()
    await restart(storage)
    const state = (await readLocalState(storage)).state
    assert.equal(state.themePrefs.theme, 'ONE')
    assert.equal(state.worldEntries[0].id, 'snap-newer', '旧镜像不凭恢复新戳盖快照')
    assert.equal(JSON.parse(readHeavyLocal(MIRROR, storage))[0].id, 'mirror-old')
  }
  {
    const { storage, values } = await setup()
    persistAll(storage, values)
    await restart(storage)
    const state = (await readLocalState(storage)).state
    assert.equal(state.themePrefs.theme, 'RESTORED')
    assert.equal(state.worldEntries[0].id, 'restored-small')
    assert.equal(JSON.parse(readHeavyLocal(MIRROR, storage))[0].id, 'restored-small')
  }
})

test('P1-2c 无快照镜像恢复：persist 前回旧代，persist 后同恢复代', async () => {
  const setup = async () => {
    const storage = await freshStorage()
    storage.setItem('ai-home.themePrefs', '{"theme":"ONE"}')
    await writeHeavyLocal(MIRROR, largeMirror('mirror-one'), storage)
    const { values } = await applyIdbRestore(storage, {
      'ai-home.themePrefs': '{"theme":"RESTORED"}',
      [MIRROR]: largeMirror('restored-mirror'),
    })
    return { storage, values }
  }
  {
    const { storage } = await setup()
    await restart(storage)
    assert.equal(storage.getItem('ai-home.themePrefs'), '{"theme":"ONE"}')
    assert.equal(JSON.parse(readHeavyLocal(MIRROR, storage))[0].id, 'mirror-one')
  }
  {
    const { storage, values } = await setup()
    persistAll(storage, values)
    await restart(storage)
    assert.equal(storage.getItem('ai-home.themePrefs'), '{"theme":"RESTORED"}')
    assert.equal(JSON.parse(readHeavyLocal(MIRROR, storage))[0].id, 'restored-mirror')
  }
})

test('P1-2d executeBackupRestore 提交镜像：成功后活镜像即恢复值，失败回滚旧代', async () => {
  const storage = await freshStorage()
  await writeLocalState({ version: 2, themePrefs: { theme: 'ONE' }, worldEntries: [{ id: 'snap-one' }] }, storage)
  await writeHeavyLocal(MIRROR, largeMirror('mirror-one'), storage)
  await executeBackupRestore({
    storage,
    local: { 'ai-home.local.state': snapshot('RESTORED', 'restored-snap'), [MIRROR]: largeMirror('restored-mirror') },
    applyIndexed: async () => async () => {},
    syncServer: async () => {},
  })
  // 不等 reload：提交已落，活镜像/快照同恢复代，提交标记已清
  assert.equal(JSON.parse(readHeavyLocal(MIRROR, storage))[0].id, 'restored-mirror')
  assert.equal(storage.getItem(RESTORE_MIRROR_COMMIT_KEY), null)
  await restart(storage)
  let state = (await readLocalState(storage)).state
  assert.equal(state.themePrefs.theme, 'RESTORED')
  assert.equal(state.worldEntries[0].id, 'restored-mirror')

  // syncServer 失败：persist+提交都已发生，回滚须把镜像/快照/标记全回旧代
  const storage2 = await freshStorage()
  await writeLocalState({ version: 2, themePrefs: { theme: 'ONE' }, worldEntries: [{ id: 'snap-one' }] }, storage2)
  await writeHeavyLocal(MIRROR, largeMirror('mirror-one'), storage2)
  await assert.rejects(executeBackupRestore({
    storage: storage2,
    local: { 'ai-home.local.state': snapshot('RESTORED', 'restored-snap'), [MIRROR]: largeMirror('restored-mirror') },
    applyIndexed: async () => async () => {},
    syncServer: async () => { throw new Error('服务器失败') },
  }), /服务器失败/)
  assert.equal(storage2.getItem(RESTORE_MIRROR_COMMIT_KEY), null, '回滚清提交标记')
  await restart(storage2)
  state = (await readLocalState(storage2)).state
  assert.equal(state.themePrefs.theme, 'ONE')
  assert.equal(JSON.parse(readHeavyLocal(MIRROR, storage2))[0].id, 'mirror-one')
  assert.equal(state.worldEntries[0].id, 'mirror-one')
  // 提交标记是本机内部键，不进备份
  assert.equal(isWholeBackupKey(RESTORE_MIRROR_COMMIT_KEY), false)
})

test('P1-2e 混合镜像同批暂存提交；恢复窗口预热重跑不拼代不丢暂存', async () => {
  const storage = await freshStorage()
  await writeLocalState({ version: 2, themePrefs: { theme: 'ONE' }, worldEntries: [{ id: 'snap-one' }] }, storage)
  await writeHeavyLocal(MIRROR, largeMirror('mirror-one'), storage)
  await writeHeavyLocal('ai-home.memory', smallMirror('memory-one'), storage)
  await writeHeavyLocal('ai-home.miniPhone.v1', JSON.stringify({ room: 'one' }), storage)
  const { values, commit } = await applyIdbRestore(storage, {
    'ai-home.local.state': snapshot('RESTORED', 'restored-snap'),
    [MIRROR]: largeMirror('restored-mirror'),
    'ai-home.memory': smallMirror('memory-restored'),
    'ai-home.miniPhone.v1': JSON.stringify({ room: 'restored' }),
  })
  // 提交前活读仍是旧完整代；预热重跑不丢暂存、不拼代
  assert.equal(JSON.parse(readHeavyLocal(MIRROR, storage))[0].id, 'mirror-one')
  await warmupIdbState(storage)
  let state = (await readLocalState(storage)).state
  assert.equal(state.themePrefs.theme, 'ONE')
  assert.ok(['snap-one', 'mirror-one'].includes(state.worldEntries[0].id), '旧代值，不拼恢复值')
  persistAll(storage, values)
  await commit()
  assert.equal(JSON.parse(readHeavyLocal(MIRROR, storage))[0].id, 'restored-mirror')
  assert.equal(JSON.parse(readHeavyLocal('ai-home.memory', storage))[0].id, 'memory-restored')
  assert.equal(JSON.parse(readHeavyLocal('ai-home.miniPhone.v1', storage)).room, 'restored')
  assert.equal(storage.getItem(RESTORE_MIRROR_COMMIT_KEY), null)
  await restart(storage)
  state = (await readLocalState(storage)).state
  assert.equal(state.themePrefs.theme, 'RESTORED')
  assert.equal(state.worldEntries[0].id, 'restored-mirror')
  assert.equal(JSON.parse(readHeavyLocal('ai-home.miniPhone.v1', storage)).room, 'restored')
})
