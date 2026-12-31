// 聊天块第三批模拟：阶段2聊天库合并 + 分支版本。
// 大库、旧备份恢复、坏形状、锚点回跳（糖果/相册/鱼塘共用
// conversationId+messageId）、追问 seen、用量对账、分支切换。
import test from 'node:test'
import assert from 'node:assert/strict'
import 'fake-indexeddb/auto'
import {
  CHAT_ACTIVE, CHAT_CONVERSATIONS, CHAT_MESSAGES, CHAT_STORE_MARKER,
  __resetLargeChatForTests, applyLargeChatRestore, cleanupResidualChatCopies,
  currentGroupChat, currentLargeChats, isGroupConversationId,
  purgeChatPreviousGenerations, saveGroupChat, saveLargeChats, warmupLargeChats,
} from '../src/largeChatStore.mjs'
import { appendCircleRow, circleConversationId, readCircleConversation, readCircleRows } from '../src/circleHistory.mjs'
import {
  commitMessageVersion, ensureMessageVersions, messageVersionCount,
  messageVersionIndex, switchMessageVersion, withNewMessageVersion,
} from '../src/messageVersions.mjs'
import { buildBackupPayload } from '../src/backupService.mjs'
import { backupBeforeCloudApply, RECOVERY_BACKUP_KEY } from '../src/cloudRecovery.mjs'
import { createChatDraftStore } from '../src/chatDrafts.mjs'
import { foldTokenLedgerStockAsync, tokenLedgerRows } from '../src/tokenLedger.mjs'
import { assetIdsOfMessages, collectReferencedAssetIds } from '../src/attachmentRefs.mjs'
import { idbGet, idbSet } from '../src/idbStateStore.mjs'

const A = 'assistant-yanweixi', B = 'assistant-yanshuo'
const members = [{ id: A, name: '晏未晞' }, { id: B, name: '言朔' }]
const conv = (id, messages) => ({ id, title: id, messages, updatedAt: '2026-12-25T00:00:00Z' })
const msg = (id, role, content, extra = {}) => ({ id, role, content, at: '2026-12-25T00:00:00Z', ...extra })

function memoryStorage(entries = new Map()) {
  return {
    get length() { return entries.size },
    key: i => [...entries.keys()][i] ?? null,
    getItem: key => entries.get(key) ?? null,
    removeItem: key => entries.delete(key),
    setItem: (key, value) => entries.set(key, String(value)),
    entries,
  }
}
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
async function resetStore(entries = new Map()) {
  __resetLargeChatForTests()
  for (const slot of ['current', 'previous', 'group.current', 'group.previous'])
    await rawSlot('delete', slot)
  globalThis.localStorage = memoryStorage(entries)
  return globalThis.localStorage
}

test('专库双代：新代坏形状回退上一代，坏形状保存拒绝不固化', async () => {
  const storage = await resetStore()
  await saveLargeChats({ [A]: [conv('c1', [msg('m1', 'user', '第一代')])] }, { [A]: 'c1' })
  await saveLargeChats({ [A]: [conv('c1', [msg('m1', 'user', '第一代'), msg('m2', 'assistant', '第二代')])] }, { [A]: 'c1' })
  assert.equal(currentLargeChats().generation, 2)
  // 坏形状保存被拒，当前代不动。
  await assert.rejects(saveLargeChats({ [A]: '坏形状' }, { [A]: 'c1' }), /格式无效/)
  await assert.rejects(saveLargeChats({ [A]: [{ messages: [] }] }, {}), /格式无效/)
  assert.equal(currentLargeChats().conversations[A][0].messages.length, 2)
  // 把最新代槽写坏（模拟半写/损坏），重启回退上一完整代不当空。
  const slots = await Promise.all(['current', 'previous'].map(async slot => [slot, await rawSlot('get', slot)]))
  const newest = slots.sort((a, b) => b[1].generation - a[1].generation)[0][0]
  await rawSlot('put', newest, { version: 2, generation: 99, conversations: { [A]: '坏' }, activeConversationIds: {} })
  __resetLargeChatForTests()
  await warmupLargeChats()
  assert.equal(currentLargeChats().conversations[A][0].messages.length, 1)
  assert.equal(currentLargeChats().conversations[A][0].messages[0].content, '第一代')
  assert.equal(storage.getItem(CHAT_STORE_MARKER), 'indexed')
})

