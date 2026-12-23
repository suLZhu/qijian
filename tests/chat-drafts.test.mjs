// 聊天草稿外部 store：打字不进 React 顶层状态，只通知当前 scope 的订阅者；
// 持久化 key 与旧行为一致（ai-home.chatDrafts，每次变更即写，清空保留空串）。
import test from 'node:test'
import assert from 'node:assert/strict'
import { CHAT_DRAFTS_KEY, createChatDraftStore } from '../src/chatDrafts.mjs'

function fakeStorage(initial = {}) {
  const map = new Map(Object.entries(initial))
  return {
    map,
    getItem: key => (map.has(key) ? map.get(key) : null),
    setItem: (key, value) => map.set(key, value),
  }
}

test('草稿按 scope 隔离，写入即持久化到旧 key', () => {
  const storage = fakeStorage()
  const store = createChatDraftStore(storage)
  store.set('["a","c1"]', '给晏未晞的')
  store.set('["b","c2"]', '给言朔的')
  assert.equal(store.get('["a","c1"]'), '给晏未晞的')
  assert.equal(store.get('["b","c2"]'), '给言朔的')
  assert.equal(store.get('["a","other"]'), '')
  assert.deepEqual(JSON.parse(storage.map.get(CHAT_DRAFTS_KEY)), {
    '["a","c1"]': '给晏未晞的',
    '["b","c2"]': '给言朔的',
  })
})

test('启动时恢复已存草稿，损坏数据回退为空', () => {
  // 非字符串条目=整份形状损坏（残留 P2）：不滤掉坏条目继续用，
  // 原文进 corrupt-backup，内存回退为空，首次写入不覆盖掉原文
  const storage = fakeStorage({ [CHAT_DRAFTS_KEY]: JSON.stringify({ k: '旧草稿', bad: 42 }) })
  const store = createChatDraftStore(storage)
  assert.equal(store.get('k'), '')
  store.set('k', '新草稿')
  assert.match(storage.map.get(CHAT_DRAFTS_KEY + '.corrupt-backup') || '', /旧草稿/)
  const broken = fakeStorage({ [CHAT_DRAFTS_KEY]: '{oops' })
  assert.equal(createChatDraftStore(broken).get('k'), '')
})

test('订阅只通知自己 scope，退订后不再通知', () => {
  const store = createChatDraftStore(fakeStorage())
  let a = 0
  let b = 0
  const off = store.subscribe('a', () => { a += 1 })
  store.subscribe('b', () => { b += 1 })
  store.set('a', '一')
  store.set('a', '一二')
  store.set('b', 'x')
  assert.equal(a, 2)
  assert.equal(b, 1)
  off()
  store.set('a', '一二三')
  assert.equal(a, 2)
})

test('同值写入不通知；函数式更新拿到旧值；清空保留空串条目', () => {
  const storage = fakeStorage()
  const store = createChatDraftStore(storage)
  let calls = 0
  store.subscribe('k', () => { calls += 1 })
  store.set('k', 'hi')
  store.set('k', 'hi')
  assert.equal(calls, 1)
  store.set('k', previous => previous + '!')
  assert.equal(store.get('k'), 'hi!')
  store.set('k', '')
  assert.deepEqual(JSON.parse(storage.map.get(CHAT_DRAFTS_KEY)), { k: '' })
})

test('setIf 只在草稿未被改动时清空（重试草稿清理）', () => {
  const store = createChatDraftStore(fakeStorage())
  store.set('k', '原稿')
  assert.equal(store.setIf('k', '别的', ''), false)
  assert.equal(store.get('k'), '原稿')
  assert.equal(store.setIf('k', '原稿', ''), true)
  assert.equal(store.get('k'), '')
})
