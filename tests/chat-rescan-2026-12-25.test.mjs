// 聊天块独立复扫回归：搜历史最近截断/多词分字段、糖罐归属、
// 分支用量不虚增、stage2 多群聊键恢复/群损坏隔离/销毁覆盖、
// 按助手备份带自己糖罐、群聊工具总开关、死历史工具清理。
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import 'fake-indexeddb/auto'
import { searchChatHistory } from '../src/chatSearch.mjs'
import { saveUserFavorite, readUserFavorites, saveSugarCard, runSugarJarTool } from '../src/sugarJar.mjs'
import { collapseMessageVersions } from '../src/messageVersions.mjs'
import { ledgerEntriesFromConversations } from '../src/tokenLedger.mjs'
import {
  __resetLargeChatForTests, applyLargeChatRestore, currentGroupChat,
  currentLargeChats, saveLargeChats, warmupLargeChats, purgeChatPreviousGenerations,
  largeChatGroupWarmupError,
} from '../src/largeChatStore.mjs'
import { scopeAssistantBackup, mergeAssistantChatRestore } from '../src/backupAssistant.mjs'
import { loadCircleQueue, circleQueueKey } from '../src/circleQueue.mjs'
import { readChatStream } from '../src/chatStream.mjs'

const A = 'assistant-yanweixi', B = 'assistant-yanshuo'
const mem = (entries = new Map()) => ({
  get length() { return entries.size },
  key: i => [...entries.keys()][i] ?? null,
  getItem: k => entries.get(k) ?? null,
  removeItem: k => entries.delete(k),
  setItem: (k, v) => entries.set(k, String(v)),
  entries,
})
async function rawSlot(mode, slot, row) {
  const db = await new Promise((resolve, reject) => {
    const req = indexedDB.open('qijian-local-chats', 1)
    req.onupgradeneeded = () => req.result.createObjectStore('snapshots')
    req.onerror = () => reject(req.error)
    req.onsuccess = () => resolve(req.result)
  })
  return new Promise((resolve, reject) => {
    const tx = db.transaction('snapshots', mode === 'get' ? 'readonly' : 'readwrite')
    const table = tx.objectStore('snapshots')
    const req = mode === 'get' ? table.get(slot) : mode === 'delete' ? table.delete(slot) : table.put(row, slot)
    tx.oncomplete = () => { db.close(); resolve(req.result) }
    tx.onabort = () => reject(tx.error)
  })
}
async function resetStore() {
  __resetLargeChatForTests()
  for (const slot of ['current', 'previous', 'group.current', 'group.previous'])
    await rawSlot('delete', slot)
  globalThis.localStorage = mem()
  return globalThis.localStorage
}

test('搜历史截断留最近条，多词可分落在正文/引用/标题', () => {
  const messages = Array.from({ length: 150 }, (_, i) => ({
    id: 'm' + i, role: 'user', content: '关键词 第' + i + '条',
    at: new Date(2026, 0, 1, 0, i).toISOString(),
  }))
  const r = searchChatHistory({
    conversationsByAssistant: { [A]: [{ id: 'c1', title: 't', messages }] },
    assistants: [{ id: A, name: '晏未晞' }], query: '关键词',
  })
  assert.equal(r.total, 150)
  assert.equal(r.hits.length, 100)
  assert.equal(r.hits[0].messageId, 'm149')
  assert.ok(r.hits.some(h => h.messageId === 'm50'))
  assert.ok(!r.hits.some(h => h.messageId === 'm49'))

  const split = searchChatHistory({
    conversationsByAssistant: { [A]: [{ id: 'c1', messages: [
      { id: 'm1', role: 'user', content: '苹果', quote: { text: '香蕉' }, at: '2026-01-01' }] }] },
    groupMessages: [{ id: 'g1', authorId: null, text: '苹果', quote: { text: '香蕉' }, at: '2026-01-01' }],
    groupConversationId: 'circle:x',
    favorites: [{ id: 'f1', kind: 'text', source: '苹果', title: '香蕉', savedAt: 1 }],
    query: '苹果 香蕉',
  })
  assert.equal(split.total, 3)
})

