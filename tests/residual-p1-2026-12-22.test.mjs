// 残留 P1 七项回归（2026-12-22 Top 批复扫）：web_read IPv6 mapped
// 十六进制绕过 / 分页续读被 App cap 切 / 恢复闸排队写缓存毒化 /
// pending 合并吞 bypass / applyIdbRestore 固定槽 A / assistants
// 落盘 effect 被删 / 闸释放到 reload 窗口拼代。每项先探针复现后修，
// 这里固化修后断言。真机未验，测试只证明代码层形态。
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import 'fake-indexeddb/auto'
import { assertPublicUrl, fitWebReadPayloadText, fitWebReadResult, isPrivateIp, pageResult, readWebPage } from '../src/webRead.mjs'
import {
  acquireRestoreWriteGate, clearRestoreCommittedForTests, isRestoreCommittedAwaitingReload,
} from '../src/restoreWriteGate.mjs'
import { executeBackupRestore } from '../src/backupRestore.mjs'
import {
  applyIdbRestore, heavyWriteFailure, overlayIdbBackupLocal, readHeavyLocal, readLocalState,
  warmupIdbState, writeHeavyLocal, writeLocalState, __resetIdbStateForTests,
} from '../src/idbStateStore.mjs'
import { flushTokenLedger, loadTokenLedger, recordTokenLedgerUsage, TOKEN_LEDGER_KEY } from '../src/tokenLedger.mjs'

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
const src = name => readFileSync(new URL('../src/' + name, import.meta.url), 'utf8')

test('P1-1 IPv6 全形态私网拦截：mapped 十六进制/兼容/NAT64/6to4/zone，公开不误拦', async () => {
  const blocked = [
    'http://[::ffff:7f00:1]/', 'http://[::ffff:a9fe:a9fe]/', // 127.0.0.1 / 169.254.169.254
    'http://[::ffff:127.0.0.1]/', 'http://[0:0:0:0:0:ffff:7f00:0001]/',
    'http://[::7f00:1]/', 'http://[::a9fe:a9fe]/', // 兼容地址
    'http://[64:ff9b::a9fe:a9fe]/', 'http://[64:ff9b:1::1]/', // NAT64
    'http://[2002:7f00:1::]/', 'http://[2002:a9fe:a9fe::]/', // 6to4 内嵌
    'http://[fe80::1%25eth0]/', 'http://[fd00::1]/', 'http://[ff02::1]/',
    'http://[2001:db8::1]/', 'http://[100::1]/', 'http://[::]/', 'http://[::1]/',
  ]
  // zone id 形态 Node URL 直接判地址无效，同样进不了 fetch
  for (const url of blocked) assert.throws(() => assertPublicUrl(url), /拦截|地址无效/, url)
  for (const ip of ['::ffff:7f00:1', '::ffff:c0a8:101', 'fe80::1%eth0', 'not-an-ip::zz', '::ffff:999.1.1.1'])
    assert.equal(isPrivateIp(ip), true, ip)
  // 公开 IPv6 / mapped 公开 / 域名不误拦
  for (const url of ['https://[2606:4700:4700::1111]/', 'https://[::ffff:808:808]/',
    'https://[2001:4860:4860::8888]/', 'https://example.com/x'])
    assert.ok(assertPublicUrl(url), url)
  assert.equal(isPrivateIp('2606:4700:4700::1111'), false)
  assert.equal(isPrivateIp('8.8.8.8'), false)
  // 服务端 DNS 校验同口径：解析到 mapped 十六进制也拦；重定向跳 mapped 拦
  const okFetch = async () => new Response('<html><body><main>正文</main></body></html>',
    { headers: { 'content-type': 'text/html' } })
  await assert.rejects(readWebPage('https://rebind2.example.com/', {
    fetchImpl: okFetch, resolveHost: async () => ['::ffff:7f00:1'],
  }), /解析到内网/)
  const redirFetch = async () => new Response('', { status: 302, headers: { location: 'http://[::ffff:a9fe:a9fe]/latest/' } })
  await assert.rejects(readWebPage('https://example.com/redir2', { fetchImpl: redirFetch }), /拦截/)
})

