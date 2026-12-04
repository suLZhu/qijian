// 分类备份：文件名、分类键过滤、整体备份恢复子类、格式校验。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { initMemoryStore, SQLiteMemoryProvider, importMemoryRecords } from '../src/server/agent/MemoryStore.mjs'
import { decodeVector } from '../src/server/agent/memoryVectors.mjs'
import {
  BACKUP_KINDS, collectBackupLocal, localKeysForRestore, backupFileName, kindFromFileName,
  parseBackup, makeBackupEnvelope, summarizeBackup,
} from '../src/backups.mjs'

function fakeStorage(entries) {
  const map = new Map(Object.entries(entries))
  return {
    get length() { return map.size },
    key(i) { return [...map.keys()][i] ?? null },
    getItem(k) { return map.has(k) ? map.get(k) : null },
    setItem(k, v) { map.set(k, String(v)) },
  }
}

const storage = fakeStorage({
  'ai-home.vendors': '[{"id":"v1"}]',
  'ai-home.modelProfiles': '[]',
  'ai-home.bindings': '{}',
  'ai-home.modelConfig': '{}',
  'ai-home.subscriptions': '[]',
  'ai-home.apiKey': '{"a":"sk"}',
  'ai-home.routeState': '{"agg":[],"routes":{},"current":{}}',
  'ai-home.defaultModel': '"m1"',
  'ai-home.conversations': '{}',
  'ai-home.messages': '{}',
  'ai-home.activeConversationIds': '{}',
  'ai-home.local.memoryRecords': '[]',
  'ai-home.worldEntries': '[]',
  'ai-home.worldbook': '{}',
  'ai-home.mcpConnections': '{}',
  'ai-home.local.mcp': '{}',
  'ai-home.local.mcpBindings': '{}',
  'ai-home.sessionToken': 'secret',
  'ai-home.restorePending': '1',
  'other.key': 'x',
})

test('六种备份类型齐全', () => {
  assert.deepEqual(BACKUP_KINDS.map(k => k.id), ['models', 'memory', 'chat', 'world', 'mcp', 'full'])
})

test('分类收集只拿自己的键，整体收集拿全部 ai-home.* 但排除会话令牌', () => {
  assert.deepEqual(Object.keys(collectBackupLocal(storage, 'models')).sort(), [
    'ai-home.apiKey', 'ai-home.bindings', 'ai-home.defaultModel', 'ai-home.modelConfig', 'ai-home.modelProfiles', 'ai-home.routeState', 'ai-home.subscriptions', 'ai-home.vendors',
  ])
  assert.deepEqual(Object.keys(collectBackupLocal(storage, 'chat')).sort(), [
    'ai-home.activeConversationIds', 'ai-home.conversations', 'ai-home.messages',
  ])
  const full = collectBackupLocal(storage, 'full')
  assert.ok(full['ai-home.worldEntries'])
  assert.equal(full['ai-home.sessionToken'], undefined, '不把登录令牌写进备份')
  assert.equal(full['ai-home.restorePending'], undefined, '不把临时恢复标志写进备份')
  assert.equal(full['other.key'], undefined)
})

test('文件名带类型和秒级时间戳，能从文件名反推类型', () => {
  const date = new Date(2026, 10, 15, 17, 0, 12)
  assert.equal(backupFileName('models', date), '栖间-模型-2026-11-15-170012.json')
  assert.equal(kindFromFileName('栖间-聊天-2026-11-15-170012.json'), 'chat')
  assert.equal(kindFromFileName('栖间-整体-2026-11-15-170012.json'), 'full')
  assert.equal(kindFromFileName('随便.json'), '')
})

test('整体备份可以恢复子类，子类备份不能跨类型恢复', () => {
  const full = makeBackupEnvelope('full', { 'ai-home.vendors': '[]', 'ai-home.messages': '{}', 'ai-home.worldEntries': '[]' })
  assert.deepEqual(Object.keys(localKeysForRestore(full, 'models')), ['ai-home.vendors'])
  assert.deepEqual(Object.keys(localKeysForRestore(full, 'chat')), ['ai-home.messages'])
  const chat = makeBackupEnvelope('chat', { 'ai-home.messages': '{}' })
  assert.throws(() => localKeysForRestore(chat, 'models'), /类型不匹配/)
})

test('模型配置备份含 routeState 与 defaultModel，老格式备份恢复不清空当前线路', () => {
  // 正式导出入口采集到的模型配置备份必须包含聚合/线路/当前选择与默认模型
  const collected = collectBackupLocal(storage, 'models')
  assert.equal(collected['ai-home.routeState'], '{"agg":[],"routes":{},"current":{}}')
  assert.equal(collected['ai-home.defaultModel'], '"m1"')
  // 恢复过滤只放行该分类键；从整体备份恢复模型配置时这两个键随模型配置一起回写
  const fullModels = makeBackupEnvelope('full', {
    'ai-home.vendors': '[]', 'ai-home.routeState': '{"agg":["g1"]}', 'ai-home.defaultModel': '"m2"',
    'ai-home.messages': '{}',
  })
  const restored = localKeysForRestore(fullModels, 'models')
  assert.deepEqual(restored['ai-home.routeState'], '{"agg":["g1"]}')
  assert.deepEqual(restored['ai-home.defaultModel'], '"m2"')
  // 老格式模型配置备份缺少新增字段：恢复计划里不得出现这两个键，避免把缺失解释为“清空当前线路”
  const legacy = makeBackupEnvelope('models', { 'ai-home.vendors': '[]', 'ai-home.modelProfiles': '[]' })
  const legacyRestored = localKeysForRestore(legacy, 'models')
  assert.equal(legacyRestored['ai-home.routeState'], undefined)
  assert.equal(legacyRestored['ai-home.defaultModel'], undefined)
  assert.deepEqual(Object.keys(legacyRestored).sort(), ['ai-home.modelProfiles', 'ai-home.vendors'])
})