test('糖罐归属闸与跨会话去重：助手工具读不到顾惟收藏', () => {
  const storage = mem()
  const a = saveUserFavorite(storage, { kind: 'text', source: '同一句', anchor: { conversationId: 'c1', messageId: 'm1', assistantId: A } })
  const b = saveUserFavorite(storage, { kind: 'text', source: '同一句', anchor: { conversationId: 'c2', messageId: 'm1', assistantId: B } })
  assert.notEqual(a.id, b.id)
  assert.equal(readUserFavorites(storage).length, 2)
  assert.throws(() => runSugarJarTool(storage, '__user__', { operation: 'list' }), /不在自己的糖罐/)
  assert.throws(() => saveSugarCard(storage, A, { kind: 'text', source: '串罐', ownerKind: 'user' }), /归属/)
  assert.throws(() => saveSugarCard(storage, '__user__', { kind: 'code', source: '串罐' }), /归属/)
})

test('覆盖：编辑继承存量用量不虚增，存量分支迁移取当前版', () => {
  const edited = { id: 'm1', role: 'assistant', content: '编辑后', toolRunId: 'run-old',
    usage: { model: 'x', promptTokens: 100, completionTokens: 50 } }
  const entries = ledgerEntriesFromConversations(A, [{ id: 'c1', messages: [edited] }])
  assert.equal(entries.length, 1)
  // 存量带 versions 的消息账本仍逐版认（迁移前不丢已花用量）。
  const stock = { ...edited, content: '重生', toolRunId: 'run-new',
    usage: { model: 'x', promptTokens: 120, completionTokens: 60 }, versionIndex: 1,
    versions: [
      { content: '旧', toolRunId: 'run-old', usage: { model: 'x', promptTokens: 100, completionTokens: 50 } },
      { content: '重生', toolRunId: 'run-new', usage: { model: 'x', promptTokens: 120, completionTokens: 60 } },
    ] }
  assert.equal(ledgerEntriesFromConversations(A, [{ id: 'c1', messages: [stock] }]).length, 2)
  const collapsed = collapseMessageVersions(stock)
  assert.equal(collapsed.content, '重生')
  assert.equal(collapsed.toolRunId, 'run-new')
  assert.equal(collapsed.versions, undefined)
  // 坏 versions 形状不丢顶层正文。
  assert.equal(collapseMessageVersions({ id: 'm2', content: 'x', versions: [{ content: 'a' }, null] }).content, 'x')
})

test('stage2：旧备份多份群聊键合并恢复不丢第二份', async () => {
  const storage = await resetStore()
  const k1 = JSON.stringify([A, B].sort()), k2 = JSON.stringify([A, 'assistant-new'].sort())
  await applyLargeChatRestore(storage, {
    ['ai-home.companionCircle.chat.v1.' + k1]: JSON.stringify([
      { id: 'g1', at: '2026-12-25T00:00:00Z', authorId: null, text: '第一组群' }]),
    ['ai-home.companionCircle.chat.v1.' + k2]: JSON.stringify([
      { id: 'g2', at: '2026-12-25T00:01:00Z', authorId: null, text: '第二组群' }]),
    ['ai-home.companionCircle.reply.v1.' + k2]: JSON.stringify({ mode: 'mention' }),
  }, true, true)
  assert.deepEqual(currentGroupChat().messages.map(m => m.text), ['第一组群', '第二组群'])
  assert.equal(currentGroupChat().replyPrefs.mode, 'mention')
  assert.ok(currentGroupChat().memberIds.includes('assistant-new'))
})

test('stage2：群聊记录坏形状隔离群聊，私聊照常装载且错误可见', async () => {
  await resetStore()
  await saveLargeChats({ [A]: [{ id: 'c1', messages: [{ id: 'm1', role: 'user', content: '私聊' }] }] }, { [A]: 'c1' })
  await rawSlot('put', 'group.current', { id: 'circle:x', generation: 5, messages: [{ id: 'g1' }] })
  __resetLargeChatForTests()
  await warmupLargeChats()
  assert.equal(currentLargeChats().conversations[A][0].messages[0].content, '私聊')
  assert.ok(largeChatGroupWarmupError())
  // 销毁覆盖在群损坏时明示失败，不静默报清理成功。
  await assert.rejects(purgeChatPreviousGenerations(), /群聊库/)
})

