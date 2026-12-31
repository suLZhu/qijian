import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { blankIdentityCard, applyIdentityCorrection, blankMemoryState, appendRecord, surfaceRecords, searchRecords, parseLatentHarvest, migrateLegacyToCore } from '../src/memoryCore.mjs'
import { mergeCloudSnapshot, cloudStateShapeValid } from '../src/cloudRecovery.mjs'
import { transformLegacyRestore } from '../src/backupRestore.mjs'

const memStorage = (entries = {}) => { const m = new Map(Object.entries(entries)); return { getItem: k => m.get(k) ?? null, setItem: (k, v) => m.set(k, String(v)), removeItem: k => m.delete(k), key: i => [...m.keys()][i] ?? null, get length() { return m.size } } }
const app = readFileSync(new URL('../src/App.tsx', import.meta.url), 'utf8')

test('群聊纠正落卡+回执且同消息只应用一次；agent 回合不误触发（接线）', () => {
  const card = blankIdentityCard()
  const c = applyIdentityCorrection(card, '不要叫我先生，叫我小顺')
  assert.ok(c.applied, '纠正应落卡')
  assert.equal(c.card.fields.callName, '小顺')
  assert.ok(c.card.bannedCallNames.includes('先生'))
  // 接线：群聊 seenKey 防重复、私聊 realUserTurn 门
  assert.match(app, /identityCorrection\.circle/)
  assert.match(app, /const realUserTurn=!options\.agent&&!options\.onAnswer&&!regen/)
  assert.match(app, /if\(!realUserTurn\)return\{card:identityCard,applied:null\}/)
})

test('浮现留空：无关查询不递；消息向量不沾记忆浮现', () => {
  let state = blankMemoryState()
  state = appendRecord(state, { text: '周六江边冰灯约定', level: 'L1', at: Date.now() - 86400000 }).state
  const later = Date.now() + 3600000
  assert.deepEqual(surfaceRecords(state, { query: '超市纸巾打折', at: later }).surfaced, [], '无关留空')
  assert.equal(surfaceRecords(state, { query: '冰灯', at: later }).surfaced.length, 1)
  // 向量分再高，词面无关也不进浮现（surface 不吃 vectorScores 通道）
  assert.deepEqual(surfaceRecords(state, { query: '纸巾', at: later, vectorScores: new Map([[state.records[0].id, 0.99]]) }).surfaced, [])
  assert.equal(searchRecords(state, { query: '纸巾' }).length, 0)
})

test('旧备份往返：legacy/server/指纹改道 core，销毁跨备份不复活', () => {
  const storage = memStorage({
    'ai-home.memoryCore.assistant-a': JSON.stringify({ records: [], unresolved: [], notes: [], threads: [], tombstones: [{ legacyId: 'gone', prints: [] }], surfaced: {}, rejected: [] }),
  })
  const restored = {
    'ai-home.local.memoryRecords': JSON.stringify([
      { id: 'gone', person: 'assistant-a', title: '销毁', content: '已销毁内容', lifecycle: 'active' },
      { id: 'keep', person: 'assistant-a', title: '旧事', content: '旧事内容', lifecycle: 'active', privacyLevel: 'L3_intimate' },
    ]),
    'ai-home.midTermMemory.assistant-a': JSON.stringify([{ text: '上次聊到江边', at: 1700000000000 }]),
    'ai-home.profileTraits.assistant-a': JSON.stringify([{ statement: '喜欢乌龙茶', status: 'confirmed' }]),
    'ai-home.local.state': JSON.stringify({ version: 1, memoryEntries: { 'assistant-b': [{ id: 'b1', title: '乙旧事', content: '乙旧事内容', lifecycle: 'active' }] }, memory: { 'assistant-b': '乙的长期文本' } }),
  }
  const { restored: out, report } = transformLegacyRestore(storage, restored, {
    serverMemory: { 'assistant-b': [{ id: 's1', title: '服务器旧事', content: '服务器旧事内容', lifecycle: 'archived' }] },
    memoryTombstones: [{ id: 'gone2', person: 'assistant-b' }],
  })
  assert.ok(report.migrated >= 3)
  const coreA = JSON.parse(out['ai-home.memoryCore.assistant-a'])
  assert.deepEqual(coreA.records.map(r => r.legacyId), ['keep'], '销毁不复活')
  assert.equal(coreA.records[0].level, 'L3')
  assert.ok(coreA.threads.length >= 1, '中期→线索')
  assert.ok(coreA.notes.some(n => /画像候选/.test(n.text)), '画像→便条候选')
  const coreB = JSON.parse(out['ai-home.memoryCore.assistant-b'])
  assert.ok(coreB.records.some(r => r.legacyId === 's1' && r.state === 'archived'))
  assert.ok(coreB.tombstones.some(t => t.legacyId === 'gone2'))
  assert.equal(out['ai-home.local.memoryRecords'], undefined)
  assert.equal(out['ai-home.midTermMemory.assistant-a'], undefined)
  const snapshot = JSON.parse(out['ai-home.local.state'])
  assert.equal(snapshot.memoryEntries, undefined)
  assert.equal(snapshot.memory, undefined)
})

