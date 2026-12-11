import test from 'node:test'
import assert from 'node:assert/strict'
import 'fake-indexeddb/auto'
import { stripInlineAttachmentPreviews, saveLargeChats, currentLargeChats, noteActiveConversationIds, readChatStorage, CHAT_STORE_MARKER, CHAT_ACTIVE } from '../src/largeChatStore.mjs'
import { shouldBackupBeforeApply } from '../src/cloudRecovery.mjs'
import { collectLocalMemoryMaterial } from '../src/memoryLocalOrganize.mjs'

test('stripInlineAttachmentPreviews 只剥有 assetId 的 data: 预览', () => {
  const convs = { a: [{ id: 'c1', messages: [
    { id: 'm1', role: 'user', content: '图', attachments: [{ assetId: 'x1', preview: 'data:image/png;base64,AAAA', dataUrl: 'data:image/png;base64,BBBB' }] },
    { id: 'm2', role: 'user', content: '图2', attachments: [{ preview: 'data:image/png;base64,CCCC' }] },
    { id: 'm3', role: 'user', content: '图3', attachments: [{ assetId: 'x3', preview: '/api/attachments/x3' }] },
  ] }] }
  assert.equal(stripInlineAttachmentPreviews(convs), 2)
  const atts = convs.a[0].messages.map(m => m.attachments[0])
  assert.equal(atts[0].preview, undefined)
  assert.equal(atts[0].dataUrl, undefined)
  assert.equal(atts[1].preview, 'data:image/png;base64,CCCC') // 唯一副本不动
  assert.equal(atts[2].preview, '/api/attachments/x3')
})

test('shouldBackupBeforeApply 廉价比较语义不变', () => {
  const local = { a: [{ id: 'c1', messages: [{ id: 'm1', role: 'user', content: '你好', attachments: [{ assetId: 'x1', preview: 'data:xxx' }] }] }] }
  const same = { a: [{ id: 'c1', messages: [{ id: 'm1', role: 'user', content: '你好', attachments: [{ assetId: 'x1' }] }] }] }
  const diff = { a: [{ id: 'c1', messages: [{ id: 'm1', role: 'user', content: '改过', attachments: [{ assetId: 'x1' }] }] }] }
  assert.equal(shouldBackupBeforeApply(local, same), false)
  assert.equal(shouldBackupBeforeApply(local, diff), true)
  assert.equal(shouldBackupBeforeApply(local, { a: [] }), true)
})

test('collectLocalMemoryMaterial 按 since 只收增量', () => {
  const convs = [{ id: 'c1', messages: [
    { id: 'm1', role: 'user', content: '旧', at: '2026-12-01T00:00:00Z' },
    { id: 'm2', role: 'user', content: '新', at: '2026-12-10T00:00:00Z' },
    { id: 'm3', role: 'user', content: '无时间' },
  ] }]
  assert.deepEqual(collectLocalMemoryMaterial(convs, '2026-12-05T00:00:00Z').map(m => m.id), ['m2'])
  assert.equal(collectLocalMemoryMaterial(convs).length, 3)
})

test('saveLargeChats 并发保存合并为最新一份', async () => {
  const entries = new Map()
  globalThis.localStorage = {
    getItem: k => entries.get(k) ?? null,
    setItem: (k, v) => entries.set(k, v),
    removeItem: k => entries.delete(k),
  }
  const mk = n => ({ a: [{ id: 'c' + n, title: 't', messages: [{ id: 'm' + n, role: 'user', content: 'x'.repeat(1000) }] }] })
  const results = await Promise.all([
    saveLargeChats(mk(1), { a: 'c1' }),
    saveLargeChats(mk(2), { a: 'c2' }),
    saveLargeChats(mk(3), { a: 'c3' }),
  ])
  assert.equal(results.length, 3)
  assert.equal(currentLargeChats().conversations.a[0].id, 'c3')
  assert.equal(entries.get(CHAT_STORE_MARKER), 'indexed')
})

test('noteActiveConversationIds 只写小键并同步 cache，不整包落盘', async () => {
  const entries = new Map([[CHAT_STORE_MARKER, 'indexed']])
  globalThis.localStorage = {
    getItem: k => entries.get(k) ?? null,
    setItem: (k, v) => entries.set(k, v),
    removeItem: k => entries.delete(k),
  }
  const convs = { a: [{ id: 'c9', title: 't', messages: [{ id: 'm9', role: 'user', content: 'hi' }] }] }
  await saveLargeChats(convs, { a: 'c9' })
  assert.equal(entries.get(CHAT_ACTIVE), JSON.stringify({ a: 'c9' })) // 真实保存同步小键
  noteActiveConversationIds({ a: 'c-other' })
  assert.equal(entries.get(CHAT_ACTIVE), JSON.stringify({ a: 'c-other' }))
  assert.equal(currentLargeChats().activeConversationIds.a, 'c-other')
  assert.equal(JSON.parse(readChatStorage(CHAT_ACTIVE)).a, 'c-other')
  assert.equal(currentLargeChats().conversations, convs) // 会话对象未被复制/重写
})
