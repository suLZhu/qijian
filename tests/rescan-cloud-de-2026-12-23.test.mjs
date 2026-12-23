// 残留 P1-D/E 全修：云缩水阈值可绕 + 409 合并只合会话。
// D 起真 server 故障注入（小库整清/文本类/单份绑定/阶梯缩水累计
// 高水位/force 重置/同毫秒戳单调）；E 三方合并纯函数真执行 +
// App 接线断言（App.tsx 含 JSX 不能直接 import）。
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
const PW = 'rescan-cloud-de-password'
const SECRET = 'ef'.repeat(32)
let child, dbDir, BASE, token

function freePort() {
  return new Promise((res, rej) => {
    const probe = createServer()
    probe.once('error', rej)
    probe.listen(0, '127.0.0.1', () => { const port = probe.address().port; probe.close(() => res(port)) })
  })
}
before(async () => {
  dbDir = mkdtempSync(join(tmpdir(), 'qijian-rescan-cloud-de-'))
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
const msgs = (n, tag = 'm') => Array.from({ length: n }, (_, i) => ({ id: tag + i, role: 'user', content: '消息' + i, at: new Date(1700000000000 + i * 1000).toISOString() }))
// 小库：19 条消息 + 各集合 1~2 份 + 长文本（旧阈值下整清不拦的量级）
function smallState(n = 19) {
  return {
    version: 3,
    assistants: [{ id: YWX, name: '晏未晞' }, { id: YS, name: '言朔' }],
    conversations: { [YWX]: [{ id: 'c1', assistantId: YWX, messages: msgs(n) }] },
    messages: {},
    memory: { [YWX]: '长期记忆'.repeat(50) },
    memoryEntries: { [YWX]: [{ id: 'e1', title: 't', content: 'c' }, { id: 'e2', title: 't', content: 'c' }] },
    prompt: { [YWX]: '提示词内容'.repeat(40) },
    worldbook: { [YWX]: '世界书文本'.repeat(40) },
    worldEntries: [{ id: 'w1', title: 'w1' }, { id: 'w2', title: 'w2' }],
    bindings: { [YWX]: { modelProfileId: 'mp1', mcpIds: null, keyId: '' }, [YS]: { modelProfileId: '', mcpIds: null, keyId: '' } },
    characters: { [YWX]: { name: '晏未晞', description: '自定义角色描述' }, [YS]: { name: '言朔' } },
    modelConfig: { [YWX]: { endpoint: 'https://example.com', model: 'm1' }, [YS]: { endpoint: '', model: '' } },
    userSettings: { [YWX]: { callName: '惟', preferences: '偏好'.repeat(30) } },
    mcpConnections: { [YWX]: [{ id: 'mcp1', name: '服务' }] },
    projects: [{ id: 'p1', title: 'p1' }, { id: 'p2', title: 'p2' }],
    modelProfiles: [{ id: 'mp1' }, { id: 'mp2' }],
    themePrefs: { theme: 'paper' }, timeZone: 'Asia/Shanghai',
  }
}
const msgCount = state => Object.values(state?.conversations || {}).flatMap(l => l).reduce((n, c) => n + (c.messages?.length || 0), 0)

test('D 云缩水：小库整清/文本类/单份字段清空一律 409，日常小删放行', async () => {
  let r = await put({ state: smallState() })
  assert.equal(r.status, 200, JSON.stringify(r.body))
  let base = r.body.updatedAt

  // 小库空读：19 条 + 1 条新消息整包清空（旧阈值 messages≥20 不拦）
  const emptyRead = { version: 3, assistants: smallState().assistants, conversations: { [YWX]: [{ id: 'new', messages: msgs(1, 'n') }] }, memory: {}, memoryEntries: {}, prompt: {}, worldbook: {}, worldEntries: [], bindings: {}, characters: {}, projects: [], modelProfiles: [] }
  r = await put({ state: emptyRead, baseUpdatedAt: base })
  assert.equal(r.status, 409); assert.equal(r.body.code, 'shrink')

  // 逐字段单独清空（消息不动）：文本类/单份绑定/角色卡/模型配置/
  // 用户设定/MCP/各小集合清零都必须拦，云端原文不变
  const clears = [
    ['memoryChars', { memory: { [YWX]: '' } }],
    ['promptChars', { prompt: {} }],
    ['worldbookChars', { worldbook: { [YWX]: '' } }],
    ['bindings', { bindings: { [YWX]: { modelProfileId: '', mcpIds: null, keyId: '' } } }],
    ['characters', { characters: { [YWX]: { name: '晏未晞' }, [YS]: { name: '言朔' } } }],
    ['modelConfigs', { modelConfig: { [YWX]: { endpoint: '', model: '' } } }],
    ['userSettingsChars', { userSettings: { [YWX]: { callName: '', preferences: '' } } }],
    ['mcpConnections', { mcpConnections: { [YWX]: [] } }],
    ['memoryEntries', { memoryEntries: { [YWX]: [] } }],
    ['worldEntries', { worldEntries: [] }],
    ['projects', { projects: [] }],
    ['modelProfiles', { modelProfiles: [] }],
    ['assistants', { assistants: [{ id: YWX, name: '晏未晞' }] }],
  ]
  for (const [key, patch] of clears) {
    const res = await put({ state: { ...smallState(), ...patch }, baseUpdatedAt: base })
    assert.equal(res.status, 409, key + ' 清空应拒：' + JSON.stringify(res.body))
    assert.equal(res.body.shrink.key, key, key + ' 命中键')
  }
  assert.equal(msgCount((await get()).body.state), 19, '拒绝后云端不变')

  // 文本留一份短的删光长文本：字数规则拦（计数规则看不出）
  r = await put({ state: { ...smallState(), memory: { [YWX]: '短' } }, baseUpdatedAt: base })
  assert.equal(r.status, 409); assert.equal(r.body.shrink.key, 'memoryChars')

  // 日常小删放行：删 2 条消息、1 条世界书、1 个预设、1 个项目
  r = await put({ state: smallState(17), baseUpdatedAt: base })
  assert.equal(r.status, 200, '删 2 条消息放行'); base = r.body.updatedAt
  r = await put({ state: { ...smallState(17), worldEntries: [{ id: 'w1', title: 'w1' }], modelProfiles: [{ id: 'mp1' }], projects: [{ id: 'p1', title: 'p1' }] }, baseUpdatedAt: base })
  assert.equal(r.status, 200, '各删一份放行：' + JSON.stringify(r.body)); base = r.body.updatedAt
  // 再删光最后一份世界书 = 清零，拦（高水位 2）
  r = await put({ state: { ...smallState(17), worldEntries: [], modelProfiles: [{ id: 'mp1' }], projects: [{ id: 'p1', title: 'p1' }] }, baseUpdatedAt: base })
  assert.equal(r.status, 409, '世界书删到 0 拦'); assert.equal(r.body.shrink.key, 'worldEntries')
  // 确认删除出口仍通：intentionalShrink + 当前 base
  r = await put({ state: { ...smallState(17), worldEntries: [], modelProfiles: [{ id: 'mp1' }], projects: [{ id: 'p1', title: 'p1' }] }, baseUpdatedAt: base, intentionalShrink: true, shrinkAck: { key: 'worldEntries', prev: 2, next: 0 } })
  assert.equal(r.status, 200, '确认后放行'); base = r.body.updatedAt
})

test('D 阶梯缩水：单步保留 51% 累计过半被高水位拦，确认/force 重置峰值', async () => {
  const big = n => ({ ...smallState(n), worldEntries: [{ id: 'w1', title: 'w1' }], modelProfiles: [{ id: 'mp1' }], projects: [{ id: 'p1', title: 'p1' }] })
  let r = await put({ state: big(100), baseUpdatedAt: (await get()).body.updatedAt })
  assert.equal(r.status, 200, JSON.stringify(r.body))
  let base = r.body.updatedAt
  // 100 → 51 单步合法
  r = await put({ state: big(51), baseUpdatedAt: base })
  assert.equal(r.status, 200, '51% 单步放行'); base = r.body.updatedAt
  // 51 → 26 单步仍 >50%，累计 vs 峰值 100 已过半：拦
  r = await put({ state: big(26), baseUpdatedAt: base })
  assert.equal(r.status, 409, '阶梯第二步累计拦')
  assert.equal(r.body.shrink.key, 'messages')
  assert.match(r.body.shrink.label, /累计/)
  assert.equal(r.body.shrink.prev, 100)
  assert.equal(msgCount((await get()).body.state), 51, '云端停在 51')
  // 用户确认删除：放行且峰值重置，之后 26 → 13 正常放行
  const ladderAck = { key: r.body.shrink.key, prev: r.body.shrink.prev, next: r.body.shrink.next }
  r = await put({ state: big(26), baseUpdatedAt: base, intentionalShrink: true })
  assert.equal(r.status, 409, '无 ack 回显不放行')
  r = await put({ state: big(26), baseUpdatedAt: base, intentionalShrink: true, shrinkAck: ladderAck })
  assert.equal(r.status, 200); base = r.body.updatedAt
  r = await put({ state: big(13), baseUpdatedAt: base })
  assert.equal(r.status, 200, '峰值重置后不再被旧峰值拦'); base = r.body.updatedAt
  // 文本阶梯：记忆 1000 字 → 600 → 360，累计过半拦
  const textState = chars => ({ ...big(13), memory: { [YWX]: '记'.repeat(chars) } })
  r = await put({ state: textState(1000), baseUpdatedAt: base })
  assert.equal(r.status, 200); base = r.body.updatedAt
  r = await put({ state: textState(600), baseUpdatedAt: base })
  assert.equal(r.status, 200); base = r.body.updatedAt
  r = await put({ state: textState(360), baseUpdatedAt: base })
  assert.equal(r.status, 409, '文本阶梯累计拦'); assert.equal(r.body.shrink.key, 'memoryChars')
  // force 恢复小状态：重置峰值，后续普通保存不被旧峰值拦
  r = await put({ state: big(10), force: true, forceIntent: 'restore', forceAt: Date.now() })
  assert.equal(r.status, 409, 'force 大幅缩水先二次确认'); assert.equal(r.body.code, 'force-shrink')
  r = await put({ state: big(10), force: true, forceIntent: 'restore', forceAt: Date.now(), shrinkAck: { key: r.body.shrink.key, prev: r.body.shrink.prev, next: r.body.shrink.next } })
  assert.equal(r.status, 200, JSON.stringify(r.body)); base = r.body.updatedAt
  r = await put({ state: big(6), baseUpdatedAt: base })
  assert.equal(r.status, 200, 'force 后峰值重置'); base = r.body.updatedAt
  // updatedAt 单调：连发保存戳严格递增（同毫秒不撞戳放行旧 base）
  let prevStamp = base
  for (let i = 0; i < 5; i++) {
    const res = await put({ state: big(6 + i), baseUpdatedAt: prevStamp })
    assert.equal(res.status, 200)
    assert.ok(res.body.updatedAt > prevStamp, '戳严格递增 ' + prevStamp + ' -> ' + res.body.updatedAt)
    prevStamp = res.body.updatedAt
  }
  // 旧 base 仍 stale
  r = await put({ state: big(20), baseUpdatedAt: base })
  assert.equal(r.status, 409); assert.equal(r.body.code, 'stale')
})

test('E 三方合并：云端新字段不被本机旧值盖回，本机独有编辑保留', () => {
  const base = smallState(3)
  const local = structuredClone(base)
  const cloud = structuredClone(base)
  // 云端（另一设备）改：绑定、世界书标题、用户设定、助手名、主题
  cloud.bindings[YWX] = { modelProfileId: 'mp2', mcpIds: null, keyId: '' }
  cloud.worldEntries[0] = { id: 'w1', title: '云端新标题' }
  cloud.userSettings[YWX] = { callName: '惟惟', preferences: '新偏好' }
  cloud.assistants[0] = { id: YWX, name: '晏未晞·改' }
  cloud.themePrefs = { theme: 'night' }
  cloud.timeZone = 'Asia/Tokyo'
  // 本机改：提示词、加消息、加世界书条目、加项目
  local.prompt[YWX] = '本机新提示词'
  local.conversations[YWX][0].messages.push({ id: 'local-new', role: 'user', content: '本机新消息', at: '2026-12-23T00:00:00.000Z' })
  local.worldEntries.push({ id: 'w-local', title: '本机条目' })
  local.projects.push({ id: 'p-local', title: '本机项目' })
  const { state, conflicts } = mergeCloudSnapshot({ base, local, cloud })
  assert.deepEqual(conflicts, [])
  assert.equal(state.bindings[YWX].modelProfileId, 'mp2', '云端绑定不回滚')
  assert.equal(state.worldEntries.find(e => e.id === 'w1').title, '云端新标题')
  assert.equal(state.userSettings[YWX].callName, '惟惟')
  assert.equal(state.assistants[0].name, '晏未晞·改')
  assert.equal(state.themePrefs.theme, 'night')
  assert.equal(state.timeZone, 'Asia/Tokyo')
  assert.equal(state.prompt[YWX], '本机新提示词', '本机编辑保留')
  assert.ok(state.conversations[YWX][0].messages.some(m => m.id === 'local-new'))
  assert.ok(state.worldEntries.some(e => e.id === 'w-local'))
  assert.ok(state.projects.some(p => p.id === 'p-local'))
})

test('E 三方合并：双改同条目云端胜+冲突明示，删除语义正确', () => {
  const base = smallState(3)
  const local = structuredClone(base)
  const cloud = structuredClone(base)
  local.bindings[YWX] = { modelProfileId: 'mp-local', mcpIds: null, keyId: '' }
  cloud.bindings[YWX] = { modelProfileId: 'mp-cloud', mcpIds: null, keyId: '' }
  // 本机删世界书 w2（云端没动）→ 删除生效；云端删项目 p2 → 生效
  local.worldEntries = local.worldEntries.filter(e => e.id !== 'w2')
  cloud.projects = cloud.projects.filter(p => p.id !== 'p2')
  // 本机删记忆条目 e1、云端改 e1 → 保留云端改版
  local.memoryEntries[YWX] = local.memoryEntries[YWX].filter(e => e.id !== 'e1')
  cloud.memoryEntries[YWX][0] = { id: 'e1', title: '云端改版', content: 'c' }
  // 本机清记忆文本（云端没动）→ 空墓碑；云端清提示词 → 空墓碑
  local.memory[YWX] = ''
  cloud.prompt[YWX] = ''
  // 同消息双改 → 云端胜
  local.conversations[YWX][0].messages[0] = { ...local.conversations[YWX][0].messages[0], content: '本机改' }
  cloud.conversations[YWX][0].messages[0] = { ...cloud.conversations[YWX][0].messages[0], content: '云端改' }
  const { state, conflicts } = mergeCloudSnapshot({ base, local, cloud })
  assert.equal(state.bindings[YWX].modelProfileId, 'mp-cloud')
  assert.ok(conflicts.includes('bindings'), '冲突明示 bindings')
  assert.ok(conflicts.includes('conversations'), '冲突明示 conversations')
  assert.ok(!state.worldEntries.some(e => e.id === 'w2'), '本机删除生效')
  assert.ok(!state.projects.some(p => p.id === 'p2'), '云端删除生效')
  assert.equal(state.memoryEntries[YWX].find(e => e.id === 'e1').title, '云端改版', '删 vs 改保留改版')
  assert.equal(state.memory[YWX], '', '清文本墓碑盖掉旧值')
  assert.equal(state.prompt[YWX], '')
  assert.equal(state.conversations[YWX][0].messages[0].content, '云端改')
})

test('E 无祖先并集不回滚 + cloudWins 恢复云端且保留本机新消息', () => {
  const cloud = smallState(5)
  cloud.bindings[YWX] = { modelProfileId: 'mp-cloud', mcpIds: null, keyId: '' }
  const local = smallState(5)
  local.projects.push({ id: 'p-local', title: '本机项目' })
  const merged = mergeCloudSnapshot({ base: null, local, cloud })
  assert.equal(merged.state.bindings[YWX].modelProfileId, 'mp-cloud', '无祖先同条目云端胜')
  assert.ok(merged.conflicts.includes('bindings'))
  assert.ok(merged.state.projects.some(p => p.id === 'p-local'), '本机独有保留')
  // shrink 取消：本机空读（1 条新消息+全清）合并回云端
  const wiped = { version: 3, assistants: cloud.assistants, conversations: { [YWX]: [{ id: 'new', messages: [{ id: 'n1', role: 'user', content: '新消息', at: '2026-12-23T01:00:00.000Z' }] }] }, memory: {}, memoryEntries: {}, worldEntries: [], bindings: {}, characters: {}, projects: [], modelProfiles: [] }
  const restored = mergeCloudSnapshot({ base: cloud, local: wiped, cloud, cloudWins: true })
  assert.equal(msgCount(restored.state), 6, '云端 5 条恢复 + 本机新消息保留')
  assert.equal(restored.state.bindings[YWX].modelProfileId, 'mp-cloud')
  assert.equal(restored.state.worldEntries.length, 2)
  assert.ok(restored.state.memory[YWX].length > 0, '记忆文本恢复')
})

test('E App 接线：祖先快照维护 + cloudWins 取消路 + 冲突明示', () => {
  const app = readFileSync(join(ROOT, 'src', 'App.tsx'), 'utf8')
  assert.match(app, /mergeCloudSnapshot\(\{base:cloudBaseSnapshotRef\.current,local,cloud:cloudState,cloudWins:!!options\?\.cloudWins\}\)/)
  assert.match(app, /rememberCloudBase\(result\.state\)/, '加载 apply 记祖先')
  assert.match(app, /rememberCloudBase\(payloadState\)/, '保存 ack 记祖先')
  assert.match(app, /mergeCloudIntoLocal\(cloud\.state,cloud\.updatedAt,\{cloudWins:true\}\)/, 'shrink 取消走 cloudWins')
  assert.doesNotMatch(app, /if\(cloud\.state\)applySnapshot\(cloud\.state\)\s*\n\s*mergeCloudIntoLocal/, '不再先 apply 覆盖本机再合并')
  assert.match(app, /merged\.conflicts\.length/, '冲突字段进通知')
})

// ── 扩大探查：云端/调度/查岗/原生全链新增发现 ─────────────────────
import { createLifeWorkflow, listLifeWorkflows, setLifeWorkflowPaused, dueLifeWorkflows, claimLifeWorkflow, releaseLifeWorkflowClaim } from '../src/autonomyLife.mjs'
const memStorage = () => {
  const m = new Map()
  return { get length() { return m.size }, key: i => [...m.keys()][i] ?? null,
    getItem: k => m.get(String(k)) ?? null, setItem: (k, v) => m.set(String(k), String(v)),
    removeItem: k => m.delete(String(k)) }
}

test('扩大·云：大中文快照 PUT/GET 往返不打坏多字节字符', async () => {
  const text = '栖间记忆文本测试'.repeat(20000)
  const state = { ...smallState(3), memory: { [YWX]: text } }
  let r = await put({ state, baseUpdatedAt: (await get()).body.updatedAt, intentionalShrink: true, shrinkAck: { key: 'x', prev: 0, next: 0 } })
  if (r.status === 409 && r.body.shrink) {
    r = await put({ state, baseUpdatedAt: r.body.updatedAt, intentionalShrink: true, shrinkAck: { key: r.body.shrink.key, prev: r.body.shrink.prev, next: r.body.shrink.next } })
  }
  assert.equal(r.status, 200, JSON.stringify(r.body))
  const back = (await get()).body.state.memory[YWX]
  assert.equal(back, text, '逐 chunk 解码会把跨界中文打成替换字符')
})

test('扩大·调度：手动暂停错过 once 后恢复真重排，不变僵尸', () => {
  const s = memStorage(), T0 = Date.now()
  const w = createLifeWorkflow('a', { name: '一次性', trigger: { type: 'once' }, nextWakeInMinutes: 5 }, T0, s)
  assert.equal(setLifeWorkflowPaused('a', w.id, true, T0 + 60000, s), true)
  // 暂停期间错过原定时间，手动恢复
  assert.equal(setLifeWorkflowPaused('a', w.id, false, T0 + 60 * 60000, s), true)
  const row = listLifeWorkflows('a', s)[0]
  assert.ok(row.nextWakeAt > T0 + 60 * 60000, '恢复后有下一次唤醒，不是 nextWakeAt=0 僵尸')
  assert.equal(dueLifeWorkflows('a', row.nextWakeAt, s).length, 1, '到期真能跑')
  assert.match(row.runs.at(-1).summary, /重新排程/)
})

test('扩大·调度：投递闸关释放认领不记失败，15 分钟后可重试', () => {
  const s = memStorage(), T0 = Date.now()
  const w = createLifeWorkflow('a', { name: '工作流', trigger: { type: 'once' }, nextWakeInMinutes: 5 }, T0, s)
  assert.ok(claimLifeWorkflow('a', w.id, T0 + 5 * 60000, s))
  const released = releaseLifeWorkflowClaim('a', w.id, '投递前闸门已关闭', T0 + 6 * 60000, s)
  assert.ok(released && released.retryAt === T0 + 21 * 60000)
  const row = listLifeWorkflows('a', s)[0]
  assert.equal(row.failureStreak || 0, 0, '闸门暂缓不记连败')
  assert.equal(row.paused, false)
  assert.equal(row.runs.at(-1).failed, false)
  assert.equal(dueLifeWorkflows('a', released.retryAt, s).length, 1)
})

test('扩大·接线：投递闸/晚安文本/工作流落盘失败/PIN 节流真接线', () => {
  const app = readFileSync(join(ROOT, 'src', 'App.tsx'), 'utf8')
  assert.match(app, /autonomyDeliveryGate\(target/, '投递复查接线')
  assert.match(app, /releaseLifeWorkflowClaim\(target,wf\.id/, '闸关释放认领不记失败')
  assert.match(app, /sentinelEventFromUserText\(target,text\)/, '用户晚安上屏即登记，失败回合也认')
  assert.match(app, /detail\?\.error\)recordUserNotice\('工作流保存失败/, '工作流落盘失败明示')
  const store = readFileSync(join(ROOT, 'android/app/src/main/java/com/sulzhu/aihome/AppLockStore.java'), 'utf8')
  assert.match(store, /pinFailCount/, 'PIN 试错节流落盘')
  assert.match(store, /pinRetryAfterMs/, 'PIN 冷却可查')
  const server = readFileSync(join(ROOT, 'src', 'server.mjs'), 'utf8')
  assert.match(server, /AI_HOME_TRUST_PROXY/, '转发头仅显式信任反代时读取')
})

test('扩大·云：伪造转发头不能绕登录限流', async () => {
  let last
  for (let i = 0; i < 11; i++) {
    const r = await fetch(`${BASE}/api/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'cf-connecting-ip': '203.0.113.' + i, 'x-forwarded-for': '198.51.100.' + i },
      body: JSON.stringify({ password: 'wrong-password-' + i }),
    })
    last = r.status
    await r.text()
  }
  assert.equal(last, 429, '轮换伪造 IP 头仍按真实来源限流')
})
