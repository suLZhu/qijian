// 分工B：云端 PUT 缩水/深形状/force 收窄/409 自愈出口（P1-8/9/10）
// 起真 server 集成测；App 侧 duty/read 形状/裸写/糖果柜查返回值
// 以源码断言 + 抽纯函数真执行覆盖（App.tsx 含 JSX 不能直接 import）。
import test, { before, after } from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { createServer } from 'node:net'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { DatabaseSync } from 'node:sqlite'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const PW = 'rescan-cloud-test-password'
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
  dbDir = mkdtempSync(join(tmpdir(), 'qijian-rescan-cloud-'))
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

const authHeaders = () => ({ 'Content-Type': 'application/json', Authorization: `Bearer ${token}` })
async function put(body) {
  const r = await fetch(`${BASE}/api/state`, { method: 'PUT', headers: authHeaders(), body: JSON.stringify(body) })
  return { status: r.status, body: await r.json().catch(() => null) }
}
async function get() {
  const r = await fetch(`${BASE}/api/state`, { headers: authHeaders() })
  return { status: r.status, body: await r.json().catch(() => null) }
}
const YWX = 'assistant-yanweixi', YS = 'assistant-yanshuo'
function bigState(n = 100, tag = 'm') {
  return {
    version: 3,
    assistants: [{ id: YWX, name: '晏未晞' }, { id: YS, name: '言朔' }],
    conversations: { [YWX]: [{ id: 'c1', assistantId: YWX, messages: Array.from({ length: n }, (_, i) => ({ id: tag + i, role: i % 2 ? 'assistant' : 'user', content: '消息' + i, at: new Date(1700000000000 + i * 1000).toISOString() })) }] },
    messages: {},
    memory: { [YWX]: '长期记忆文本' },
    memoryEntries: { [YWX]: Array.from({ length: 20 }, (_, i) => ({ id: 'e' + i, title: 't' + i, content: 'c' + i })) },
    worldEntries: Array.from({ length: 10 }, (_, i) => ({ id: 'w' + i, title: 'w' + i, content: 'x' })),
    bindings: { [YWX]: { model: 'a' }, [YS]: { model: 'b' } },
    characters: { [YWX]: { name: '晏未晞' }, [YS]: { name: '言朔' } },
    projects: Array.from({ length: 6 }, (_, i) => ({ id: 'p' + i, title: 'p' + i })),
    modelProfiles: [{ id: 'mp1' }, { id: 'mp2' }, { id: 'mp3' }],
    themePrefs: { theme: 'paper' }, timeZone: 'Asia/Shanghai',
  }
}
const msgCount = state => Object.values(state?.conversations || {}).flatMap(l => l).reduce((n, c) => n + (c.messages?.length || 0), 0)