test('P1-2 分页续读元信息在 cap 内可见，结构化截断回算 nextOffset 不跳段不重段', () => {
  const markdown = Array.from({ length: 20000 }, (_, i) => String(i % 10)).join('')
  const full = { title: '长文', url: 'https://example.com/long2', description: '简介',
    markdown, links: [{ text: '下一篇', url: 'https://example.com/next' }] }
  for (const cap of [6000, 4100, 1500]) {
    const page = pageResult(full, 0, 20000) // limit 填大也不跳段
    const fittedText = fitWebReadPayloadText(JSON.stringify(page), cap)
    assert.ok(fittedText.length <= cap, 'cap ' + cap + ' len ' + fittedText.length)
    const fitted = JSON.parse(fittedText)
    assert.equal(fitted.nextOffset, fitted.offset + fitted.markdown.length)
    assert.equal(fitted.remaining, fitted.totalChars - fitted.nextOffset)
    assert.match(fitted.continueHint, new RegExp('offset=' + fitted.nextOffset))
    // 按回算的 nextOffset 续读，与原文严丝合缝
    const second = pageResult(full, fitted.nextOffset, 20000)
    assert.equal(fitted.markdown + second.markdown.slice(0, 100),
      markdown.slice(0, fitted.markdown.length + 100))
    if (cap >= 4100) assert.equal(fitted.links[0].url, 'https://example.com/next')
  }
  // 元信息排在正文前：硬 slice 800（旧工具消息压缩）也含 nextOffset
  const payload = JSON.stringify(pageResult(full, 0, 6000))
  assert.ok(payload.slice(0, 800).includes('"nextOffset"'))
  assert.equal(fitWebReadResult({ source: 'other', markdown: 'x' }, 100), null)
  // App 私聊 cap 与群聊 cap 接线
  assert.match(src('App.tsx'), /fitWebReadPayloadText\(payload, perToolCap\)/)
  assert.match(src('circleTools.mjs'), /fitWebReadPayloadText\(content,4100\)/)
})

test('P1-3 恢复闸排队重键写被拒：缓存回滚落盘值+记失败，导出不带未落盘值', async () => {
  const storage = await freshStorage()
  const key = 'ai-home.miniPhone.v1'
  await writeHeavyLocal(key, JSON.stringify({ room: 'persisted' }), storage)
  const queued = writeHeavyLocal(key, JSON.stringify({ room: 'queued-pre-restore' }), storage)
  const release = acquireRestoreWriteGate('备份恢复')
  await assert.rejects(queued, error => error.code === 'RESTORE_WRITE_GATE')
  release()
  assert.equal(readHeavyLocal(key, storage), JSON.stringify({ room: 'persisted' }))
  assert.ok(heavyWriteFailure(key), '记失败供导出拒绝')
  await assert.rejects(overlayIdbBackupLocal({}, storage), /未成功落盘/)
  // 重新落盘成功后导出恢复，导出的是落盘值
  await writeHeavyLocal(key, JSON.stringify({ room: 'persisted-2' }), storage)
  const exported = await overlayIdbBackupLocal({}, storage)
  assert.equal(exported[key], JSON.stringify({ room: 'persisted-2' }))
})

test('P1-4 pending 合并不吞 restoreBypass：恢复写与回滚写都落盘', async () => {
  const storage = await freshStorage()
  const key = 'ai-home.miniPhone.v1'
  await writeHeavyLocal(key, JSON.stringify({ room: 'persisted' }), storage)
  // 恢复前排队非 bypass + 恢复 bypass 同键：异类分 job，bypass 落盘
  const p1 = writeHeavyLocal(key, JSON.stringify({ room: 'pre-restore' }), storage)
  const release = acquireRestoreWriteGate('备份恢复')
  const p2 = writeHeavyLocal(key, JSON.stringify({ room: 'RESTORED' }), storage, { restoreBypass: true })
  await assert.rejects(p1, error => error.code === 'RESTORE_WRITE_GATE')
  assert.equal(await p2, 'indexed')
  assert.equal(readHeavyLocal(key, storage), JSON.stringify({ room: 'RESTORED' }))
  // 回滚路径同理：排队非 bypass 后 bypass 回滚写照常落
  const p3 = writeHeavyLocal(key, JSON.stringify({ room: 'pre-restore-2' }), storage)
  const p4 = writeHeavyLocal(key, JSON.stringify({ room: 'ROLLED-BACK' }), storage, { restoreBypass: true })
  await assert.rejects(p3, error => error.code === 'RESTORE_WRITE_GATE')
  assert.equal(await p4, 'indexed')
  release()
  assert.equal(readHeavyLocal(key, storage), JSON.stringify({ room: 'ROLLED-BACK' }))
})

