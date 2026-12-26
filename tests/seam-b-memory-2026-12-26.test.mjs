// B 域接缝 P1-8~14 回归（2026-12-26）：锚点/销毁抑制/提议称呼/
// L3 工具/allow_memory_search/session 瘦身/server 记忆表面对齐。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import {
  blankMemoryState, blankIdentityCard, appendRecord, cleanupRecord,
  runMemoryTool, searchRecords, sessionStart, sessionStartContext,
  coreHistoryAllowed, isDestroyedText, decideProposal, proposeIdentity,
  setIdentityField, banCallName, addNote, unresolvedOp, threadClose, MEMORY_TOOLS,
} from '../src/memoryCore.mjs'
import { dreamMaterialPool } from '../src/nightDream.mjs'
import { buildCapabilities } from '../src/capabilities.mjs'
import { createToolRegistry } from '../src/server/agent/ToolRegistry.mjs'
import { AgentRunner } from '../src/server/agent/AgentRunner.mjs'
import { AgentEventBus } from '../src/server/agent/AgentEventBus.mjs'
import { initAgentRuns, createAgentRun } from '../src/server/agent/AgentRunStore.mjs'
import { initToolLogs } from '../src/toolLog.mjs'
import { initToolPolicies } from '../src/server/agent/ToolPolicy.mjs'
import { ensureMcpSchema } from '../src/server/mcpStore.mjs'

const appSrc = readFileSync(new URL('../src/App.tsx', import.meta.url), 'utf8')

test('P1-8 append 服务端自动挂原话锚点，search 能翻，取不到如实', () => {
  const r = runMemoryTool(blankMemoryState(), 'memory_append',
    { text: '他喜欢在江边散步看晚霞' },
    { by: 'assistant-a', anchor: { conversationId: 'conv-1', messageId: 'msg-9' } })
  assert.equal(r.result.saved, true)
  assert.deepEqual(
    { c: r.result.anchor.conversationId, m: r.result.anchor.messageId },
    { c: 'conv-1', m: 'msg-9' })
  const hits = searchRecords(r.state, { query: '江边散步' })
  assert.equal(hits[0].anchor.conversationId, 'conv-1')
  assert.equal(hits[0].anchor.messageId, 'msg-9')
  // 模型自传 anchor 不认；无执行上下文锚点时如实 null+说明
  const r2 = runMemoryTool(blankMemoryState(), 'memory_append',
    { text: '他养了一只橘猫叫年糕', anchor: { conversationId: 'fake', messageId: 'fake' } }, { by: 'a' })
  assert.equal(r2.result.anchor, null)
  assert.match(r2.result.anchorNote, /没有锚点/)
  // 去重命中回填锚点；supersede 锚本轮原话
  const dup = runMemoryTool(r2.state, 'memory_append',
    { text: '他养了一只橘猫叫年糕' }, { by: 'a', anchor: { conversationId: 'c2', messageId: 'm2' } })
  assert.equal(dup.result.deduped, true)
  assert.equal(dup.result.anchor.messageId, 'm2')
  const sup = runMemoryTool(dup.state, 'memory_supersede',
    { id: dup.result.id, text: '他养了一只橘猫叫年糕，现在住阳台' },
    { by: 'a', anchor: { conversationId: 'c3', messageId: 'm3' } })
  assert.equal(sup.result.anchor.messageId, 'm3')
  // App 私聊/群聊执行上下文都传锚点
  assert.match(appSrc, /anchor:anchorMessageId\?\{conversationId:sendConversationId,messageId:anchorMessageId\}:null/)
  assert.match(appSrc, /anchor:\{conversationId:binding\.conversationId,messageId:currentUser\?\.id\|\|binding\.messageId\}/)
})

