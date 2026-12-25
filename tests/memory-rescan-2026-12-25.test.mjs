import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import 'fake-indexeddb/auto'
import * as C from '../src/memoryCore.mjs'
import { readCoreState, saveCoreState, migrateLegacyMemoryOnce, coreKey, resetCorruptCore, UNKNOWN_PERSON } from '../src/memoryCoreStore.mjs'
import { propagateDestroy } from '../src/destroyPropagation.mjs'
import { dreamTransaction } from '../src/dreamStore.mjs'
import { transformLegacyRestore } from '../src/backupRestore.mjs'
import { collectBackupLocal, localKeysForRestore, makeBackupEnvelope } from '../src/backups.mjs'
import { categoryOfLocalKey } from '../src/backupPlan.mjs'
import { mergeCloudSnapshot, cloudStateShapeValid } from '../src/cloudRecovery.mjs'
import { dreamMaterialPool } from '../src/nightDream.mjs'

const fakeStorage = (init = {}) => {
  const map = new Map(Object.entries(init))
  return { get length() { return map.size }, key: i => [...map.keys()][i] ?? null,
    getItem: k => map.has(k) ? map.get(k) : null, setItem: (k, v) => map.set(k, String(v)),
    removeItem: k => map.delete(k), map }
}
const src = name => readFileSync(new URL('../src/' + name, import.meta.url), 'utf8')

test('P0 Latent：空/0条不算成功、私密纯文本标L3、完整性判据与二次确认接线', () => {
  assert.deepEqual(C.parseLatentHarvest([]), [])
  assert.deepEqual(C.parseLatentHarvest(['', '  ', { content: [{ type: 'text', text: '' }] }]), [])
  const rows = C.parseLatentHarvest([
    { _qijianHarvest: { tool: 'latent_search', query: '私密 亲密', level: 'L3' },
      result: { content: [{ type: 'text', text: '- 云端私密旧事细节\n- 另一条私密约定' }] } },
    { _qijianHarvest: { tool: 'latent_search', query: '用户 偏好' },
      result: { content: [{ type: 'text', text: '- 喜欢乌龙茶' }] } },
  ])
  assert.equal(rows.find(r => r.text.includes('私密旧事')).level, 'L3', '纯文本私密不默认L1')
  assert.equal(rows.find(r => r.text.includes('乌龙茶')).level, 'L1')
  // 同文先 L1 后 L3 升级不降级
  const dup = C.parseLatentHarvest([{ content: [{ type: 'text', text: '- 同一条云端事实' }] },
    { _qijianHarvest: { query: '私密', level: 'L3' }, result: '- 同一条云端事实' }])
  assert.equal(dup.length, 1); assert.equal(dup[0].level, 'L3')
  const backend = src('localBackend.mjs'), panel = src('MemoryPanel.tsx')
  assert.match(backend, /connectionPeople = Object\.entries\(row\.assistantTokens/)
  assert.doesNotMatch(backend, /LATENT_PEOPLE/)
  assert.match(backend, /complete: false, incompleteReasons/)
  assert.match(backend, /取回 0 条有效内容/)
  assert.match(panel, /totalImported/)
  assert.match(panel, /导入不完整，确认删除连接/)
  assert.match(panel, /连接里没有这些助手的 token/)
  assert.match(panel, /returnedPeople/)
})

test('P1-1 L3：sessionStart默认关、便条/未解决/线索带level、嵌套L3不降级', () => {
  let s = C.blankMemoryState()
  s = C.appendRecord(s, { text: '私密记录甲', level: 'L3' }).state
  s = C.appendRecord(s, { text: '普通事项乙', level: 'L1' }).state
  s = C.addNote(s, { text: '私密便条', level: 'L3' }).state
  s = C.addNote(s, { text: '普通便条' }).state
  s = C.unresolvedOp(s, { action: 'add', text: '私密未完', level: 'L3' }).state
  s = C.unresolvedOp(s, { action: 'add', text: '普通未完' }).state
  s = C.threadClose(s, { text: '普通线索' }).state
  s = C.threadClose(s, { text: '私密线索', level: 'L3' }).state
  const group = C.sessionStart(s)
  assert.deepEqual(group.notes.map(n => n.text), ['普通便条'])
  assert.deepEqual(group.unresolved.map(u => u.text), ['普通未完'])
  assert.equal(group.thread.text, '普通线索')
  assert.deepEqual(group.recent.map(r => r.text), ['普通事项乙'])
  assert.doesNotMatch(C.sessionStartContext(s), /私密/)
  const priv = C.sessionStart(s, { allowL3: true })
  assert.equal(priv.notes.length, 2); assert.equal(priv.thread.text, '私密线索')
  assert.equal(C.searchRecords(s, { query: '私密记录甲' }).length, 0, 'search默认不带L3')
  assert.equal(C.runMemoryTool(s, 'memory_search', { query: '私密记录甲' }).result.length, 0)
  // 嵌套等级深扫
  assert.equal(C.levelOfLegacy({ content: 'x', currentState: { privacyLevel: 'L3_intimate' } }), 'L3')
  assert.equal(C.levelOfLegacy({ source: { sensitivity: '高度私密' } }), 'L3')
  assert.equal(C.levelOfLegacy({ history: [{ state: { category: '亲密边界' } }] }), 'L3')
  assert.equal(C.levelOfLegacy({ text: '聊到私密话题', content: '私密' }), 'L1', '正文提到私密不误判')
  // 画像便条/中期线索带等级，群聊不注入
  const migrated = C.migrateLegacyToCore({
    traits: [{ statement: '私密画像偏好', status: 'confirmed', privacyLevel: 'L3_intimate' }],
    summaries: [{ date: '2026-12-24', text: '私密中期线索', privacyLevel: 'L3_intimate' }],
  }).state
  assert.equal(migrated.notes[0].level, 'L3')
  assert.equal(migrated.threads[0].level, 'L3')
  assert.doesNotMatch(C.sessionStartContext(migrated), /私密/)
  const app = src('App.tsx')
  assert.equal((app.match(/sessionStartContext\(readCoreState\([^)]*\),\{allowL3:false\}\)/g) || []).length, 3,
    '追问/查岗/晚安显式allowL3=false')
})

