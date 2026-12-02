import test from 'node:test'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { initMemoryIndex, rebuildMemoryIndex, searchMemoryIndex } from '../src/memoryIndex.mjs'

test('原文索引覆盖所有会话和长消息，并保持助手隔离', () => {
  const db = new DatabaseSync(':memory:')
  try {
    db.exec('CREATE TABLE app_state (id INTEGER PRIMARY KEY, payload TEXT)')
    initMemoryIndex(db)
    const first = Array.from({length:1201}, (_, i) => ({role:'user',content:i === 1200 ? '旧索引未覆盖的最后消息' : '普通对话'}))
    const conversations = Array.from({length:301}, (_, i) => ({id:'c'+i,messages:i === 0 ? first : [{role:'assistant',content:i === 300 ? '跨过会话上限的暗号' : '普通回复'}]}))
    conversations[1].messages[0].content = '甲'.repeat(5001) + '长消息末尾暗号'
    rebuildMemoryIndex(db, {conversations:{'assistant-first':conversations,'assistant-other':[{id:'private',messages:[{role:'user',content:'另一位助手的暗号'}]}]}})
    for (const query of ['最后消息','会话上限','末尾暗号']) {
      const results = searchMemoryIndex(db,{person:'assistant-first',query})
      assert.equal(results.length, 1)
      assert.match(results[0].content, new RegExp(query))
    }
    assert.equal(searchMemoryIndex(db,{person:'assistant-first',query:'另一位助手的暗号'}).length, 0)
  } finally { db.close() }
})