test('Latent 导入失败不删连接（接线+harvest 解析）', () => {
  const panel = readFileSync(new URL('../src/MemoryPanel.tsx', import.meta.url), 'utf8')
  const backend = readFileSync(new URL('../src/localBackend.mjs', import.meta.url), 'utf8')
  // 后端 harvest 失败抛错不删连接；前端落 core 回读后才 DELETE
  assert.match(backend, /导入未完成，连接未删除/)
  assert.doesNotMatch(backend, /latent-import[\s\S]{0,2000}DELETE/)
  assert.match(panel, /latent-import/)
  const rows = parseLatentHarvest([JSON.stringify({ records: [{ id: 'l1', text: '私密旧事', privacyLevel: 'L3_intimate', source: { sessionId: 'c1', startMessageId: 'm1' } }] })])
  assert.equal(rows[0].level, 'L3')
  const migrated = migrateLegacyToCore({ latentRecords: rows })
  assert.equal(migrated.state.records[0].level, 'L3')
  assert.equal(migrated.state.records[0].anchor.messageId, 'm1')
})

test('服务器快照 core 往返：云合并并集+墓碑优先，形状校验认识新字段', () => {
  let local = blankMemoryState()
  local = appendRecord(local, { text: '本地旧事', level: 'L1', legacyId: 'x1' }).state
  let cloud = blankMemoryState()
  cloud = appendRecord(cloud, { text: '云端旧事', level: 'L3', legacyId: 'x2' }).state
  cloud.tombstones = [{ legacyId: 'x1', prints: [] }]
  const { state } = mergeCloudSnapshot({
    base: {}, cloudWins: false,
    local: { memoryCore: { 'assistant-a': local }, identityCard: { fields: { callName: '小顺' }, bannedCallNames: [], history: [], proposals: [] } },
    cloud: { memoryCore: { 'assistant-a': cloud }, identityCard: { fields: { name: '李小顺' }, bannedCallNames: ['先生'], history: [], proposals: [] } },
  })
  const core = state.memoryCore['assistant-a']
  assert.deepEqual(core.records.map(r => r.legacyId), ['x2'], '墓碑优先，本地已销毁不复活')
  assert.equal(core.records[0].level, 'L3')
  assert.equal(state.identityCard.fields.callName, '小顺')
  assert.equal(state.identityCard.fields.name, '李小顺')
  assert.ok(state.identityCard.bannedCallNames.includes('先生'))
  assert.equal(cloudStateShapeValid({ memoryCore: { a: core }, identityCard: state.identityCard }), true)
  assert.equal(cloudStateShapeValid({ memoryCore: [] }), false)
})
