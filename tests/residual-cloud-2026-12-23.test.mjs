// 残留全修·云端一路（基线 82c04a5 清单 P1-3/P1-4 + 云 P2）：
// shrinkAck 全字段校验、intentionalShrink 不无条件重置高水位、
// 小量近清/同数掏空/characters 字段/themePrefs/chatPool/timeZone
// 缩水规则（附反向误拦放行）、三方合并子字段级 + 墓碑/未知字段、
// PUT 竞态事务内 stale、PATCH sameOrigin、sessions/failures 清理、
// readBody 超限 413。真 server 集成优先，App 接线源码断言。
import test, { before, after } from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { createServer } from 'node:net'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { mergeCloudSnapshot } from '../src/cloudRecovery.mjs'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const PW = 'residual-cloud-password'
const SECRET = 'ab'.repeat(32)
let child, dbDir, dbPath, BASE, token

function freePort() {
  return new Promise((res, rej) => {
    const probe = createServer()
    probe.once('error', rej)
    probe.listen(0, '127.0.0.1', () => { const port = probe.address().port; probe.close(() => res(port)) })
  })
}
async function startServer(port) {
  const proc = spawn(process.execPath, [join(ROOT, 'src', 'server.mjs')], {
    cwd: ROOT,
    env: { ...process.env, QIJIAN_SUBSCRIPTION_PROXY: '', AI_HOME_PASSWORD: PW, AI_HOME_SECRET_KEY: SECRET, AI_HOME_DB: dbPath, AI_HOME_PORT: String(port), AI_HOME_BIND: '127.0.0.1' },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  let stderr = ''
  proc.stderr.on('data', c => { stderr += c })
  const base = `http://127.0.0.1:${port}`
  const deadline = Date.now() + 30000
  while (Date.now() < deadline) {
    if (proc.exitCode !== null) throw new Error('服务提前退出：' + stderr)
    try { const r = await fetch(`${base}/api/session`); if (r.status) break } catch { /* 未监听 */ }
    await new Promise(r => setTimeout(r, 150))
  }
  const login = await fetch(`${base}/api/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ password: PW }) })
  const body = await login.json()
  assert.ok(body.token, '登录拿 token')
  return { proc, base, token: body.token }
}
before(async () => {
  dbDir = mkdtempSync(join(tmpdir(), 'qijian-residual-cloud-'))
  dbPath = join(dbDir, 'test.sqlite')
  const started = await startServer(await freePort())
  child = started.proc; BASE = started.base; token = started.token
})
after(() => {
  try { child?.kill() } catch { /* 已退出 */ }
  try { rmSync(dbDir, { recursive: true, force: true }) } catch { /* 忽略 */ }
})

const authHeaders = (t = token) => ({ 'Content-Type': 'application/json', Authorization: `Bearer ${t}` })
async function put(body, base = BASE, t = token) {
  const r = await fetch(`${base}/api/state`, { method: 'PUT', headers: authHeaders(t), body: JSON.stringify(body) })
  return { status: r.status, body: await r.json().catch(() => null) }
}
async function get(base = BASE, t = token) {
  const r = await fetch(`${base}/api/state`, { headers: authHeaders(t) })
  return { status: r.status, body: await r.json().catch(() => null) }
}
const ackAll = shrink => (shrink?.shrinks || [shrink]).map(({ key, prev, next }) => ({ key, prev, next }))
// force 重置到指定状态（缩水时 ack 全部命中），返回新 base 戳
async function forceReset(state) {
  let r = await put({ state, force: true, forceIntent: 'restore', forceAt: Date.now() })
  if (r.status === 409 && r.body.code === 'force-shrink')
    r = await put({ state, force: true, forceIntent: 'restore', forceAt: Date.now(), shrinkAck: ackAll(r.body.shrink) })
  assert.equal(r.status, 200, 'forceReset: ' + JSON.stringify(r.body))
  return r.body.updatedAt
}

const YWX = 'assistant-yanweixi', YS = 'assistant-yanshuo'
const msgs = (n, tag = 'm', chars = 0) => Array.from({ length: n }, (_, i) => ({
  id: tag + i, role: 'user', content: chars ? '字'.repeat(chars) : '消息' + i,
  at: new Date(1700000000000 + i * 1000).toISOString(),
}))
function richState(n = 100) {
  return {
    version: 3,
    assistants: [{ id: YWX, name: '晏未晞' }, { id: YS, name: '言朔' }],
    conversations: { [YWX]: [{ id: 'c1', assistantId: YWX, title: '标题', messages: msgs(n, 'm', 10) }] },
    messages: {},
    memory: { [YWX]: '记'.repeat(500) },
    memoryEntries: { [YWX]: [{ id: 'e1', title: 't', content: 'c' }] },
    prompt: { [YWX]: '提示'.repeat(50) },
    worldbook: { [YWX]: '世界'.repeat(50) },
    worldEntries: Array.from({ length: 20 }, (_, i) => ({ id: 'w' + i, title: 'w' + i, content: '内容' + i })),
    bindings: { [YWX]: { modelProfileId: 'mp1', mcpIds: null, keyId: '' } },
    characters: { [YWX]: { name: '晏未晞', description: '描述' }, [YS]: { name: '言朔' } },
    modelConfig: { [YWX]: { endpoint: 'https://example.com', model: 'm1' } },
    userSettings: { [YWX]: { callName: '惟', preferences: '偏好'.repeat(20) } },
    mcpConnections: { [YWX]: [{ id: 'mcp1', name: '服务' }] },
    projects: [{ id: 'p1', title: 'p1' }],
    modelProfiles: [{ id: 'mp1' }],
    themePrefs: { theme: 'night', font: 'sans', scale: 120, radius: 16, chatBackground: 'theme', chatBgOpacity: 100, bubble: 'soft' },
    chatPool: { worldIds: ['w1', 'w2'], mcpIds: ['m1'] },
    timeZone: 'Asia/Tokyo',
    futureField: { nested: '新版字段' },
  }
}

test('P1-3 shrinkAck 全字段：只 ack 首个/漏一个都不放行，逐项 ack 才放行', async () => {
  const base = await forceReset(richState(100))
  // 三处同时整清：消息 100→10、记忆 500→0、世界书条目 20→0
  const shrunk = { ...richState(10), memory: { [YWX]: '' }, worldEntries: [] }
  let r = await put({ state: shrunk, baseUpdatedAt: base, intentionalShrink: true })
  assert.equal(r.status, 409); assert.equal(r.body.code, 'shrink')
  const keys = r.body.shrink.shrinks.map(s => s.key)
  for (const key of ['messages', 'memoryChars', 'worldEntries'])
    assert.ok(keys.includes(key), '全部命中字段都报出，缺 ' + key + '：' + keys.join(','))
  assert.match(r.body.error, /聊天消息/, '错误文案列全')
  assert.match(r.body.error, /长期记忆文本/)
  assert.match(r.body.error, /世界书条目/)
  // 只 ack 首个字段（旧旁路）不放行
  const first = r.body.shrink.shrinks[0]
  r = await put({ state: shrunk, baseUpdatedAt: base, intentionalShrink: true, shrinkAck: { key: first.key, prev: first.prev, next: first.next } })
  assert.equal(r.status, 409, '单 ack 首字段不放行')
  // ack 全部但漏一个不放行
  const all = ackAll(r.body.shrink)
  r = await put({ state: shrunk, baseUpdatedAt: base, intentionalShrink: true, shrinkAck: all.slice(1) })
  assert.equal(r.status, 409, '漏 ack 一项不放行')
  // 逐项 ack 全对放行
  r = await put({ state: shrunk, baseUpdatedAt: base, intentionalShrink: true, shrinkAck: all })
  assert.equal(r.status, 200, JSON.stringify(r.body))
  // force 路同样全字段：恢复小状态时只 ack 首个不放行
  await forceReset(richState(100))
  r = await put({ state: shrunk, force: true, forceIntent: 'restore', forceAt: Date.now() })
  assert.equal(r.status, 409); assert.equal(r.body.code, 'force-shrink')
  const fFirst = r.body.shrink.shrinks[0]
  r = await put({ state: shrunk, force: true, forceIntent: 'restore', forceAt: Date.now(), shrinkAck: [{ key: fFirst.key, prev: fFirst.prev, next: fFirst.next }] })
  assert.equal(r.status, 409, 'force 只 ack 首字段不放行')
  r = await put({ state: shrunk, force: true, forceIntent: 'restore', forceAt: Date.now(), shrinkAck: ackAll(r.body.shrink) })
  assert.equal(r.status, 200, 'force 逐项 ack 放行')
})

test('P1-3 intentionalShrink 无缩水不重置高水位：带 flag 阶梯删光仍被累计拦', async () => {
  let base = await forceReset(richState(100))
  // 每步带 intentionalShrink（旧/坏客户端常置此 flag）：100→51 合法
  let r = await put({ state: richState(51), baseUpdatedAt: base, intentionalShrink: true })
  assert.equal(r.status, 200, '51% 单步放行'); base = r.body.updatedAt
  // 51→26 累计 vs 峰值 100 过半：flag 没重置峰值，必须拦
  r = await put({ state: richState(26), baseUpdatedAt: base, intentionalShrink: true })
  assert.equal(r.status, 409, '带 flag 阶梯第二步仍拦')
  assert.equal(r.body.shrink.shrinks.find(s => s.key === 'messages')?.prev, 100, '峰值仍是 100')
  // 真确认（ack 全对）后峰值重置，26→13 放行
  r = await put({ state: richState(26), baseUpdatedAt: base, intentionalShrink: true, shrinkAck: ackAll(r.body.shrink) })
  assert.equal(r.status, 200); base = r.body.updatedAt
  r = await put({ state: richState(13), baseUpdatedAt: base })
  assert.equal(r.status, 200, '确认后峰值重置不再拦')
})

test('P1-3 小量近清/同数掏空/characters/theme/chatPool/timeZone 缩水拦，日常小改放行', async () => {
  // 小库种子：3 条长消息、99 字记忆、49 字用户设定、只填头像/语言
  // 的角色卡、主题自定义 2 项、勾选池显式清单、东京时区
  const seed = () => ({
    ...richState(0),
    conversations: { [YWX]: [{ id: 'c1', assistantId: YWX, messages: msgs(3, 's', 20) }] },
    memory: { [YWX]: '记'.repeat(99) },
    memoryEntries: { [YWX]: [{ id: 'e1', title: '题', content: '文'.repeat(40) }, { id: 'e2', title: '题', content: '文'.repeat(40) }] },
    userSettings: { [YWX]: { preferences: '偏'.repeat(49) } },
    characters: { [YWX]: { name: '晏未晞', avatar: 'data:image/png;base64,xx' }, [YS]: { name: '言朔', language: '日语' } },
    worldEntries: [{ id: 'w1', title: 'w1', content: '内容' }],
  })
  const base = await forceReset(seed())
  const clears = [
    ['messages', { conversations: { [YWX]: [{ id: 'c1', messages: msgs(1, 's', 20) }] } }, '消息 3→1 小量近清'],
    ['memoryChars', { memory: { [YWX]: 'x' } }, '记忆 99→1 字'],
    ['userSettingsChars', { userSettings: { [YWX]: { preferences: 'x' } } }, '用户设定 49→1 字'],
    ['messageChars', { conversations: { [YWX]: [{ id: 'c1', messages: msgs(3, 's', 0).map(m => ({ ...m, content: '' })) }] } }, '同数掏空消息正文'],
    ['memoryEntryChars', { memoryEntries: { [YWX]: [{ id: 'e1', title: '', content: '' }, { id: 'e2', title: '', content: '' }] } }, '同数掏空记忆条目'],
    ['characters', { characters: { [YWX]: { name: '晏未晞' }, [YS]: { name: '言朔' } } }, '只填头像/语言的角色卡被清'],
    ['themeCustom', { themePrefs: { theme: 'lavender', font: 'sans', scale: 100, radius: 16, chatBackground: 'theme', chatBgOpacity: 100, bubble: 'soft' } }, '主题自定义回默认壳'],
    ['chatPoolCustom', { chatPool: { worldIds: null, mcpIds: null } }, '勾选池回 null'],
    ['chatPoolCustom', { chatPool: null }, '勾选池 null 墓碑整清'],
    ['timeZoneCustom', { timeZone: 'Asia/Shanghai' }, '时区回默认'],
  ]
  for (const [key, patch, label] of clears) {
    const r = await put({ state: { ...seed(), ...patch }, baseUpdatedAt: base })
    assert.equal(r.status, 409, label + ' 应拦：' + JSON.stringify(r.body))
    assert.ok(r.body.shrink.shrinks.some(s => s.key === key), label + ' 命中 ' + key + '：' + r.body.shrink.shrinks.map(s => s.key).join(','))
  }
  // timeZone 缺席同样拦
  const noTz = seed(); delete noTz.timeZone
  let r = await put({ state: noTz, baseUpdatedAt: base })
  assert.equal(r.status, 409, '时区缺席应拦')
  assert.ok(r.body.shrink.shrinks.some(s => s.key === 'timeZoneCustom'))
  // 反向误拦放行：日常小改不弹确认
  const daily = [
    [{ conversations: { [YWX]: [{ id: 'c1', messages: msgs(2, 's', 20) }] } }, '删 1 条消息 3→2'],
    [{ memory: { [YWX]: '记'.repeat(60) } }, '记忆 99→60 字'],
    [{ themePrefs: { ...seed().themePrefs, scale: 100 } }, '主题改回一项默认（自定义 2→1）'],
    [{ chatPool: { worldIds: ['w1'], mcpIds: ['m1'] } }, '勾选池取消一项'],
    [{ timeZone: 'Asia/Osaka' }, '时区换另一个非默认'],
    [{ characters: { [YWX]: { name: '晏未晞', avatar: 'data:image/png;base64,yy' }, [YS]: { name: '言朔', language: '英语' } } }, '换头像/语言值'],
  ]
  for (const [patch, label] of daily) {
    await forceReset(seed())
    const freshBase = (await get()).body.updatedAt
    r = await put({ state: { ...seed(), ...patch }, baseUpdatedAt: freshBase })
    assert.equal(r.status, 200, label + ' 应放行：' + JSON.stringify(r.body))
  }
})

test('P1-4 墓碑落云端不复活：assistants 空/chatPool null/timeZone 缺席/未知字段往返', async () => {
  let base = await forceReset(richState(10))
  // assistants 删光（version 3）：缩水确认后落盘，GET 不被迁移填回
  let r = await put({ state: { ...richState(10), assistants: [] }, baseUpdatedAt: base })
  assert.equal(r.status, 409, '助手删光先确认')
  r = await put({ state: { ...richState(10), assistants: [] }, baseUpdatedAt: base, intentionalShrink: true, shrinkAck: ackAll(r.body.shrink) })
  assert.equal(r.status, 200, JSON.stringify(r.body)); base = r.body.updatedAt
  assert.deepEqual((await get()).body.state.assistants, [], 'assistants 空墓碑不复活')
  // chatPool null + timeZone 缺席 + 未知字段保留
  const tomb = { ...richState(10), assistants: [], chatPool: null, futureField: { nested: '新版字段', extra: [1, 2] } }
  delete tomb.timeZone
  r = await put({ state: tomb, baseUpdatedAt: base })
  assert.equal(r.status, 409, 'chatPool/timeZone 整清先确认')
  r = await put({ state: tomb, baseUpdatedAt: base, intentionalShrink: true, shrinkAck: ackAll(r.body.shrink) })
  assert.equal(r.status, 200, JSON.stringify(r.body))
  const back = (await get()).body.state
  assert.equal(back.chatPool, null, 'chatPool null 墓碑保留')
  assert.ok(!('timeZone' in back), 'timeZone 缺席保留')
  assert.deepEqual(back.futureField, { nested: '新版字段', extra: [1, 2] }, '未知字段往返不丢')
})

test('P1-4 三方合并子字段级：各改各的都保留，同字段双改云端胜+冲突明示', () => {
  const base = richState(3)
  const local = structuredClone(base)
  const cloud = structuredClone(base)
  // 会话 props：本机改 title、云端改 summary
  local.conversations[YWX][0].title = '本机标题'
  cloud.conversations[YWX][0].summary = '云端摘要'
  // bindings/characters/themePrefs/chatPool/未知字段/条目各改子字段
  local.bindings[YWX].modelProfileId = 'mp-local'
  cloud.bindings[YWX].keyId = 'key-cloud'
  local.characters[YWX].description = '本机描述'
  cloud.characters[YWX].greeting = '云端开场'
  local.themePrefs.theme = 'paper'
  cloud.themePrefs.scale = 130
  local.chatPool.worldIds = ['w9']
  cloud.chatPool.mcpIds = ['m9']
  local.futureField = { a: '本机', nested: '原' }
  cloud.futureField = { b: '云端', nested: '原' }
  local.assistants[0].name = '本机名'
  cloud.assistants[0].avatar = 'cloud-avatar'
  local.worldEntries[0].title = '本机条目标题'
  cloud.worldEntries[0].content = '云端条目内容'
  const { state, conflicts } = mergeCloudSnapshot({ base, local, cloud })
  assert.deepEqual(conflicts, [], '各改各的不算冲突：' + conflicts.join(','))
  assert.equal(state.conversations[YWX][0].title, '本机标题', '本机 title 不被云端 props 整包盖掉')
  assert.equal(state.conversations[YWX][0].summary, '云端摘要')
  assert.equal(state.bindings[YWX].modelProfileId, 'mp-local')
  assert.equal(state.bindings[YWX].keyId, 'key-cloud')
  assert.equal(state.characters[YWX].description, '本机描述')
  assert.equal(state.characters[YWX].greeting, '云端开场')
  assert.equal(state.themePrefs.theme, 'paper')
  assert.equal(state.themePrefs.scale, 130)
  assert.deepEqual(state.chatPool.worldIds, ['w9'])
  assert.deepEqual(state.chatPool.mcpIds, ['m9'])
  assert.deepEqual(state.futureField, { a: '本机', b: '云端', nested: '原' }, '未知字段子字段合并')
  assert.equal(state.assistants[0].name, '本机名')
  assert.equal(state.assistants[0].avatar, 'cloud-avatar')
  assert.equal(state.worldEntries[0].title, '本机条目标题')
  assert.equal(state.worldEntries[0].content, '云端条目内容')
  // 同一子字段双改：云端胜 + 冲突明示（不再静默丢本机）
  const local2 = structuredClone(base); const cloud2 = structuredClone(base)
  local2.conversations[YWX][0].title = '本机标题'
  cloud2.conversations[YWX][0].title = '云端标题'
  local2.bindings[YWX].modelProfileId = 'mp-local'
  cloud2.bindings[YWX].modelProfileId = 'mp-cloud'
  const merged2 = mergeCloudSnapshot({ base, local: local2, cloud: cloud2 })
  assert.equal(merged2.state.conversations[YWX][0].title, '云端标题')
  assert.equal(merged2.state.bindings[YWX].modelProfileId, 'mp-cloud')
  assert.ok(merged2.conflicts.includes('conversations'), 'props 双改冲突明示')
  assert.ok(merged2.conflicts.includes('bindings'), 'bindings 子字段双改冲突明示')
})

test('P1-4 合并墓碑：assistants 空/chatPool null/timeZone 与 themePrefs 缺席/未知字段删除', () => {
  const base = richState(3)
  const local = structuredClone(base)
  const cloud = structuredClone(base)
  cloud.assistants = []
  cloud.chatPool = { worldIds: null, mcpIds: null }
  delete cloud.timeZone
  delete cloud.themePrefs
  delete cloud.futureField
  const { state } = mergeCloudSnapshot({ base, local, cloud })
  assert.deepEqual(state.assistants, [], '云端删光助手合并为空')
  assert.deepEqual(state.chatPool, { worldIds: null, mcpIds: null }, 'chatPool 逐键 null 墓碑')
  assert.ok(!('timeZone' in state), 'timeZone 删除缺席')
  assert.deepEqual(state.themePrefs, {}, 'themePrefs 删除为空对象（apply 落默认）')
  assert.ok(!('futureField' in state), '未知字段删除生效')
})

test('P1-4 App 接线：exact 墓碑落 state/未知字段 extras/祖先只记实际 payload', () => {
  const app = readFileSync(join(ROOT, 'src', 'App.tsx'), 'utf8')
  assert.match(app, /applySnapshot\(merged,\{exact:true\}\)/, '合并结果 exact 落 state')
  assert.match(app, /if \(Array\.isArray\(data\.assistants\) \|\| exact\) setAssistants\(restoredNames\)/, 'assistants 空也落')
  assert.match(app, /setChatPool\(normalizePool\(data\.chatPool \?\? null\)\)/, 'chatPool null 落默认池')
  assert.match(app, /if \(exact \|\| 'timeZone' in data\) setTimeZone\(normalizeTimeZone/, 'timeZone 缺席 exact 回默认')
  assert.match(app, /cloudExtrasRef\.current = Object\.fromEntries/, '未知字段收进 extras')
  assert.match(app, /\{\s*\.\.\.cloudExtrasRef\.current, version: CLOUD_SNAPSHOT_VERSION,/, 'getSnapshot 带回未知字段且 version 为当前快照版')
  assert.match(app, /rememberCloudBase\(repairState\)/, 'repair 祖先记实际 payload')
  assert.match(app, /rememberCloudBase\(uploadState\)/, '首次迁移祖先记实际 payload')
  assert.doesNotMatch(app, /rememberCloudBase\(latestSnapshot\.current\)/, '不再拿 ack 时最新状态当祖先')
  assert.match(app, /shrinkAck:shrinkAckList\(shrink\)/, 'intentionalShrink ack 逐项回显')
  assert.match(app, /extra\.shrinkAck=shrinkAckList\(shrink\)/, 'force ack 逐项回显')
})

test('云 P2：PATCH 同源检查 + readBody 超限 413 真响应', async () => {
  await forceReset(richState(5))
  // PATCH 跨源拒绝、同源不被同源门拦（memory record 端点）
  const patchUrl = `${BASE}/api/memory/records/123e4567-e89b-12d3-a456-426614174000`
  let r = await fetch(patchUrl, { method: 'PATCH', headers: { ...authHeaders(), Origin: 'https://evil.example' }, body: JSON.stringify({ person: YWX }) })
  assert.equal(r.status, 403, 'PATCH 跨源拒绝')
  await r.text()
  r = await fetch(patchUrl, { method: 'PATCH', headers: { ...authHeaders(), Origin: BASE }, body: JSON.stringify({ person: YWX }) })
  assert.notEqual(r.status, 403, 'PATCH 同源放行到业务层')
  await r.text()
  // 超限正文：413 JSON 真发出来（此前 destroy 连接客户端只见断开）
  const big = { state: { ...richState(5), padding: 'x'.repeat(3 * 1024 * 1024) }, baseUpdatedAt: (await get()).body.updatedAt }
  r = await fetch(`${BASE}/api/state`, { method: 'PUT', headers: authHeaders(), body: JSON.stringify(big) })
  assert.equal(r.status, 413, 'PUT 超限 413')
  assert.match((await r.json()).error, /过大|2 MB/)
  r = await fetch(`${BASE}/api/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ password: 'x'.repeat(3 * 1024 * 1024) }) })
  assert.equal(r.status, 413, 'login 超限 413')
  await r.text()
  // 服务仍活、云端原文不变
  const after413 = await get()
  assert.equal(after413.status, 200)
  assert.equal(after413.body.state.conversations[YWX][0].messages.length, 5)
})