test('云 PUT：深形状/缩水/stale/force 收窄/删光出口/云损坏修复全链', async () => {
  // 首次写入
  let r = await put({ state: bigState() })
  assert.equal(r.status, 200, JSON.stringify(r.body))
  let base = r.body.updatedAt
  assert.ok(base)

  // P1-8 深形状：顶层类型对、内层坏一律 400 且云端不变
  for (const bad of [
    { ...bigState(), conversations: { [YWX]: 'x' } },
    { ...bigState(), conversations: { [YWX]: [{ id: 'c', messages: 'x' }] } },
    { ...bigState(), assistants: [null] },
    { ...bigState(), assistants: [{ name: '无 id' }] },
    { ...bigState(), memoryEntries: { [YWX]: [null] } },
    { ...bigState(), memory: { [YWX]: 42 } },
    { ...bigState(), worldEntries: [null] },
    { ...bigState(), bindings: { [YWX]: 'x' } },
    { ...bigState(), characters: { [YWX]: null } },
    { ...bigState(), timeZone: 8 },
  ]) {
    const res = await put({ state: bad, baseUpdatedAt: base })
    assert.equal(res.status, 400, JSON.stringify(bad).slice(0, 80))
    assert.equal(res.body.code, 'shape')
  }
  assert.equal(msgCount((await get()).body.state), 100)

  // P1-8 缩水：空读带 1 条新消息 + 正确 base 戳仍拒绝
  const emptyRead = { version: 3, assistants: bigState().assistants, conversations: { [YWX]: [{ id: 'new', messages: [{ id: 'n1', role: 'user', content: 'hi' }] }] }, memory: {}, memoryEntries: {}, worldEntries: [], bindings: {}, characters: {} }
  r = await put({ state: emptyRead, baseUpdatedAt: base })
  assert.equal(r.status, 409); assert.equal(r.body.code, 'shrink'); assert.equal(r.body.updatedAt, base)
  // 零消息拒绝
  r = await put({ state: { ...bigState(), conversations: { [YWX]: [] } }, baseUpdatedAt: base })
  assert.equal(r.status, 409); assert.equal(r.body.code, 'shrink')
  // 消息不变但记忆条目整清同样缩水拒绝
  r = await put({ state: { ...bigState(), memoryEntries: {} }, baseUpdatedAt: base })
  assert.equal(r.status, 409); assert.equal(r.body.shrink.key, 'memoryEntries')
  // 助手少一位拒绝
  r = await put({ state: { ...bigState(), assistants: [{ id: YWX, name: '晏未晞' }] }, baseUpdatedAt: base })
  assert.equal(r.status, 409); assert.equal(r.body.shrink.key, 'assistants')
  assert.equal(msgCount((await get()).body.state), 100, '缩水拒绝后云端原文不变')

  // 日常小删除放行（100→95）
  r = await put({ state: bigState(95), baseUpdatedAt: base })
  assert.equal(r.status, 200, JSON.stringify(r.body)); base = r.body.updatedAt

  // P1-9 stale：旧 base 409 带 code+新戳，拉取后以新戳可存（自愈出口）
  r = await put({ state: bigState(96), baseUpdatedAt: '2000-01-01T00:00:00.000Z' })
  assert.equal(r.status, 409); assert.equal(r.body.code, 'stale'); assert.equal(r.body.updatedAt, base)
  r = await put({ state: bigState(96) })
  assert.equal(r.status, 409); assert.equal(r.body.code, 'stale', '缺 base 戳同样 stale')
  const pulled = await get(); assert.equal(pulled.body.updatedAt, base)
  r = await put({ state: bigState(96), baseUpdatedAt: pulled.body.updatedAt })
  assert.equal(r.status, 200); base = r.body.updatedAt

  // P1-9 删光出口：intentionalShrink + 当前 base 放行；无 base 不放行
  const cleared = { ...bigState(0), conversations: { [YWX]: [] }, memoryEntries: {}, worldEntries: [] }
  r = await put({ state: cleared, intentionalShrink: true })
  assert.equal(r.status, 409, 'intentionalShrink 无当前 base 仍拒')
  r = await put({ state: cleared, baseUpdatedAt: base, intentionalShrink: true })
  assert.equal(r.status, 409, 'intentionalShrink 无 shrinkAck 回显仍拒（盲目 flag 不放行）')
  r = await put({ state: cleared, baseUpdatedAt: base, intentionalShrink: true, shrinkAck: { key: r.body.shrink.key, prev: r.body.shrink.prev, next: r.body.shrink.next } })
  assert.equal(r.status, 200, JSON.stringify(r.body)); base = r.body.updatedAt
  assert.equal(msgCount((await get()).body.state), 0)
  // 恢复大状态（增长放行）
  r = await put({ state: bigState(100), baseUpdatedAt: base })
  assert.equal(r.status, 200); base = r.body.updatedAt

  // P1-10 force 收窄：裸 force / 过期意图 / 空内容一律拒
  r = await put({ state: emptyRead, force: true })
  assert.equal(r.status, 409); assert.equal(r.body.code, 'force-invalid')
  r = await put({ state: bigState(50, 'r'), force: true, forceIntent: 'restore', forceAt: Date.now() - 60 * 60_000 })
  assert.equal(r.status, 409, '过期 force 意图拒绝')
  const emptyForce = { version: 3, assistants: bigState().assistants, conversations: {}, memory: {}, memoryEntries: {}, worldEntries: [] }
  r = await put({ state: emptyForce, force: true, forceIntent: 'restore', forceAt: Date.now() })
  assert.equal(r.status, 409, '空内容 force 拒绝')
  assert.equal(msgCount((await get()).body.state), 100, 'force 拒绝后云端不变')
  // 合法恢复 force：绕 base 覆盖，ack 回新戳，普通保存以新戳接续（回填契约）
  r = await put({ state: bigState(80, 'r'), force: true, forceIntent: 'restore', forceAt: Date.now() })
  assert.equal(r.status, 200, JSON.stringify(r.body)); base = r.body.updatedAt
  r = await put({ state: bigState(81, 'r'), baseUpdatedAt: base })
  assert.equal(r.status, 200, 'force 后以 ack 戳普通保存不 409')

  // P1-8/9 prev 非对象算损坏 + 修复路
  const db = new DatabaseSync(dbPath)
  db.prepare("UPDATE app_state SET payload='[]' WHERE id=1").run()
  db.close()
  let g = await get()
  assert.equal(g.status, 500); assert.equal(g.body.code, 'cloud-corrupt')
  r = await put({ state: bigState(90), baseUpdatedAt: base })
  assert.equal(r.status, 409); assert.equal(r.body.code, 'cloud-corrupt', '普通 PUT 不覆盖损坏原文')
  r = await put({ state: emptyForce, force: true, forceIntent: 'repair-cloud', forceAt: Date.now() })
  assert.equal(r.status, 409, '空本机不许修复覆盖')
  r = await put({ state: bigState(90), force: true, forceIntent: 'repair-cloud', forceAt: Date.now() })
  assert.equal(r.status, 200, JSON.stringify(r.body))
  g = await get(); assert.equal(g.status, 200); assert.equal(msgCount(g.body.state), 90)

  // prev 解析失败（垃圾串）同口径
  const db2 = new DatabaseSync(dbPath)
  db2.prepare("UPDATE app_state SET payload='{bad json' WHERE id=1").run()
  db2.close()
  r = await put({ state: bigState(91), baseUpdatedAt: g.body.updatedAt })
  assert.equal(r.status, 409); assert.equal(r.body.code, 'cloud-corrupt')
  r = await put({ state: bigState(91), force: true, forceIntent: 'repair-cloud', forceAt: Date.now() })
  assert.equal(r.status, 200)
})