test('legacy 镜像+快照聊天字段+messages 镜像：首次保存迁移进专库并清旧副本', async () => {
  const legacy = { [A]: [conv('c1', [msg('m1', 'user', '旧镜像')])] }
  const storage = await resetStore(new Map([
    [CHAT_CONVERSATIONS, JSON.stringify(legacy)],
    [CHAT_MESSAGES, JSON.stringify({ [A]: legacy[A][0].messages })],
    [CHAT_ACTIVE, JSON.stringify({ [A]: 'c1' })],
    ['ai-home.local.state', JSON.stringify({ themePrefs: { theme: 'paper' }, conversations: legacy, messages: {}, activeConversationIds: { [A]: 'c1' } })],
    [RECOVERY_BACKUP_KEY, JSON.stringify({ conversations: legacy })],
  ]))
  await idbSet('state.legacyBackup', { raw: '{}', at: 'x' })
  await saveLargeChats(legacy, { [A]: 'c1' })
  assert.equal(storage.getItem(CHAT_CONVERSATIONS), null)
  assert.equal(storage.getItem(CHAT_MESSAGES), null)
  assert.deepEqual(JSON.parse(storage.getItem('ai-home.local.state')), { themePrefs: { theme: 'paper' } })
  // 新源稳定后残余整份副本清掉。
  await cleanupResidualChatCopies(storage)
  assert.equal(storage.getItem(RECOVERY_BACKUP_KEY), null)
  assert.equal(await idbGet('state.legacyBackup'), undefined)
  // 专库稳定时云覆盖前不再写 recoveryBackup，并清存量。
  storage.setItem(RECOVERY_BACKUP_KEY, '{}')
  assert.equal(backupBeforeCloudApply(storage, legacy, {}, { [A]: [] }, { storeStable: true }), false)
  assert.equal(storage.getItem(RECOVERY_BACKUP_KEY), null)
})

test('群聊并入专库：id 原样、换成员不孤儿、合成 id 双认、legacy 键清掉', async () => {
  const groupKey = JSON.stringify([A, B].sort())
  const rows = [
    { id: 'g1', at: '2026-12-25T00:00:00Z', authorId: null, authorName: '用户', text: '群里的话' },
    { id: 'g2', at: '2026-12-25T00:01:00Z', authorId: A, authorName: '晏未晞', text: '收到' },
  ]
  const storage = await resetStore(new Map([
    ['ai-home.companionCircle.chat.v1.' + groupKey, JSON.stringify(rows)],
    ['ai-home.companionCircle.reply.v1.' + groupKey, JSON.stringify({ mode: 'turn' })],
  ]))
  // 迁移前兼容读 legacy。
  assert.equal(readCircleRows(members).rows.length, 2)
  await appendCircleRow(members, { id: 'g3', at: '2026-12-25T00:02:00Z', authorId: B, authorName: '言朔', text: '查岗行' })
  assert.equal(currentGroupChat().id, 'circle:' + groupKey)
  assert.equal(currentGroupChat().messages.length, 3)
  assert.equal(storage.getItem('ai-home.companionCircle.chat.v1.' + groupKey), null)
  assert.equal(storage.getItem('ai-home.companionCircle.reply.v1.' + groupKey), null)
  // 换成员：记录 id 不变、历史不孤儿；存量合成锚点双认。
  const changed = [{ id: A, name: '晏未晞' }, { id: 'assistant-new', name: '新人' }]
  assert.equal(circleConversationId(changed), 'circle:' + groupKey)
  assert.equal(readCircleRows(changed).rows.length, 3)
  assert.equal(isGroupConversationId('circle:' + JSON.stringify([A, 'assistant-new'].sort())), true)
  assert.equal(readCircleConversation(changed).id, 'circle:' + groupKey)
  // 群聊双代：再存一版后坏掉新代，回退上一代。
  await saveGroupChat({ ...currentGroupChat(), messages: [...currentGroupChat().messages,
    { id: 'g4', at: '2026-12-25T00:03:00Z', authorId: null, authorName: '用户', text: '新代' }] })
  const slots = await Promise.all(['group.current', 'group.previous'].map(async slot => [slot, await rawSlot('get', slot)]))
  const newest = slots.sort((a, b) => b[1].generation - a[1].generation)[0][0]
  await rawSlot('put', newest, { id: 'x', generation: 99, messages: '坏' })
  __resetLargeChatForTests()
  await warmupLargeChats()
  assert.equal(currentGroupChat().messages.length, 3)
})

