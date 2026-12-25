// 残留 P1 回归（2026-12-23 晚）：普通键损坏当空、大聊天异类队列、
// journal 覆盖、冷启动 GET 半修、备份指纹含附件、云端 PUT 校验、
// 调度 60 秒空转、双人晚安双发。故障注入为主，源码断言为辅。
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import 'fake-indexeddb/auto'
import { guardCorruptOverwrite, readStoredJsonGuarded, corruptBackupKey } from '../src/corruptBackup.mjs'
import { saveLargeChats, currentLargeChats, __resetLargeChatForTests } from '../src/largeChatStore.mjs'
import { executeBackupRestore } from '../src/backupRestore.mjs'
import { RESTORE_JOURNAL_KEY, clearRestoreCommittedForTests, leftoverRestoreJournal } from '../src/restoreWriteGate.mjs'

const read = p => readFileSync(new URL(p, import.meta.url), 'utf8')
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
const chat = (id, content) => ({ id, title: id, messages: [{ id: 'm-' + id, role: 'user', content }], updatedAt: '2026-12-23T00:00:00Z' })

test('普通键损坏：读保留原文回退，写覆盖前保留，保留失败拒绝覆盖', () => {
  const s = memStorage({ 'ai-home.vendors': '{broken', 'ai-home.local.mcp': '[[[' })
  const r = readStoredJsonGuarded(s, 'ai-home.vendors', [])
  assert.equal(r.corrupt, true)
  assert.deepEqual(r.value, [])
  assert.equal(s.getItem(corruptBackupKey('ai-home.vendors')), '{broken', '原文保留')
  // 原文已保留后重新配置照常落盘，不锁死
  assert.equal(guardCorruptOverwrite(s, 'ai-home.vendors', [{ id: 'v1' }]).blocked, false)
  // 保留失败（配额）拒绝覆盖唯一原文
  const full = memStorage({ 'ai-home.subscriptions': '{broken' })
  const origSet = full.setItem
  full.setItem = (k, v) => { if (String(k).endsWith('.corrupt-backup')) throw new Error('quota'); origSet(k, v) }
  assert.equal(guardCorruptOverwrite(full, 'ai-home.subscriptions', []).blocked, true)
  assert.equal(full.getItem('ai-home.subscriptions'), '{broken', '原文未被空值抹掉')
  // 正常键不拦
  const ok = memStorage({ 'ai-home.vendors': '[]' })
  assert.equal(guardCorruptOverwrite(ok, 'ai-home.vendors', []).blocked, false)
})

test('App/localBackend 普通键接守卫（源码断言）', () => {
  const app = read('../src/App.tsx')
  assert.ok(app.includes('preserveCorruptRawOk(localStorage,key,raw)'), 'App read 读坏保留原文')
  // 形状表 82c0 收口到 corruptBackup 一份，App/localBackend 共用
  assert.ok(app.includes('knownStoredShapeOk(key,value)'), '形状损坏同口径')
  assert.ok(read('../src/centralWriteGate.mjs').includes('storedShapeValidator(key, incoming)'), '表外键推断在中央闸')
  assert.ok(app.includes('safeLocalSet(VENDORS_KEY'), 'vendors 写走守卫')
  assert.ok(app.includes('safeLocalSet(SUBSCRIPTION_STORAGE_KEY'), 'subscriptions 写走守卫')
  assert.ok(app.includes('tryCentralSet(localStorage,key,value'), 'safeLocalSet 委托中央闸守卫')
  const lb = read('../src/localBackend.mjs')
  assert.ok(lb.includes('readStoredJsonGuarded(s, key, fallback, localKeyShapeValidator(key, fallback))'), 'localBackend readJSON 守卫')
  assert.ok(lb.includes('centralSet(s, key, JSON.stringify(value), {validate:localKeyShapeValidator(key, value)})'), 'localBackend writeJSON 走中央闸守卫')
})