test('stage2：未预热销毁也覆盖上一代', async () => {
  await resetStore()
  await saveLargeChats({ [A]: [{ id: 'c1', messages: [{ id: 'm1', role: 'user', content: '已销毁内容' }] }] }, { [A]: 'c1' })
  await saveLargeChats({ [A]: [{ id: 'c1', messages: [{ id: 'm2', role: 'user', content: '保留内容' }] }] }, { [A]: 'c1' })
  __resetLargeChatForTests()
  await purgeChatPreviousGenerations()
  for (const slot of ['current', 'previous'])
    assert.ok(!JSON.stringify(await rawSlot('get', slot)).includes('已销毁内容'))
})

test('按助手聊天备份带自己糖罐、不带顾惟收藏，恢复归属校验', () => {
  const payload = {
    app: 'qijian', kind: 'chat', version: 1, exportedAt: '2026-12-25T00:00:00Z',
    data: { local: {
      'ai-home.conversations': JSON.stringify({ [A]: [{ id: 'c1', messages: [] }] }),
      'ai-home.messages': '{}',
      'ai-home.activeConversationIds': JSON.stringify({ [A]: 'c1' }),
      ['ai-home.sugarJar.v1.' + A]: JSON.stringify([{ id: 's1', kind: 'code', source: 'x', savedAt: 1 }]),
      'ai-home.sugarJar.v1.__user__': JSON.stringify([{ id: 'f1', kind: 'text', source: '收藏', savedAt: 1 }]),
    }, server: {} },
  }
  const scoped = scopeAssistantBackup(payload, 'chat', A, { exporting: true })
  assert.ok(scoped.data.local['ai-home.sugarJar.v1.' + A])
  assert.ok(!scoped.data.local['ai-home.sugarJar.v1.__user__'])
  const storage = mem(new Map([
    ['ai-home.conversations', JSON.stringify({ [A]: [], [B]: [] })],
    ['ai-home.messages', '{}'],
    ['ai-home.activeConversationIds', '{}'],
  ]))
  globalThis.localStorage = storage
  const merged = mergeAssistantChatRestore(storage, scoped.data.local, A)
  assert.ok(merged['ai-home.sugarJar.v1.' + A])
  assert.throws(() => mergeAssistantChatRestore(storage,
    { ...scoped.data.local, 'ai-home.sugarJar.v1.__user__': '[]' }, A), /糖罐恢复归属/)
})

test('群聊排队损坏保留原文；流式工具 id/name 重发不重复拼', async () => {
  const storage = mem(new Map([[circleQueueKey('g'), '{broken']]))
  assert.deepEqual(loadCircleQueue(storage, 'g'), [])
  assert.equal(storage.getItem(circleQueueKey('g') + '.corrupt-backup'), '{broken')

  const frames = [
    { choices: [{ delta: { tool_calls: [{ index: 0, id: 'call_1', type: 'function', function: { name: 'web_search', arguments: '{"q":' } }] } }] },
    { choices: [{ delta: { tool_calls: [{ index: 0, id: 'call_1', type: 'function', function: { name: 'web_search', arguments: '"x"}' } }] }, finish_reason: 'tool_calls' }] },
  ]
  const body = frames.map(f => 'data: ' + JSON.stringify(f) + '\n').join('') + 'data: [DONE]\n'
  const out = await readChatStream(new Response(body, { headers: { 'content-type': 'text/event-stream' } }))
  assert.equal(out.toolCalls[0].id, 'call_1')
  assert.equal(out.toolCalls[0].function.name, 'web_search')
})

test('群聊工具总开关与死历史工具：源码口径', () => {
  const app = readFileSync(new URL('../src/App.tsx', import.meta.url), 'utf8')
  assert.match(app, /工具总开关关 = 群聊同样一个工具都不挂/)
  assert.match(app, /prefs\.toolsEnabled\?\[\{type:'function',function:\{name:'web_search'/)
  assert.ok(!app.includes("['search_history','read_context','search_by_time'].includes(name)"))
  assert.ok(!app.includes('const historyTools'))
  const circle = readFileSync(new URL('../src/CompanionCircle.tsx', import.meta.url), 'utf8')
  assert.match(circle, /source:'group'/)
  assert.match(circle, /groupPersistRef/)
})