test('旧备份恢复+导出同构往返：私聊/群聊/分支版本不丢', async () => {
  const storage = await resetStore()
  const groupKey = JSON.stringify([A, B].sort())
  const branched = withNewMessageVersion(
    msg('m2', 'assistant', '旧版回复', { usage: { ledgerId: 'u1', model: 'x', promptTokens: 10, completionTokens: 5 } }),
    { content: '新版回复', usage: { ledgerId: 'u2', model: 'x', promptTokens: 12, completionTokens: 6 } })
  const values = {
    [CHAT_CONVERSATIONS]: JSON.stringify({ [A]: [conv('c1', [msg('m1', 'user', '问'), branched])] }),
    [CHAT_MESSAGES]: '{}',
    [CHAT_ACTIVE]: JSON.stringify({ [A]: 'c1' }),
    ['ai-home.companionCircle.chat.v1.' + groupKey]: JSON.stringify([
      { id: 'g1', at: '2026-12-25T00:00:00Z', authorId: A, authorName: '晏未晞', text: '群备份' }]),
    ['ai-home.companionCircle.reply.v1.' + groupKey]: JSON.stringify({ mode: 'sequence' }),
  }
  const prepared = await applyLargeChatRestore(storage, values, true, true)
  assert.deepEqual(prepared.values, {})
  assert.equal(currentLargeChats().conversations[A][0].messages[1].content, '新版回复')
  assert.equal(messageVersionCount(currentLargeChats().conversations[A][0].messages[1]), 2)
  assert.equal(currentGroupChat().messages[0].text, '群备份')
  assert.equal(currentGroupChat().replyPrefs.mode, 'sequence')
  // 导出投影回同构键，旧版恢复路径可读。
  const backup = await buildBackupPayload('chat', [A, B], {
    localMode: true, collectIndexed: async () => ({}),
    collectMemorySnapshot: async () => ({ memories: [] }),
  })
  assert.equal(JSON.parse(backup.data.local[CHAT_CONVERSATIONS])[A][0].messages[1].versions.length, 2)
  assert.equal(backup.data.local[CHAT_MESSAGES], '{}')
  assert.equal(JSON.parse(backup.data.local['ai-home.companionCircle.chat.v1.' + groupKey])[0].text, '群备份')
  assert.equal(JSON.parse(backup.data.local['ai-home.companionCircle.reply.v1.' + groupKey]).mode, 'sequence')
  // 回滚回恢复前（空私聊+无群聊）。
  await prepared.rollback()
  assert.equal(currentGroupChat(), undefined)
})