const app = readFileSync(join(ROOT, 'src', 'App.tsx'), 'utf8')

test('App read() 形状表补全 + 诊断按保留结果（P1-1，抽函数真执行）', () => {
  const block = app.match(/const arrayKeys[\s\S]*?\n}\n\/\/ 恢复后 reload/)[0]
  const readShapeOk = new Function(block.replace(/\/\/ 恢复后 reload$/, '').replace(/:string/g,'').replace(/:unknown/g,'').replace(/:boolean/g,'') + '\nreturn readShapeOk')()
  for (const [key, good, bad] of [
    ['ai-home.modelConfig', {}, []], ['ai-home.themePrefs', {}, 'x'],
    ['ai-home.customAssets', {}, []], ['ai-home.projects', [], {}],
    ['ai-home.worldEntries', [], 42], ['ai-home.worldEntries', { a: [] }, 'x'],
    ['ai-home.defaultModel', 'm1', {}], ['ai-home.timeZone', 'Asia/Shanghai', 8],
    ['ai-home.vendors', [], {}], ['ai-home.bindings', {}, []],
  ]) {
    assert.equal(readShapeOk(key, good), true, key + ' 合法形态')
    assert.equal(readShapeOk(key, bad), false, key + ' 形状损坏')
  }
  assert.equal(readShapeOk('ai-home.modelConfig', null), true, 'null 合法空值不误判损坏')
  assert.match(app, /preserved\n?\s*\?'本地数据损坏/, '诊断按保留结果分支')
  assert.match(app, /原文保留失败（空间不足？）/, '保留失败明示不宣称已保留')
})