test('格式校验：非 JSON / 非栖间 / 未知类型都拒绝', () => {
  assert.throws(() => parseBackup('not json'), /JSON/)
  assert.throws(() => parseBackup(JSON.stringify({ app: 'other', kind: 'chat', data: {} })), /不是栖间/)
  assert.throws(() => parseBackup(JSON.stringify({ app: 'qijian', kind: 'unknown', data: {} })), /类型/)
})

test('摘要统计本地键、记忆条数、API Key 数量', () => {
  const payload = makeBackupEnvelope('full', { 'ai-home.vendors': '[]', 'ai-home.messages': '{}' }, {
    keys: { a: 'sk', b: 'sk2' },
    memory: { a: [{ id: 1 }, { id: 2 }], b: [{ id: 3 }] },
  })
  assert.deepEqual(summarizeBackup(payload), { localKeys: 2, memoryPeople: 2, memoryCount: 3, apiKeys: 2 })
  assert.deepEqual(summarizeBackup({ data: {} }), { localKeys: 0, memoryPeople: 0, memoryCount: 0, apiKeys: 0 })
})

test('世界书、MCP 单独备份，互不覆盖聊天和模型配置', () => {
  const world = collectBackupLocal(storage, 'world')
  const mcp = collectBackupLocal(storage, 'mcp')
  assert.deepEqual(Object.keys(world).sort(), ['ai-home.worldEntries', 'ai-home.worldbook'])
  assert.deepEqual(Object.keys(mcp).sort(), ['ai-home.local.mcp', 'ai-home.local.mcpBindings', 'ai-home.mcpConnections'])
  assert.equal(backupFileName('world', new Date(2026, 10, 16)).startsWith('栖间-世界书-'), true)
  assert.equal(kindFromFileName('栖间-MCP-2026-11-16-211900.json'), 'mcp')
  const full = makeBackupEnvelope('full', {...world,...mcp,'ai-home.messages':'{}'})
  assert.deepEqual(localKeysForRestore(full,'world'), world)
  assert.deepEqual(localKeysForRestore(full,'mcp'), mcp)
})

test('分类恢复拒绝备份文件中夹带的其它类别设置', () => {
  const malicious = makeBackupEnvelope('mcp', {
    'ai-home.mcpConnections': '{"p":[]}',
    'ai-home.vendors': '[{"name":"overwritten"}]',
    'ai-home.sessionToken':'do-not-restore',
  })
  assert.deepEqual(localKeysForRestore(malicious,'mcp'), {'ai-home.mcpConnections':'{"p":[]}'})
  assert.throws(() => localKeysForRestore(malicious,'world'), /类型不匹配/)
})

test('同一更新时间的多条记忆分页备份仍完整且不重复', () => {
  const db = new DatabaseSync(':memory:')
  try {
    initMemoryStore(db)
    const insert = db.prepare("INSERT INTO memory_records (id,person,title,content,updated_at,created_at) VALUES (?,?,?,?,?,?)")
    for (const id of ['a', 'b', 'c']) insert.run(id, 'assistant-yanweixi', id, '正文', '2026-11-27T00:00:00Z', '2026-11-27T00:00:00Z')
    const provider = SQLiteMemoryProvider(db)
    const first = provider.list({ person: 'assistant-yanweixi', limit: 2, offset: 0 })
    const second = provider.list({ person: 'assistant-yanweixi', limit: 2, offset: 2 })
    assert.deepEqual([...first, ...second].map(x => x.id), ['c', 'b', 'a'])
  } finally { db.close() }
})


test('记忆分类备份和恢复包含各助手的整理和模型配置', () => {
  const memoryStorage = fakeStorage({'ai-home.memoryAuto.a':'{\"enabled\":true}', 'ai-home.memoryModels.a':'{}', 'ai-home.memoryModels.b':'{}', 'ai-home.vendors':'[]'})
  const local = collectBackupLocal(memoryStorage, 'memory')
  assert.deepEqual(Object.keys(local).sort(), ['ai-home.memoryAuto.a','ai-home.memoryModels.a','ai-home.memoryModels.b'])
  const payload = makeBackupEnvelope('memory', {...local, 'ai-home.vendors':'[]'})
  assert.deepEqual(localKeysForRestore(payload, 'memory'), local)
  assert.deepEqual(localKeysForRestore(makeBackupEnvelope('full', {...local,'ai-home.vendors':'[]'}), 'memory'), local)
})


test('记忆备份恢复保留向量和模型，拒绝覆盖其他助手的同编号', () => {
  const db=new DatabaseSync(':memory:')
  try {
    initMemoryStore(db)
    const row={id:'11111111-1111-4111-8111-111111111111',title:'茶',content:'喜欢喝茶',embedding:[0.25,-0.5],embedModel:'embed-a',lifecycle:'active'}
    assert.equal(importMemoryRecords(db,'assistant-first',[row]).imported,1)
    const saved=db.prepare('SELECT embedding,embed_model,person FROM memory_records WHERE id=?').get(row.id)
    assert.deepEqual(decodeVector(saved.embedding),[0.25,-0.5]);assert.equal(saved.embed_model,'embed-a')
    assert.throws(()=>importMemoryRecords(db,'assistant-other',[row]),/其他助手/)
    assert.equal(db.prepare('SELECT person FROM memory_records WHERE id=?').get(row.id).person,'assistant-first')
    assert.throws(()=>importMemoryRecords(db,'assistant-first',[{...row,embedding:[null]}]),/向量格式/)
  } finally {db.close()}
})