test('P1-5 applyIdbRestore 写非当前槽：A/B 两形态恢复中被杀不回退不拼代', async () => {
  for (const writes of [3, 2]) { // 3 次写当前代在槽 A，2 次在槽 B
    const storage = await freshStorage()
    const themes = ['ONE', 'TWO', 'THREE']
    for (let i = 0; i < writes; i++)
      await writeLocalState({ version: 2, themePrefs: { theme: themes[i] }, worldEntries: [{ id: themes[i].toLowerCase() }] }, storage)
    const current = themes[writes - 1]
    const restored = JSON.stringify({ version: 2, themePrefs: { theme: 'RESTORED' }, worldEntries: [{ id: 'restored' }] })
    const { values } = await applyIdbRestore(storage, { 'ai-home.local.state': restored })
    // persist 轻字段前被杀：不写 values，重启仍是当前完整代
    __resetIdbStateForTests(); globalThis.localStorage = storage
    await warmupIdbState(storage)
    let state = (await readLocalState(storage)).state
    assert.equal(state.themePrefs.theme, current, 'writes=' + writes)
    assert.equal(state.worldEntries[0].id, current.toLowerCase(), 'writes=' + writes)
    // persist 完成形态：重启是恢复代，轻重同代
    storage.setItem('ai-home.local.state', values['ai-home.local.state'])
    __resetIdbStateForTests(); globalThis.localStorage = storage
    await warmupIdbState(storage)
    state = (await readLocalState(storage)).state
    assert.equal(state.themePrefs.theme, 'RESTORED')
    assert.equal(state.worldEntries[0].id, 'restored')
  }
})

test('P1-6 assistants 落盘 effect 恢复（safeLocalSet），读口径一致', () => {
  const app = src('App.tsx')
  assert.match(app, /useEffect\(\(\) => \{ safeLocalSet\('ai-home\.assistants', JSON\.stringify\(assistants\)\) \}, \[assistants\]\)/)
  // safeLocalSet 失败明示进诊断不抛错、恢复闸/committed 拒绝
  assert.match(app, /function safeLocalSet[\s\S]{0,2000}recordUserNotice\('本地存储写入失败/)
  for (const file of ['SafeModePage.tsx', 'AppLayout.tsx', 'destroyPropagation.mjs'])
    assert.ok(src(file).includes("'ai-home.assistants'"), file + ' 读同一副本键')
})

test('P1-7 恢复提交后 reload 窗口：镜像/快照/token 排队 flush 被拦丢弃明示，失败不误拦', async () => {
  const storage = await freshStorage()
  const key = 'ai-home.miniPhone.v1'
  await writeHeavyLocal(key, JSON.stringify({ room: 'persisted' }), storage)
  await writeLocalState({ version: 2, themePrefs: { theme: 'BEFORE' }, worldEntries: [{ id: 'before' }] }, storage)
  // token 账本脏缓存（恢复前账本排队 flush）
  recordTokenLedgerUsage(storage, 'a', { promptTokens: 10, completionTokens: 5, model: 'm', ledgerId: 'u1' })
  const restoredLedger = JSON.stringify({ version: 1, migratedAt: 'x', rows: {}, seen: [] })
  await executeBackupRestore({
    storage,
    local: { 'ai-home.themePrefs': '{"theme":"RESTORED"}', [TOKEN_LEDGER_KEY]: restoredLedger },
    applyIndexed: async () => async () => {},
    syncServer: async () => {},
  })
  assert.equal(isRestoreCommittedAwaitingReload(), true)
  // 窗口内三条 flush 全被拦，落盘值保持恢复结果
  await assert.rejects(writeHeavyLocal(key, JSON.stringify({ room: 'pre-restore-mirror' }), storage),
    error => error.code === 'RESTORE_COMMITTED_AWAITING_RELOAD')
  assert.equal(readHeavyLocal(key, storage), JSON.stringify({ room: 'persisted' }))
  await assert.rejects(writeLocalState({ version: 2, themePrefs: { theme: 'BEFORE' }, worldEntries: [{ id: 'before' }] }, storage),
    error => error.code === 'RESTORE_COMMITTED_AWAITING_RELOAD')
  assert.equal(flushTokenLedger(storage), false)
  assert.equal(storage.getItem(TOKEN_LEDGER_KEY), restoredLedger)
  assert.deepEqual(loadTokenLedger(storage).rows, {})
  // App 三条 flush 接线（镜像/快照/聊天）+ 明示
  const app = src('App.tsx')
  assert.match(app, /flushMirrorsRef\.current=\(\)=>\{[\s\S]{0,900}isRestoreCommittedAwaitingReload\(\)[\s\S]{0,300}noteRestoreCommittedDrop\('镜像写入'\)/)
  assert.match(app, /noteRestoreCommittedDrop\('快照保存'\)/)
  assert.match(app, /noteRestoreCommittedDrop\('聊天落盘'\)/)
  // 恢复失败不立 committed：回滚后当前状态照常落盘
  clearRestoreCommittedForTests()
  await assert.rejects(executeBackupRestore({
    storage, local: { 'ai-home.themePrefs': '{"theme":"X"}' },
    applyIndexed: async () => async () => {},
    syncServer: async () => { throw new Error('服务器失败') },
  }), /服务器失败/)
  assert.equal(isRestoreCommittedAwaitingReload(), false)
  assert.equal(await writeHeavyLocal(key, JSON.stringify({ room: 'after-failed-restore' }), storage), 'indexed')
  assert.equal(readHeavyLocal(key, storage), JSON.stringify({ room: 'after-failed-restore' }))
})