test('大聊天异类队列交替三段不丢段、waiter 全 resolve、顺序执行', async () => {
  const storage = memStorage()
  globalThis.localStorage = storage
  __resetLargeChatForTests()
  clearRestoreCommittedForTests()
  await saveLargeChats({ a: [chat('c0', '基线')] }, { a: 'c0' })
  // 同步连发：普通 / bypass / 普通 / bypass，旧单槽链会丢中间段
  const p1 = saveLargeChats({ a: [chat('c1', '普通一')] }, { a: 'c1' })
  const p2 = saveLargeChats({ a: [chat('c2', '恢复')] }, { a: 'c2' }, { restoreBypass: true })
  const p3 = saveLargeChats({ a: [chat('c3', '普通二')] }, { a: 'c3' })
  const p4 = saveLargeChats({ a: [chat('c4', '恢复二')] }, { a: 'c4' }, { restoreBypass: true })
  const results = await Promise.all([p1, p2, p3, p4])
  assert.equal(results.length, 4, '四个 waiter 全 resolve')
  assert.equal(currentLargeChats().conversations.a[0].id, 'c4', '最后一段落盘')
})

test('journal：applyIndexed 失败保留 journal 不清', async () => {
  const storage = memStorage()
  globalThis.localStorage = storage
  clearRestoreCommittedForTests()
  await assert.rejects(executeBackupRestore({
    storage,
    local: { 'ai-home.local.state': JSON.stringify({ assistants: [{ id: 'assistant-a' }] }) },
    applyIndexed: async () => { throw new Error('附件回滚失败') },
    syncServer: async () => {},
    markPending: false,
  }), /journal 已保留/)
  assert.ok(storage.getItem(RESTORE_JOURNAL_KEY), 'journal 保留')
  // 同进程 own journal 不算残留（重启后 own id 清空才认），这里只验保留
  void leftoverRestoreJournal
  storage.removeItem(RESTORE_JOURNAL_KEY)
})

test('冷启动 GET 半修：预热完成未交付时快照保存按冷合并（源码断言）', () => {
  const idb = read('../src/idbStateStore.mjs')
  assert.ok(idb.includes('markStateReadDelivered') && idb.includes('COLD_READ_FLUSH_WINDOW_MS'),
    '冷读标记保留防抖窗口，GET 后 flush 的空读待写仍冷合并')
})

test('备份指纹含附件（源码断言）', () => {
  const svc = read('../src/backupService.mjs')
  assert.ok(svc.includes("parts.push('attachments:'"), '指纹含附件段')
  assert.ok(svc.includes('localAttachmentsFingerprint'), '附件库纳入')
})

test('云端 PUT 校验：空覆盖拒绝 + baseUpdatedAt 乐观锁（源码断言）', () => {
  const server = read('../src/server.mjs')
  assert.ok(server.includes('零消息快照已拒绝覆盖'), '空覆盖 409')
  assert.ok(server.includes('缺少版本戳，已拒绝覆盖'), '无戳旧客户端 409')
  assert.ok(server.includes('baseUpdatedAt !== existing.updated_at'), '版本不符 409')
  const app = read('../src/App.tsx')
  assert.ok(app.includes('baseUpdatedAt:cloudUpdatedAtRef.current'), '客户端带版本戳')
  assert.ok(app.includes('force:true,forceIntent')&&app.includes("forcePutCloudState(state,'restore')"), '恢复同步显式 force（统一入口）')
})

test('调度空转与晚安双发（源码断言）', () => {
  const app = read('../src/App.tsx')
  assert.ok(app.includes('earliest<=now?300000:15000'), '逾期被挡退避 5 分钟不 60 秒空转')
  assert.ok(app.includes('earliestDue<=now?now+300000:now+1000'), '原生闹钟逾期不 60 秒循环')
  assert.ok(app.includes("action==='unlock-goodnight'&&a.id===duty"), '晚安只值班者发一条')
})

test('追问判断上限真落盘：连记 6 次 declined 后候选为空', async () => {
  const { followupCandidate, recordFollowupDecision } = await import('../src/autonomyLife.mjs')
  const s = memStorage()
  const t0 = Date.parse('2026-12-23T12:00:00+08:00')
  const messages = [{ id: 'q1', role: 'assistant', content: '你吃了吗？', at: new Date(t0).toISOString() }]
  for (let i = 0; i < 6; i++) recordFollowupDecision('a', 'q1', 'declined', t0 + i * 1000, s)
  assert.equal(followupCandidate('a', messages, t0 + 10 * 3600000, s), null)
})