test('P1-2 rejected/prints墓碑不复活，销毁传播清另一位改述/向量/梦记，工具确认接线', async () => {
  // rejected 经 latent/merge 不复活
  let s = C.migrateLegacyToCore({ entries: [{ id: 'r1', content: '被拒的候选事实', lifecycle: 'rejected' }] }).state
  s = C.migrateLegacyToCore({ latentRecords: [{ id: 'r2', text: '被拒的候选事实' }], existing: s }).state
  assert.equal(s.records.length, 0, 'latent不复活rejected')
  const withRecord = C.appendRecord(C.blankMemoryState(), { text: '被拒的候选事实' }).state
  assert.equal(C.mergeCoreStates(s, withRecord).records.length, 0, 'merge scrub rejected')
  // prints 改述拦截
  let d = C.appendRecord(C.blankMemoryState(), { text: '秘密事项甲的完整细节在这里' }).state
  const rec = d.records[0]
  d = C.cleanupRecord(d, rec.id, { destroy: true }).state
  assert.ok(d.tombstones[0].prints.length > 0, '销毁登记prints')
  assert.equal(C.appendRecord(d, { text: '后来又提到秘密事项甲的完整细节' }).rejected, 'destroyed', '改述共享片段拦截')
  const merged = C.mergeCoreStates(d, C.appendRecord(C.blankMemoryState(), { text: '转述秘密事项甲的完整细节那件事' }).state)
  assert.equal(merged.records.length, 0, 'merge prints scrub改述')
  // 工具 destroy 未确认不执行
  const toolState = C.appendRecord(C.blankMemoryState(), { text: '工具销毁目标' }).state
  const id = toolState.records[0].id
  assert.equal(C.runMemoryTool(toolState, 'memory_cleanup', { id, destroy: true }).result.needsConfirmation, true)
  assert.equal(C.runMemoryTool(toolState, 'memory_cleanup', { id, destroy: true }, { destroyConfirmed: true }).result.destroyed, true)
  const app = src('App.tsx'), panel = src('MemoryPanel.tsx')
  assert.ok((app.match(/destroyConfirmed/g) || []).length >= 4, '私聊+群聊工具传destroyConfirmed')
  assert.ok((app.match(/propagateDestroy\(/g) || []).length >= 2, '工具销毁走传播')
  assert.match(panel, /propagateDestroy\(person,record/)
  // 传播：另一位改述 + 向量 + 梦记
  const storage = fakeStorage()
  globalThis.localStorage = storage
  let a = C.appendRecord(C.blankMemoryState(), { text: '秘密事项甲的完整细节在这里' }).state
  saveCoreState('assistant-a', a, storage)
  let b = C.appendRecord(C.blankMemoryState(), { text: '转述秘密事项甲的完整细节那件事' }).state
  b = C.appendRecord(b, { text: '无关的普通事' }).state
  saveCoreState('assistant-b', b, storage)
  await dreamTransaction('assistant-b', ['dreamNotes'], (rows, tables, scope) => {
    tables.dreamNotes.put({ ...scope, id: 'dream1', nonFactual: true, createdAt: Date.now(),
      monologue: '梦见秘密事项甲的完整细节。另一句无关的梦。', summary: '秘密事项甲的完整细节' })
  })
  const deletedKeys = []
  const vectorStoreImpl = {
    getAll: async person => person === 'assistant-b'
      ? [{ key: 'v1', snippet: '秘密事项甲的完整细节在这里' }, { key: 'v2', snippet: '无关片段' }] : [],
    deleteKeys: async keys => deletedKeys.push(...keys),
  }
  const result = await propagateDestroy('assistant-a', a.records[0],
    { storage, people: ['assistant-a', 'assistant-b'], vectorStoreImpl })
  assert.deepEqual(result.failures, [])
  assert.equal(readCoreState('assistant-a', storage).records.length, 0)
  assert.deepEqual(readCoreState('assistant-b', storage).records.map(r => r.text), ['无关的普通事'], '另一位改述清掉')
  assert.deepEqual(deletedKeys, ['v1'], '向量命中行删')
  const { dreamNotes } = await dreamTransaction('assistant-b', ['dreamNotes'])
  assert.ok(!JSON.stringify(dreamNotes).includes('秘密事项甲'), '梦记相关句清掉')
})

test('P1-3 merge时间优先+终局墓碑优先，identity按history时间，墓碑去重保prints/norm', () => {
  const mk = (state, updatedAtMs) => ({ records: [{ id: 'x', legacyId: 'x', text: '共同事实', state, level: 'L1',
    createdAtMs: 1000, updatedAtMs, chain: [] }], unresolved: [], threads: [], notes: [], tombstones: [], surfaced: {}, rejected: [] })
  assert.equal(C.mergeCoreStates(mk('archived', 1000), mk('current', 2000)).records[0].state, 'current', '新current不被旧archived秩覆盖')
  assert.equal(C.mergeCoreStates(mk('current', 2000), mk('archived', 1000)).records[0].state, 'current')
  assert.equal(C.mergeCoreStates(mk('trashed', 1000), mk('current', 2000)).records[0].state, 'current', '恢复回收站新状态胜')
  assert.equal(C.mergeCoreStates(mk('retracted', 1000), mk('current', 9000)).records[0].state, 'retracted', '终局墓碑优先于时间')
  assert.equal(C.mergeCoreStates(mk('current', 9000), mk('superseded', 1000)).records[0].state, 'superseded')
  // identity：新纠正胜旧值（含改空）
  const oldCard = { fields: { callName: '先生' }, bannedCallNames: [], history: [{ field: 'callName', from: '', to: '先生', at: '2026-01-01T00:00:00Z' }], proposals: [] }
  const newCard = { fields: { callName: '小顺' }, bannedCallNames: ['先生'], history: [{ field: 'callName', from: '先生', to: '小顺', at: '2026-12-01T00:00:00Z' }], proposals: [] }
  assert.equal(C.mergeIdentityCards(oldCard, newCard).card.fields.callName, '小顺')
  assert.equal(C.mergeIdentityCards(newCard, oldCard).card.fields.callName, '小顺')
  // 墓碑去重合并保 prints/norm
  const merged = C.mergeTombstones([
    { legacyId: 'gone', prints: ['s8.aaa'], norm: '短' },
    { legacyId: 'gone', prints: ['s8.bbb'], norm: '更长的规范文本', fingerprint: 'fp1' },
    { prints: ['s8.ccc'] }, { prints: ['s8.ddd'], norm: '纯prints规范' },
  ])
  const gone = merged.find(t => t.legacyId === 'gone')
  assert.deepEqual(gone.prints.sort(), ['s8.aaa', 's8.bbb'])
  assert.equal(gone.norm, '更长的规范文本'); assert.equal(gone.fingerprint, 'fp1')
  const printsOnly = merged.find(t => !t.legacyId)
  assert.deepEqual(printsOnly.prints.sort(), ['s8.ccc', 's8.ddd'])
  assert.equal(printsOnly.norm, '纯prints规范')
})

test('P1-4+P1-7 迁移：未知/已移除归属迁全、relations映射、controls保留、损坏不清', async () => {
  const scope = { workspaceId: 'local', userId: 'local', personaVersion: '1' }
  const tables = {
    items: [
      { ...scope, assistantId: 'assistant-a', id: 'i1', content: '甲的旧事', lifecycle: 'active' },
      { ...scope, assistantId: 'assistant-removed', id: 'i2', content: '已移除助手的旧事', lifecycle: 'active' },
      { ...scope, id: 'i3', content: '未知归属旧事', lifecycle: 'active' },
    ],
    userProfiles: [{ ...scope, assistantId: 'assistant-a', id: 'p1', statement: '喜欢安静', status: 'confirmed' }],
    assistantProfiles: [], procedures: [],
    memoryRelations: [{ ...scope, assistantId: 'assistant-a', id: 'rel1', fromId: 'i1', toId: 'i2', type: '关联' }],
    memoryControls: [
      { ...scope, assistantId: 'assistant-a', id: 'destroyed:gone1', memoryId: 'gone1', destroyedAt: '2026-01-01' },
      { ...scope, assistantId: 'assistant-a', id: 'source:conv1', policy: 'private' },
    ],
  }
  const deleted = []
  const db = {
    objectStoreNames: { contains: n => n in tables },
    transaction(names) {
      return { objectStore: name => ({
        keyPath: ['workspaceId', 'userId', 'assistantId', 'personaVersion', 'id'],
        getAll: () => { const req = {}; queueMicrotask(() => { req.result = tables[name]; req.onsuccess() }); return req },
        delete: key => deleted.push([name, key]),
        clear: () => { throw new Error('不许整表clear') },
      }), oncomplete: null, onerror: null, onabort: null,
        set oncomplete(fn) { queueMicrotask(fn) } }
    },
  }
  const storage = fakeStorage({
    'ai-home.midTermMemory.assistant-removed': JSON.stringify({ days: { '2026-12-24': { detail: '移除者中期摘要', highlights: [], events: [] } } }),
    'ai-home.profileTraits.assistant-a': JSON.stringify({ traits: [{ statement: '喜欢乌龙茶', status: 'confirmed' }] }),
    'ai-home.profileTraits.assistant-bad': '{损坏json',
    'ai-home.memoryEntries': JSON.stringify({ 'assistant-a': [{ id: 'm1', content: '镜像旧事', lifecycle: 'active' }] }),
    'ai-home.destroyedIntercept.v1.assistant-a': JSON.stringify(['s5.abc.def']),
  })
  const result = await migrateLegacyMemoryOnce(['assistant-a'], { storage, db })
  assert.equal(result.migrated, true)
  assert.ok(readCoreState('assistant-a', storage).records.some(r => r.text.includes('甲的旧事')))
  assert.ok(readCoreState('assistant-a', storage).records.some(r => r.text.includes('镜像旧事')))
  assert.ok(readCoreState('assistant-a', storage).threads.some(t => t.text.includes('[记忆关系] i1')))
  assert.ok(readCoreState('assistant-a', storage).tombstones.some(t => t.legacyId === 'gone1'))
  assert.ok(readCoreState('assistant-removed', storage).records.some(r => r.text.includes('已移除助手')), '已移除助手迁全')
  assert.ok(readCoreState('assistant-removed', storage).threads.some(t => t.text.includes('移除者中期摘要')))
  assert.ok(readCoreState(UNKNOWN_PERSON, storage).records.some(r => r.text.includes('未知归属')), '未知归属保留')
  assert.ok(!deleted.some(([name, key]) => name === 'memoryControls' && key.at(-1) === 'source:conv1'), '非销毁controls保留')
  assert.ok(deleted.some(([name, key]) => name === 'memoryControls' && key.at(-1) === 'destroyed:gone1'))
  assert.equal(storage.getItem('ai-home.midTermMemory.assistant-removed'), null)
  assert.equal(storage.getItem('ai-home.memoryEntries'), null)
  assert.equal(storage.getItem('ai-home.profileTraits.assistant-bad'), '{损坏json', '解析失败键保留不清')
  assert.ok(result.problems.some(p => p.key.includes('assistant-bad')))
  // 损坏 core：迁移整批拒绝、旧键不清、原文不覆盖
  const corruptStorage = fakeStorage({
    [coreKey('assistant-a')]: '{损坏的core',
    'ai-home.local.memoryRecords': JSON.stringify([{ id: 'x', person: 'assistant-a', content: '待迁旧事' }]),
  })
  await assert.rejects(migrateLegacyMemoryOnce(['assistant-a'], { storage: corruptStorage, db: null }), /core 损坏/)
  assert.equal(corruptStorage.getItem(coreKey('assistant-a')), '{损坏的core')
  assert.ok(corruptStorage.getItem('ai-home.local.memoryRecords'), '旧数据未清理')
  // 首写不覆盖损坏原文，显式重建才清（原文保留）
  assert.throws(() => saveCoreState('assistant-a', C.blankMemoryState(), corruptStorage), /拒绝覆盖/)
  assert.equal(corruptStorage.getItem(coreKey('assistant-a')), '{损坏的core')
  resetCorruptCore('assistant-a', corruptStorage)
  assert.equal(readCoreState('assistant-a', corruptStorage).records.length, 0)
  assert.equal(corruptStorage.getItem(coreKey('assistant-a') + '.corrupt-backup'), '{损坏的core')
})

test('P1-5 备份真实形状：midTerm{days}/profileTraits{traits}/分类旧键/云map/replace不并入', () => {
  const storage = fakeStorage({
    'ai-home.memoryCore.assistant-a': JSON.stringify({ records: [{ id: 'cur', text: '当前新事', state: 'current', level: 'L1', chain: [] }],
      unresolved: [], threads: [], notes: [], tombstones: [{ legacyId: 'dead1', prints: [] }], surfaced: {}, rejected: [] }),
    'ai-home.identityCard': JSON.stringify({ fields: { callName: '当前称呼' }, bannedCallNames: ['先生'], history: [], proposals: [] }),
  })
  const restoredIn = {
    'ai-home.midTermMemory.assistant-a': JSON.stringify({ days: { '2026-12-24': { detail: '备份中期摘要', highlights: ['亮点'], events: [{ text: '事件一' }] } } }),
    'ai-home.profileTraits.assistant-a': JSON.stringify({ traits: [{ statement: '备份画像', status: 'confirmed' }] }),
    'ai-home.memory': JSON.stringify({ 'assistant-a': '备份长期文本' }),
    'ai-home.memoryEntries': JSON.stringify({ 'assistant-a': [{ id: 'dead1', content: '已销毁备份事', lifecycle: 'active' }, { id: 'keep1', content: '备份旧事', lifecycle: 'active' }] }),
    'ai-home.local.state': JSON.stringify({ version: 1, memory: { 'assistant-b': '乙的云文本' }, memoryEntries: { 'assistant-b': [{ id: 'b1', content: '乙旧事' }] } }),
  }
  const { restored } = transformLegacyRestore(storage, restoredIn, {})
  const coreA = JSON.parse(restored['ai-home.memoryCore.assistant-a'])
  assert.ok(coreA.threads.some(t => t.text.includes('备份中期摘要')), 'midTerm{days}不丢')
  assert.ok(coreA.notes.some(n => n.text.includes('备份画像')), 'profileTraits{traits}不丢')
  assert.ok(coreA.records.some(r => r.text.includes('备份长期文本')), 'memory map不丢')
  assert.ok(!coreA.records.some(r => r.legacyId === 'dead1'), '墓碑不复活')
  const coreB = JSON.parse(restored['ai-home.memoryCore.assistant-b'])
  assert.ok(coreB.records.some(r => r.text.includes('乙的云文本')))
  assert.ok(coreB.records.some(r => r.legacyId === 'b1'))
  // replace：当前记录/称呼不并入，墓碑/禁用仍 scrub
  const replaced = transformLegacyRestore(storage, {
    'ai-home.memoryCore.assistant-a': JSON.stringify({ records: [
      { id: 'old1', legacyId: 'dead1', text: '已销毁备份事', state: 'current', level: 'L1', chain: [] },
      { id: 'old2', text: '那一天的旧事', state: 'current', level: 'L1', chain: [] }],
      unresolved: [], threads: [], notes: [], tombstones: [], surfaced: {}, rejected: [] }),
    'ai-home.identityCard': JSON.stringify({ fields: { callName: '先生' }, bannedCallNames: [], history: [], proposals: [] }),
  }, { replace: true }).restored
  const replacedCore = JSON.parse(replaced['ai-home.memoryCore.assistant-a'])
  assert.deepEqual(replacedCore.records.map(r => r.text), ['那一天的旧事'], 'replace不并入当前且墓碑scrub')
  assert.equal(JSON.parse(replaced['ai-home.identityCard']).fields.callName, '', '禁用称呼不因replace复活')
  // 记忆分类备份带旧键 + 快照分片恢复
  const collectStorage = fakeStorage({
    'ai-home.midTermMemory.assistant-a': '{"days":{}}',
    'ai-home.profileTraits.assistant-a': '{"traits":[]}',
    'ai-home.local.memoryRecords': '[]',
    'ai-home.destroyedIntercept.v1.assistant-a': '[]',
    'ai-home.memoryCore.assistant-a': '{"records":[]}',
  })
  const collected = collectBackupLocal(collectStorage, 'memory')
  for (const key of Object.keys(collectStorage.map)) assert.ok(key in collected, '分类备份带 ' + key)
  assert.equal(categoryOfLocalKey('ai-home.midTermMemory.assistant-a'), 'memory')
  const envelope = makeBackupEnvelope('memory', {
    'ai-home.local.state': JSON.stringify({ memoryCore: { 'assistant-a': { records: [] } }, conversations: { 'assistant-a': [] } }),
  })
  const forRestore = localKeysForRestore(envelope, 'memory')
  assert.deepEqual(JSON.parse(forRestore['ai-home.local.state']), { memoryCore: { 'assistant-a': { records: [] } } })
  // 云合并 map/数组形状
  assert.equal(cloudStateShapeValid({ memory: { a: '文本' }, memoryEntries: [{ id: '1' }] }), true)
  const cloud = mergeCloudSnapshot({ base: {}, local: {},
    cloud: { memory: { 'assistant-a': '云端长期文本' }, memoryEntries: [{ id: 'e1', person: 'assistant-a', content: '云端条目' }] } }).state
  assert.equal(cloud.memory['assistant-a'], '云端长期文本')
  assert.equal(cloud.memoryEntries['assistant-a'][0].id, 'e1')
})

test('P1-6 夜梦core素材池不丢id', () => {
  const now = Date.now()
  const coreRecords = [
    { id: 'r1', text: '江边冰灯约定', summary: '冰灯', state: 'current', level: 'L1', createdAtMs: now - 86400000 },
    { id: 'r2', text: '私密素材', state: 'current', level: 'L3', createdAtMs: now - 86400000 },
    { text: '无id的旧素材', state: 'current', level: 'L1', createdAtMs: now - 86400000 },
  ]
  const pool = dreamMaterialPool([], coreRecords, now)
  assert.equal(pool.length, 2)
  assert.ok(pool.some(r => r.id === 'r1' && r.text.includes('冰灯')))
  const app = src('App.tsx')
  assert.match(app, /memories=readCoreState\(target\)\.records[\s\S]{0,200}id:r\.id/)
})

test('服务器旧表蛇形锚点链映射', () => {
  const migrated = C.migrateLegacyToCore({ entries: [{
    id: 'srv1', assistant_id: 'assistant-a', title: '工资', content: '工资三千八', lifecycle: 'active',
    fact_state: 'superseded', privacy_level: 'L3_intimate', next_fact_id: 'srv2',
    source_conversation_id: 'conv9', source_message_ids: '["msg9"]',
    current_state: '{"summary":"已涨薪"}', history: '[{"id":"h1","text":"工资三千","changed_at":"2026-01-01"}]',
    occurred_at: '2026-02-02T00:00:00Z', created_at: '2026-02-02T00:00:00Z', updated_at: '2026-03-03T00:00:00Z',
    ledger_work_state: 'open', wake_count: 3,
  }] }).state
  const record = migrated.records[0]
  assert.equal(record.level, 'L3')
  assert.equal(record.state, 'superseded')
  assert.equal(record.anchor.conversationId, 'conv9')
  assert.equal(record.anchor.messageId, 'msg9')
  assert.equal(record.currentState, '已涨薪')
  assert.equal(record.chain[0].text, '工资三千')
  assert.equal(record.supersededBy, 'srv2')
  const server = src('server.mjs')
  assert.match(server, /assistant-unknown/)
  assert.match(server, /回读校验失败/)
})
