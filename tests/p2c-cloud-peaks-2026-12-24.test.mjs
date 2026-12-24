// P2-9 云峰值双损坏 force repair 真服务器行为测：快照损坏 +
// 峰值表缺失/损坏时不静默按当前计数重立峰值（清累计缩水账）——
// 先从滚动备份恢复峰值并按峰值验缩水，恢复不了须明示
// confirmPeaksReset；峰值表完好时修复成小数据同样走缩水确认。
import test, { before, after } from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { createServer } from 'node:net'
import { mkdtempSync, rmSync, mkdirSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { DatabaseSync } from 'node:sqlite'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const PW = 'p2c-cloud-peaks-password'
const SECRET = 'ef'.repeat(32)
let child, dbDir, BASE, token, dbPath

function freePort() {
  return new Promise((res, rej) => {
    const probe = createServer()
    probe.once('error', rej)
    probe.listen(0, '127.0.0.1', () => { const port = probe.address().port; probe.close(() => res(port)) })
  })
}
before(async () => {
  dbDir = mkdtempSync(join(tmpdir(), 'qijian-p2c-peaks-'))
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
function sql(fn) {
  const db = new DatabaseSync(dbPath)
  try { return fn(db) } finally { db.close() }
}
const readPeaks = () => sql(db => JSON.parse(db.prepare('SELECT peaks FROM cloud_shrink_peaks WHERE id=1').get().peaks))
const corruptSnapshot = () => sql(db => db.prepare("UPDATE app_state SET payload='{bad json' WHERE id=1").run())

const YWX = 'assistant-yanweixi', YS = 'assistant-yanshuo'
function bigState(n = 100, memoryEntries = 20) {
  return {
    version: 3,
    assistants: [{ id: YWX, name: '晏未晞' }, { id: YS, name: '言朔' }],
    conversations: { [YWX]: [{ id: 'c1', assistantId: YWX, messages: Array.from({ length: n }, (_, i) => ({ id: 'm' + i, role: i % 2 ? 'assistant' : 'user', content: '消息' + i, at: new Date(1700000000000 + i * 1000).toISOString() })) }] },
    messages: {},
    memory: { [YWX]: '长期记忆文本' },
    memoryEntries: { [YWX]: Array.from({ length: memoryEntries }, (_, i) => ({ id: 'e' + i, title: 't' + i, content: 'c' + i })) },
    worldEntries: Array.from({ length: 10 }, (_, i) => ({ id: 'w' + i, title: 'w' + i, content: 'x' })),
    bindings: {}, characters: {},
    projects: Array.from({ length: 6 }, (_, i) => ({ id: 'p' + i, title: 'p' + i })),
    modelProfiles: [{ id: 'mp1' }, { id: 'mp2' }, { id: 'mp3' }],
    themePrefs: { theme: 'paper' }, timeZone: 'Asia/Shanghai',
  }
}

test('P2-9 双损坏 force repair：无明示确认不重立峰值，确认后才重立', async () => {
  let r = await put({ state: bigState(100) })
  assert.equal(r.status, 200, JSON.stringify(r.body))
  assert.equal(readPeaks().messages, 100)

  // 快照损坏 + 峰值行缺失（启动滚动备份在首写前、无峰值行，恢复不到）
  corruptSnapshot()
  sql(db => db.prepare('DELETE FROM cloud_shrink_peaks WHERE id=1').run())
  r = await repair(bigState(90))
  assert.equal(r.status, 409, JSON.stringify(r.body))
  assert.equal(r.body.code, 'force-peaks-reset')
  assert.equal(r.body.peaksStatus, 'missing')
  assert.match(r.body.error, /清零累计缩水历史/)

  // 峰值行损坏同口径，且云端原文未被覆盖
  sql(db => db.prepare("INSERT INTO cloud_shrink_peaks (id,peaks) VALUES (1,'{bad')").run())
  r = await repair(bigState(90))
  assert.equal(r.status, 409)
  assert.equal(r.body.code, 'force-peaks-reset')
  assert.equal(r.body.peaksStatus, 'corrupt')
  const still = sql(db => db.prepare('SELECT payload FROM app_state WHERE id=1').get().payload)
  assert.equal(still, '{bad json', '未确认重立时损坏原文不动')

  // 明示确认后重立：峰值按当前计数立，响应明示 peaksReset
  r = await repair(bigState(90), { confirmPeaksReset: true })
  assert.equal(r.status, 200, JSON.stringify(r.body))
  assert.equal(r.body.peaksReset, true)
  assert.equal(readPeaks().messages, 90)
})

test('P2-9 双损坏先从滚动备份恢复峰值：按恢复峰值验缩水，未确认字段峰值保留', async () => {
  // 涨回 100 并做一份含峰值的滚动备份形态文件
  const cur = await fetch(`${BASE}/api/state`, { headers: headers() }).then(r => r.json())
  let r = await put({ state: bigState(100), baseUpdatedAt: cur.updatedAt })
  assert.equal(r.status, 200, JSON.stringify(r.body))
  assert.equal(readPeaks().messages, 100)
  mkdirSync(join(dbDir, 'backups'), { recursive: true })
  sql(db => db.exec(`VACUUM INTO '${join(dbDir, 'backups', 'ai-home-9999-01-01.sqlite')}'`))

  // 双损坏：快照坏 + 峰值行删。修复成 30 条须按备份峰值 100 验缩水
  corruptSnapshot()
  sql(db => db.prepare('DELETE FROM cloud_shrink_peaks WHERE id=1').run())
  r = await repair(bigState(30, 15))
  assert.equal(r.status, 409, JSON.stringify(r.body))
  assert.equal(r.body.code, 'force-shrink', '恢复到峰值就不走重立确认、走缩水确认')
  assert.equal(r.body.peaksRecoveredFrom, 'ai-home-9999-01-01.sqlite')
  assert.ok(r.body.shrink.shrinks.some(s => s.key === 'messages' && s.prev === 100 && s.next === 30),
    '缩水基线是恢复的历史峰值 100，不是当前计数')

  r = await repair(bigState(30, 15), {
    shrinkAck: r.body.shrink.shrinks.map(({ key, prev, next }) => ({ key, prev, next })),
  })
  assert.equal(r.status, 200, JSON.stringify(r.body))
  assert.equal(r.body.peaksRecoveredFrom, 'ai-home-9999-01-01.sqlite')
  const peaks = readPeaks()
  assert.equal(peaks.messages, 30, '已确认缩水字段峰值重置')
  assert.equal(peaks.memoryEntries, 20, '未确认字段保留恢复的历史峰值，不被当前 15 洗掉')
})

test('P2-9 峰值表完好但快照损坏：修复成小数据仍走缩水确认，不免检', async () => {
  corruptSnapshot()
  let r = await repair(bigState(5))
  assert.equal(r.status, 409, JSON.stringify(r.body))
  assert.equal(r.body.code, 'force-shrink')
  assert.ok(r.body.shrink.shrinks.some(s => s.key === 'messages' && s.prev === 30 && s.next === 5))
  r = await repair(bigState(5), {
    shrinkAck: r.body.shrink.shrinks.map(({ key, prev, next }) => ({ key, prev, next })),
  })
  assert.equal(r.status, 200, JSON.stringify(r.body))
  assert.equal(readPeaks().messages, 5)
})

test('P2-9 App force 入口接 force-peaks-reset 明示确认', () => {
  const app = readFileSync(join(ROOT, 'src', 'App.tsx'), 'utf8')
  assert.match(app, /body\?\.code==='force-peaks-reset'/)
  assert.match(app, /extra\.confirmPeaksReset=true/)
  assert.match(app, /确认修复并重立/)
})