test('P1-9 销毁抑制改写版原文：历史上下文与夜梦素材都过滤', () => {
  let s = appendRecord(blankMemoryState(), { text: '他小时候在老家院子里埋过一盒玻璃弹珠' }).state
  const id = s.records[0].id
  s = cleanupRecord(s, id, { destroy: true }).state
  // 改写版共享 ≥8 字片段
  const rewritten = { id: 'x1', role: 'user', content: '说起来，他小时候在老家院子里埋过一盒玻璃弹珠，后来找不到了' }
  assert.equal(coreHistoryAllowed(s, rewritten), false)
  assert.equal(isDestroyedText(s, rewritten.content), true)
  assert.equal(coreHistoryAllowed(s, { id: 'x2', role: 'user', content: '今天天气不错去江边走走' }), true)
  // 夜梦素材池：对话改写版 + 记忆副本都不进
  const now = Date.now()
  const pool = dreamMaterialPool(
    [{ id: 'c1', messages: [
      { id: 'm1', role: 'user', content: rewritten.content, at: new Date(now - 3600000).toISOString() },
      { id: 'm2', role: 'user', content: '今天去江边散步，风很舒服', at: new Date(now - 3600000).toISOString() },
    ] }],
    [{ id: 'mem-copy', text: '他小时候在老家院子里埋过一盒玻璃弹珠', state: 'current', level: 'L1', createdAtMs: now - 86400000 }],
    now, { memoryState: s })
  assert.deepEqual(pool.map(r => r.id), ['m2'])
  // App 夜梦传 memoryState
  assert.match(appSrc, /runNightDream\(\{person:target,conversations:conversations\(\),memories,memoryState:dreamCore/)
})

test('P1-10 助手提议称呼端到端：提议不改卡，用户确认才改，禁用/重复拦', () => {
  let card = setIdentityField(blankIdentityCard(), 'callName', '先生').card
  card = banCallName(card, '先生').card
  const r = runMemoryTool(blankMemoryState(), 'memory_append',
    { text: '聊到称呼，他说可以想想', proposeCallName: '阿惟' },
    { by: 'assistant-a', identityCard: card, anchor: { conversationId: 'c', messageId: 'm' } })
  assert.equal(r.result.proposalSaved, true)
  assert.equal(r.identityCard.fields.callName, '') // 确认前不改
  assert.equal(r.identityCard.proposals.filter(p => p.status === 'pending').length, 1)
  const decided = decideProposal(r.identityCard, r.result.proposal.id, true)
  assert.equal(decided.card.fields.callName, '阿惟')
  // thread_close 入口同样可提议；禁用称呼提议被拒；重复提议去重
  const r2 = runMemoryTool(blankMemoryState(), 'memory_thread_close',
    { text: '聊到这里', proposeCallName: '先生' }, { by: 'a', identityCard: decided.card })
  assert.equal(r2.result.proposalSaved, false)
  assert.equal(r2.result.proposalRejected, 'banned')
  const p1 = proposeIdentity(decided.card, 'callName', '小惟', { by: 'a' })
  const p2 = proposeIdentity(p1.card, 'callName', '小惟', { by: 'a' })
  assert.equal(p2.deduped, true)
  assert.equal(p2.card.proposals.filter(p => p.status === 'pending').length, 1)
  // 无身份卡上下文如实报未保存；capabilities 宣称对齐；App 落卡
  const r3 = runMemoryTool(blankMemoryState(), 'memory_append',
    { text: 'x', proposeCallName: '阿惟' }, { by: 'a' })
  assert.equal(r3.result.proposalSaved, false)
  const mem = buildCapabilities({ toolNames: MEMORY_TOOLS.map(t => t.name) })
    .categories.find(c => c.id === 'memory')
  assert.match(mem.what, /proposeCallName/)
  assert.match(mem.what, /确认才改/)
  assert.equal((appSrc.match(/if\(coreRun\.identityCard\)saveIdentityCard\(coreRun\.identityCard\)/g) || []).length, 2)
})

test('P1-11 L3 回合挂记忆工具且 allowL3 可达，非 L3 不召回 L3', () => {
  let s = appendRecord(blankMemoryState(), { text: '私密的约定是周五晚上一起看星星', level: 'L3' }).state
  const l3 = runMemoryTool(s, 'memory_search', { query: '周五晚上看星星' }, { by: 'a', allowL3: true })
  assert.equal(l3.result.length, 1)
  const normal = runMemoryTool(s, 'memory_search', { query: '周五晚上看星星' }, { by: 'a', allowL3: false })
  assert.equal(normal.result.length, 0)
  // L3 回合可写 L3 并锚定
  const w = runMemoryTool(s, 'memory_append', { text: '私密新约定是周六去山里', level: 'L3' },
    { by: 'a', allowL3: true, anchor: { conversationId: 'c', messageId: 'm' } })
  assert.equal(w.result.saved, true)
  assert.equal(w.state.records.at(-1).level, 'L3')
  // App：privateTurn 单独挂 MEMORY_TOOLS，adaptive 不摘
  assert.match(appSrc, /privateTurn && options\.agent\?\.allowTools !== false && memoryAllowed\)\s*\n\s*openAITools\.push\(\.\.\.MEMORY_TOOLS/)
  assert.match(appSrc, /toolMountMode==='adaptive'&&!options\.onAnswer&&!privateTurn/)
})

test('P1-12 allow_memory_search 关：工具+浮现+session 不进，身份卡保留', () => {
  assert.match(appSrc, /const memoryAllowed=options\.agent\?\.allowMemorySearch!==false/)
  assert.match(appSrc, /if\(!memoryAllowed\)return\[\];const r=options\.agent\?\.trial\?\{surfaced:\[\]\}:surfaceRecords/)
  assert.match(appSrc, /memoryAllowed\?sessionStartContext\(coreState/)
  assert.match(appSrc, /memoryAllowed\?MEMORY_TOOLS\.map/)
  assert.match(appSrc, /if\(!memoryAllowed\)throw Error\('本轮 allow_memory_search 已关/)
  // 身份卡注入不受开关影响
  assert.match(appSrc, /identityContext\(correction\.card\)/)
})

test('P1-13 session 日常 lean 封顶+余量明示，新窗全量，群聊不双份', () => {
  let s = blankMemoryState()
  for (let i = 0; i < 8; i++) s = addNote(s, { text: '便条' + i }).state
  for (let i = 0; i < 12; i++) s = unresolvedOp(s, { action: 'add', text: '悬着的事' + i }).state
  for (let i = 0; i < 8; i++) s = appendRecord(s, { text: '最近记下的事' + i + '号' }).state
  s = threadClose(s, { text: '上次聊到' + '很长'.repeat(300) }).state
  const lean = sessionStart(s, { lean: true })
  assert.equal(lean.notes.length, 3)
  assert.equal(lean.unresolved.length, 5)
  assert.equal(lean.recent.length, 2)
  const leanCtx = sessionStartContext(s, { lean: true })
  assert.match(leanCtx, /另有 5 条未回便条/)
  assert.match(leanCtx, /另有 7 条未解决/)
  assert.ok(leanCtx.length < 1200)
  const full = sessionStart(s, {})
  assert.equal(full.notes.length, 8)
  assert.equal(full.unresolved.length, 12)
  assert.equal(full.recent.length, 5)
  // 空/零形态不崩
  assert.equal(sessionStartContext(blankMemoryState(), { lean: true }), '')
  assert.equal(sessionStart(blankMemoryState(), { limit: 0 }).recent.length, 0)
  // App：私聊首轮全量、日常 lean；群聊只有发言者简报
  assert.match(appSrc, /lean:!!options\.agent\|\|history\.some\(m=>m\.role==='user'\)/)
  assert.match(appSrc, /if\(m\.id===target\)\{const brief=sessionStartContext\(circleCores\.get\(m\.id\),\{allowL3:false,lean:true\}\)/)
})

function makeDb() {
  const db = new DatabaseSync(':memory:')
  db.exec(`CREATE TABLE app_state (id INTEGER PRIMARY KEY CHECK (id=1), payload TEXT NOT NULL, updated_at TEXT NOT NULL);
    CREATE TABLE mcp_connections (id TEXT PRIMARY KEY, person TEXT NOT NULL, name TEXT NOT NULL, url TEXT NOT NULL,
      transport TEXT NOT NULL, enabled INTEGER NOT NULL DEFAULT 1, token_enc TEXT NOT NULL, updated_at TEXT NOT NULL);`)
  ensureMcpSchema(db); initAgentRuns(db); initToolLogs(db); initToolPolicies(db)
  return db
}

test('P1-14 server agent 记忆表面与本地同口径：search 形状/身份卡/session/纠正', async () => {
  const db = makeDb()
  let core = appendRecord(blankMemoryState(),
    { text: '他喜欢在江边散步看晚霞', anchor: { conversationId: 'c1', messageId: 'm1' } }).state
  core = appendRecord(core, { text: '私密约定周五看星星', level: 'L3' }).state
  core = unresolvedOp(core, { action: 'add', text: '悬着的 server 事' }).state
  let card = setIdentityField(blankIdentityCard(), 'callName', '阿惟').card
  db.prepare('INSERT INTO app_state (id,payload,updated_at) VALUES (1,?,?)')
    .run(JSON.stringify({ memoryCore: { 'assistant-a': core }, identityCard: card }), new Date().toISOString())
  const reg = await createToolRegistry({ db, person: 'assistant-a', mcpList: () => [], mcpCall: () => {} })
  const hit = await reg.invoke('memory_search', { query: '江边散步' })
  assert.ok(Array.isArray(hit.data))
  assert.equal(hit.data[0].anchor.messageId, 'm1')
  const l3 = await reg.invoke('memory_search', { query: '周五看星星' })
  assert.equal(l3.data.length, 0) // server 无私密回合，L3 不召回
  // AgentRunner system prompt 带身份卡+session，纠正句落卡
  const requests = []
  const realFetch = globalThis.fetch
  globalThis.fetch = async (_url, init) => {
    requests.push(JSON.parse(init.body))
    return new Response(JSON.stringify({ choices: [{ message: { content: '好' } }], usage: {} }),
      { status: 200, headers: { 'content-type': 'application/json' } })
  }
  try {
    const runner = new AgentRunner({
      db, bus: new AgentEventBus(),
      providerFor: () => ({ endpoint: 'http://x/v1', apiKey: 'k', model: 'm' }),
      displayNameFor: () => '助手A', mcpList: () => [], mcpCall: () => {},
    })
    const run = createAgentRun(db, { assistantId: 'assistant-a', source: 'manual', prompt: '以后叫我小惟吧' })
    await runner.start(run).promise
  } finally { globalThis.fetch = realFetch }
  const system = requests[0].messages[0].content
  assert.match(system, /身份卡/)
  assert.match(system, /悬着的 server 事/)
  assert.match(system, /纠正回执/)
  const saved = JSON.parse(db.prepare('SELECT payload FROM app_state WHERE id=1').get().payload)
  assert.equal(saved.identityCard.fields.callName, '小惟')
})