test('分支版本：编辑/重生开新版、切换保锚点、上下文只用当前版、旧数据兼容', () => {
  const old = msg('m1', 'assistant', '原回复', { attachments: [{ name: '图', type: 'image/png', size: 1, assetId: 'asset-old' }] })
  assert.equal(messageVersionCount(old), 1)
  // 编辑开新版，旧版保留，附件继承。
  const edited = withNewMessageVersion(old, { content: '编辑后' })
  assert.equal(edited.id, 'm1')
  assert.equal(edited.content, '编辑后')
  assert.equal(messageVersionCount(edited), 2)
  assert.equal(switchMessageVersion(edited, 0).content, '原回复')
  assert.equal(switchMessageVersion(edited, 1).content, '编辑后')
  // 重生：占位收旧版，流式顶层覆盖，成功提交成新版；失败恢复旧版顶层。
  const placeholder = { ...ensureMessageVersions(edited), content: '' }
  const streamed = { ...placeholder, content: '重生回复' }
  const committed = commitMessageVersion(streamed)
  assert.equal(messageVersionCount(committed), 3)
  assert.equal(messageVersionIndex(committed), 2)
  assert.equal(switchMessageVersion(committed, 1).content, '编辑后')
  // 锚点回跳：糖果/相册/鱼塘/引用/收藏共用 conversationId+messageId，
  // 切换版本后仍按 id 找到同一气泡；追问 seen 以 messageId 为键不重追。
  const anchor = { conversationId: 'c1', messageId: 'm1' }
  const seen = { m1: { decisions: 1 } }
  const switched = switchMessageVersion(committed, 0)
  assert.equal([switched].find(m => m.id === anchor.messageId).content, '原回复')
  assert.equal(seen[switched.id].decisions, 1)
  // 上下文只读顶层当前版。
  assert.equal(switched.content, '原回复')
  assert.ok(!JSON.stringify({ role: switched.role, content: switched.content }).includes('重生回复'))
  // 旧版附件仍是活引用，不被释放扫描误删。
  assert.ok(assetIdsOfMessages([committed]).has('asset-old'))
  assert.ok(collectReferencedAssetIds({ conversations: { [A]: [conv('c1', [committed])] } }).has('asset-old'))
})

test('用量对账：分支各版逐版入账、当前版不双计、重扫幂等', async () => {
  const storage = memoryStorage()
  const branched = withNewMessageVersion(
    msg('m1', 'assistant', '旧', { usage: { ledgerId: 'u-old', model: 'x', promptTokens: 100, completionTokens: 50 } }),
    { content: '新', usage: { ledgerId: 'u-new', model: 'x', promptTokens: 120, completionTokens: 60 } })
  const conversations = { [A]: [conv('c1', [branched])] }
  const first = await foldTokenLedgerStockAsync(storage, { conversationsByAssistant: conversations })
  assert.ok(first.added >= 2)
  const total = tokenLedgerRows(first.ledger, A).reduce((sum, row) => sum + row.totalTokens, 0)
  assert.equal(total, 330)
  const second = await foldTokenLedgerStockAsync(storage, { conversationsByAssistant: conversations })
  assert.equal(second.added, 0)
})

test('大库模拟：多会话多消息保存/重读/锚点定位', async () => {
  await resetStore()
  const conversations = {}
  for (const owner of [A, B]) {
    conversations[owner] = Array.from({ length: 40 }, (_, c) => conv('c' + c,
      Array.from({ length: 60 }, (_, m) => msg('m' + c + '-' + m, m % 2 ? 'assistant' : 'user', '内容'.repeat(20) + c + '-' + m))))
  }
  await saveLargeChats(conversations, { [A]: 'c39', [B]: 'c0' })
  __resetLargeChatForTests()
  await warmupLargeChats()
  const found = currentLargeChats().conversations[B][17].messages.find(m => m.id === 'm17-42')
  assert.ok(found.content.endsWith('17-42'))
  assert.equal(currentLargeChats().activeConversationIds[A], 'c39')
})

test('删窗孤儿草稿真删键；销毁覆盖双代旧槽', async () => {
  const storage = memoryStorage()
  const drafts = createChatDraftStore(storage)
  drafts.set('["a","c1"]', '草稿')
  assert.equal(drafts.remove('["a","c1"]'), true)
  assert.deepEqual(JSON.parse(storage.getItem('ai-home.chatDrafts')), {})

  await resetStore()
  await saveLargeChats({ [A]: [conv('c1', [msg('m1', 'user', '已销毁内容')])] }, { [A]: 'c1' })
  await saveLargeChats({ [A]: [conv('c1', [msg('m2', 'user', '保留内容')])] }, { [A]: 'c1' })
  await purgeChatPreviousGenerations()
  // 坏掉当前代后回退到的上一代也已是销毁后内容，旧文不复活。
  const slots = await Promise.all(['current', 'previous'].map(async slot => [slot, await rawSlot('get', slot)]))
  for (const [, row] of slots)
    assert.ok(!JSON.stringify(row).includes('已销毁内容'))
})
