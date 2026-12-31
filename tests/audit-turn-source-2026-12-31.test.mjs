// 审计高风险1：连续发送原话来源断开。统一真实队列气泡 id：
// 预召回/聊天检索排除当前整批，记忆锚点引用真实证据，
// 梦境/鱼塘/重生不用合成消息 id；重生整批附件进本轮。
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { pickTurnAnchorId, resolveRegenerateContext } from '../src/messageOps.mjs'
import { blankMemoryState, runMemoryTool } from '../src/memoryCore.mjs'
import { makePending, pendingBubbleId } from '../src/pendingSend.mjs'

test('探针：批次 memory_append 锚到真实队列气泡，不再 anchor=null', () => {
  const batch = [
    makePending('先说一句日常', [], { assistantId: 'a1', conversationId: 'c1', id: 'p1' }),
    makePending('探针数字 735196420 记一下', [], { assistantId: 'a1', conversationId: 'c1', id: 'p2' }),
  ]
  const rows = batch.map(item => ({ id: pendingBubbleId(item), text: item.text }))
  const anchorId = pickTurnAnchorId(rows, '探针数字 735196420')
  assert.equal(anchorId, 'pending-user-p2', '记忆引用哪条原话就锚哪条真实气泡')
  const run = runMemoryTool(blankMemoryState(), 'memory_append',
    { text: '探针数字 735196420' },
    { by: 'a1', allowL3: false, anchor: { conversationId: 'c1', messageId: anchorId } })
  assert.equal(run.result.saved, true)
  assert.equal(run.result.anchor.conversationId, 'c1')
  assert.equal(run.result.anchor.messageId, 'pending-user-p2')
})

test('锚点挑选：认不出具体条目锚整批末条定位本轮，无真实气泡如实空', () => {
  const rows = [{ id: 'b1', text: '第一条' }, { id: 'b2', text: '第二条' }]
  assert.equal(pickTurnAnchorId(rows, '完全改写的摘要'), 'b2')
  assert.equal(pickTurnAnchorId([{ id: 'only', text: 'x' }], 'y'), 'only')
  assert.equal(pickTurnAnchorId([], 'y'), '')
  assert.equal(pickTurnAnchorId([{ text: '没 id' }], 'y'), '')
})

test('重生定位整批：连续用户气泡全进 batchMessages，历史截到批前', () => {
  const list = [
    { role: 'user', id: 'u0', content: '上一轮' },
    { role: 'assistant', id: 'a0', content: '上一轮回复' },
    { role: 'user', id: 'u1', content: '连发一', attachments: [{ name: 'a.m4a', type: 'audio/mp4' }] },
    { role: 'user', id: 'u2', content: '连发二', attachments: [{ name: 'f.txt', type: 'text/plain', textContent: '文件正文' }] },
    { role: 'user', id: 'u3', content: '连发三' },
    { role: 'assistant', id: 'a1', content: '整批回复' },
  ]
  const ctx = resolveRegenerateContext(list, 'a1')
  assert.equal(ctx.batchStartIndex, 2)
  assert.deepEqual(ctx.batchMessages.map(m => m.id), ['u1', 'u2', 'u3'])
  assert.equal(ctx.userMessage.id, 'u3')
  // 单条回合批次就是它自己
  const single = resolveRegenerateContext(list.slice(0, 2), 'a0')
  assert.deepEqual(single.batchMessages.map(m => m.id), ['u0'])
  assert.equal(single.batchStartIndex, 0)
})

test('App 接线：整批排除预召回/检索，锚点/鱼塘/梦境认真实 id，自主不预查向量', () => {
  const app = readFileSync('src/App.tsx', 'utf8')
  // 本轮真实 id 集合来自队列气泡/原气泡，不另造
  assert.match(app, /const batchBubbleIds=options\.pendingBatch\?\.length/)
  assert.match(app, /id:currentUserIds\.at\(-1\) \|\| crypto\.randomUUID\(\)/)
  // 预召回排除整批
  assert.match(app, /for\(const id of currentUserIds\)visibleIds\.add\(id\)/)
  // 跨窗与 memory_search 排除整批
  assert.match(app, /excludeIds:new Set<string>\(\[\.\.\.excludedUnsettled,\.\.\.currentUserIds/)
  assert.match(app, /excludeIds:new Set<string>\(\[\.\.\.unsettledHistoryIds\(\),\.\.\.currentUserIds,/)
  // 群聊检索排除整批、锚点认真实行
  assert.match(app, /excludeIds:new Set\(\[\.\.\.unsettledHistoryIds\(\),\.\.\.batchIdSet,binding\.messageId\]/)
  assert.match(app, /pickTurnAnchorId\(batchRows\.map/)
  // 记忆锚点走真实行挑选，不再 insertUser=false 就空锚
  assert.match(app, /const anchorMessageId=pickTurnAnchorId\(currentUserRows/)
  // 鱼塘逐真实气泡、梦境首条排除整批
  assert.match(app, /for\(const row of fishRows\)/)
  assert.match(app, /!currentUserIdSet\.has\(m\.id\|\|''\)/)
  // 自主回合向量预查询移入消费条件（预检只在非自主跑）
  assert.match(app, /if \(!options\.agent && text\.length >= 2 && !privateTurn/)
  // 重生整批附件与真实来源
  assert.match(app, /const batchMessages=ctx\.batchMessages as ChatMessage\[\]/)
  assert.match(app, /historyEndIndex: ctx\.batchStartIndex/)
  assert.match(app, /currentUserMessageIds: batchMessages\.map/)
  assert.match(app, /attachmentSources,/)
})