test('App 裸写收口 safeLocalSet（P1-2）', () => {
  const bare = app.split('\n').filter(l => l.includes('localStorage.setItem'))
  // 只剩 safeLocalSet 本体、模式逃生口 API_BASE×2、熔断账本×1
  assert.equal(bare.length, 4, bare.join('\n'))
  assert.ok(bare.every(l => /localStorage\.setItem\(key,value\)|API_BASE_STORAGE_KEY|localStorage\.setItem\(key,JSON\.stringify\(next\)\)/.test(l)), bare.join('\n'))
  for (const key of ['ai-home.themePrefs', 'ai-home.customAssets', 'ai-home.timeZone', 'ai-home.conversations', 'ai-home.activeConversationIds', 'ai-home.messages'])
    assert.ok(app.includes(`safeLocalSet('${key}'`), key + ' 走 safeLocalSet')
})

test('App duty 按锁权限选 + 晚安补发/文案/记账（P1-12/13/P2）', () => {
  const fn = app.match(/function pickLockDuty[\s\S]*?\n}/)[0]
  const pickLockDuty = new Function(fn.replace(/:string\[\]/g,'').replace(/:\(id:string\)=>boolean/g,'').replace(/:string/g,'') + '\nreturn pickLockDuty')()
  const canLock = id => id === YWX
  assert.equal(pickLockDuty([YS, YWX], canLock), YWX, '言朔先 watching 也不抢 duty')
  assert.equal(pickLockDuty([YWX, YS], canLock), YWX)
  assert.equal(pickLockDuty([YS], canLock), YS, '无人能锁退回首位发晚安/解锁')
  assert.equal(pickLockDuty([], canLock), '')
  assert.match(app, /sentinelWatching:[\s\S]{0,600}pickLockDuty\(watchers,id=>lockPermissions\(id\)\.lock\)/, '查岗 duty 按锁权限')
  assert.match(app, /const eligible=due\.filter\(a=>gates\.get\(a\.id\)\?\.allowed\)/, '晚安先按闸筛可发者')
  assert.match(app, /if\(!eligible\.length\)return/, '无人可发不推进状态，闸开补发')
  assert.match(app, /const duty=pickGoodnightDuty\(due\.map\(a=>a\.id\),id=>gates\.get\(id\)\)/, 'duty 被闸挡另一位补发（pickGoodnightDuty 真接线）')
  assert.match(app, /wasLocked&&unlocked/, '真有锁且真解锁才称解锁')
  assert.match(app, /if\(published\)recordAutonomyMessage/, '晚安无会话不记账')
  assert.match(app, /if\(autonomousPublishRef\.current\(target,text\)\)\s*\n\s*recordAutonomyMessage/, '查岗 publish 无会话不记账')
})

test('App 糖果柜 superseded 报错 + 熔断入口 + 409 自愈接线（P1-16/P2/P1-9/10）', () => {
  assert.equal((app.match(/r==='skipped-unwarmed'\|\|r==='superseded'\)throw Error\('糖果柜数据未落盘/g) || []).length, 2, '私聊+群聊糖果柜都查 superseded')
  assert.match(app, /backgroundGateOpen\('followup',target\)/, 'follow-up 入口查熔断账')
  assert.match(app, /backgroundGateOpen\('workflow',target\)/)
  assert.match(app, /forcePutCloudState\(state,'restore'\)/, '恢复 force 走统一入口（意图+新鲜度+缩水二次确认）')
  assert.match(app, /forcePutCloudState\([^)]*,'repair-cloud'\)/, '云损坏修复 force 走统一入口')
  assert.match(app, /restoreSessionHint\|\|isLocalMode\(\)/, '残留 restore flag 无同会话标记先确认')
  assert.match(app, /intentionalShrink:true/, 'shrink 确认后带 intentionalShrink 重发')
  assert.match(app, /mergeCloudIntoLocal\(cloud\.state,cloud\.updatedAt\)/, 'stale 拉取合并')
  // force ack 回填 base 戳（恢复分支内）
  const restoreBranch = app.slice(app.indexOf("ai-home.restorePending"), app.indexOf("ai-home.restorePending") + 2600)
  assert.match(restoreBranch, /cloudUpdatedAtRef\.current=ack\.updatedAt/, 'force 恢复后回填 cloudUpdatedAtRef')
})