test('云 P2：双进程同 base 并发 PUT 一成一 stale + 失败账清理不误清活跃锁', async () => {
  const base = await forceReset(richState(20))
  const second = await startServer(await freePort())
  try {
    const stateA = { ...richState(20), memory: { [YWX]: '甲'.repeat(500) } }
    const stateB = { ...richState(20), memory: { [YWX]: '乙'.repeat(500) } }
    const [ra, rb] = await Promise.all([
      put({ state: stateA, baseUpdatedAt: base }),
      put({ state: stateB, baseUpdatedAt: base }, second.base, second.token),
    ])
    assert.deepEqual([ra.status, rb.status].sort(), [200, 409], '并发同 base 一成一拒：' + JSON.stringify([ra.body, rb.body]))
    const loser = ra.status === 409 ? ra : rb
    assert.equal(loser.body.code, 'stale', '后到者在事务内看到新戳被 stale 拒')
    // 失败账：连续错密码仍触发 429（清理只清过期/超量，不清活跃锁）
    let last = 0
    for (let i = 0; i < 11; i++) {
      const r = await fetch(`${second.base}/api/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ password: 'wrong-' + i }) })
      last = r.status
      await r.text()
    }
    assert.equal(last, 429, '活跃失败锁不被清理误清')
  } finally {
    try { second.proc.kill() } catch { /* 已退出 */ }
  }
  // 清理机制接线（过期/容量/定期，外部不可直接观测内存账）
  const server = readFileSync(join(ROOT, 'src', 'server.mjs'), 'utf8')
  assert.match(server, /function pruneAuthMaps/, 'pruneAuthMaps 存在')
  assert.match(server, /AUTH_MAP_CAPS/, 'sessions/failures 容量上限')
  assert.match(server, /setInterval\(\(\) => pruneAuthMaps\(\)/, '定期清理')
  assert.match(server, /BEGIN IMMEDIATE[\s\S]{0,400}SELECT payload, updated_at FROM app_state/, 'PUT 事务内重读判定')
})
