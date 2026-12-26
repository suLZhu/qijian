import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import 'fake-indexeddb/auto'
import * as C from '../src/memoryCore.mjs'
import { readCoreState, saveCoreState } from '../src/memoryCoreStore.mjs'
import { propagateDestroy, discoverCorePersons } from '../src/destroyPropagation.mjs'
import { transformLegacyRestore } from '../src/backupRestore.mjs'

const fakeStorage = (init = {}) => {
  const map = new Map(Object.entries(init))
  return { get length() { return map.size }, key: i => [...map.keys()][i] ?? null,
    getItem: k => map.has(k) ? map.get(k) : null, setItem: (k, v) => map.set(k, String(v)),
    removeItem: k => map.delete(k), map }
}
const src = name => readFileSync(new URL('../src/' + name, import.meta.url), 'utf8')
const coreJson = (records, extra = {}) => JSON.stringify({ records, unresolved: [], threads: [], notes: [],
  tombstones: [], surfaced: {}, rejected: [], ...extra })

test('P0 Latent完整判据：分页/截断/总数/判不准一律不完整，噪声不算导入', () => {
  // 导出样工具分页返回：有内容也不算全量
  const paged = C.assessLatentExport({ content: [{ type: 'text',
    text: JSON.stringify({ records: [{ text: '甲事一' }], total: 42, has_more: true, next_cursor: 'cur2' }) }] })
  assert.equal(paged.complete, false)
  assert.ok(paged.reasons.some(r => r.includes('has_more')))
  assert.ok(paged.reasons.some(r => r.includes('总数 42')))
  // 截断标记 / 显示 X/共 Y / 总页数
  assert.equal(C.assessLatentExport({ content: [{ type: 'text', text: '- 甲事一\n- 乙事二\n[truncated]' }] }).complete, false)
  const showing = C.assessLatentExport('显示 2 / 共 9 条\n- 甲事一\n- 乙事二')
  assert.equal(showing.complete, false); assert.equal(showing.extracted, 2, '显示行是噪声不算条数')
  assert.equal(C.assessLatentExport({ records: [{ text: '甲事一' }], pagination: { page: 1, total_pages: 3 } }).complete, false)
  assert.equal(C.assessLatentExport({ records: [{ text: '甲事一' }], complete: false }).complete, false)
  // 判不准：纯数组/纯文本无完整性证据，不自动 complete
  assert.equal(C.assessLatentExport([{ text: '甲事一' }]).complete, false)
  assert.equal(C.assessLatentExport('- 甲事一\n- 乙事二').complete, false)
  // 肯定证据才 complete：总数吻合 / has_more=false / complete=true 且无反证
  assert.equal(C.assessLatentExport({ structuredContent: { records: [{ text: '甲事一' }, { text: '乙事二' }], total: 2 } }).complete, true)
  assert.equal(C.assessLatentExport({ records: [{ text: '甲事一' }], has_more: false, next_cursor: null }).complete, true)
  assert.equal(C.assessLatentExport({ records: [{ text: '甲事一' }], complete: true, has_more: true }).complete, false, '反证压过自报complete')
  // 噪声行解析 0 条，不绕 0 条守卫
  assert.deepEqual(C.parseLatentHarvest(['No memories found']), [])
  assert.deepEqual(C.parseLatentHarvest([{ content: [{ type: 'text', text: '# Memories\nNo relevant memories found.\n暂无记忆' }] }]), [])
  assert.deepEqual(C.parseLatentHarvest(['【相关记忆】\n搜索结果：']), [])
  assert.equal(C.assessLatentExport('No memories found').complete, false)
  // 计数按实际落 core：噪声已剔、被墓碑拦截的不算
  let s = C.appendRecord(C.blankMemoryState(), { text: '已销毁的云端事' }).state
  s = C.cleanupRecord(s, s.records[0].id, { destroy: true }).state
  const parsed = C.parseLatentHarvest([{ content: [{ type: 'text',
    text: '# Memories\n- No memories found\n- 已销毁的云端事\n- 真正导入的事' }] }])
  assert.equal(parsed.length, 2, '噪声行不进解析结果')
  const migrated = C.migrateLegacyToCore({ latentRecords: parsed, existing: s }).state
  assert.equal(C.countLatentLanded(parsed, migrated), 1, '只算实际落core的1条')
  // 接线：后端判据+解析计数，面板落core计数
  const backend = src('localBackend.mjs'), panel = src('MemoryPanel.tsx')
  assert.match(backend, /assessLatentExport\(raw\)/)
  assert.match(backend, /parseLatentHarvest\(\[value\]\)\.length > 0/)
  assert.match(backend, /导出不完整/)
  assert.match(panel, /countLatentLanded\(parsed\.records,saved\)/)
  assert.doesNotMatch(panel, /totalImported\+=parsed\.records\.length/)
})

test('P1-1a Latent纯文本blob拆行、JSON-in-text解析保level', () => {
  const blob = C.parseLatentHarvest([
    { _qijianHarvest: { tool: 'latent_search', query: '私密 亲密', level: 'L3' },
      result: { content: [{ type: 'text', text: '- 私密事甲的细节\n- 私密事乙的约定' }] } },
    { content: '普通事一\n普通事二' },
  ])
  assert.deepEqual(blob.map(r => r.text), ['私密事甲的细节', '私密事乙的约定', '普通事一', '普通事二'], 'blob拆行不糊成一条')
  assert.deepEqual(blob.map(r => r.level), ['L3', 'L3', 'L1', 'L1'], '拆行继承来源等级')
  // JSON-in-text：整块、逐行 NDJSON、结构化行 text 内嵌，内嵌 L3 不降级
  const jsonRows = C.parseLatentHarvest([
    { content: [{ type: 'text', text: JSON.stringify({ records: [{ text: '整块JSON私密事', level: 'L3' }] }) }] },
    { content: [{ type: 'text', text: '{"text":"逐行JSON私密事","privacyLevel":"L3_intimate"}\n- {"text":"列表JSON私密事","level":"L3"}\n- 普通列表事' }] },
    { text: JSON.stringify({ text: '行内嵌JSON私密事', level: 'L3' }) },
  ])
  assert.equal(jsonRows.length, 5)
  for (const row of jsonRows.filter(r => r.text.includes('私密'))) assert.equal(row.level, 'L3', row.text + ' 不降级')
  assert.equal(jsonRows.find(r => r.text === '普通列表事').level, 'L1')
  assert.ok(!jsonRows.some(r => r.text.includes('{')), 'JSON原文不当正文')
  // 落 core 后群聊不注入 JSON-in-text 的 L3
  const core = C.migrateLegacyToCore({ latentRecords: jsonRows }).state
  assert.doesNotMatch(C.sessionStartContext(core), /私密事/)
  const fenced = C.parseLatentHarvest([{ content: [{ type: 'text',
    text: '```json\n{"records":[{"text":"围栏JSON私密事","level":"L3"}]}\n```' }] }])
  assert.deepEqual(fenced.map(r => [r.text, r.level]), [['围栏JSON私密事', 'L3']])
  assert.equal(C.assessLatentExport('共 42 条记忆\n- 甲事一\n- 乙事二').complete, false, '文本总数对不上不完整')
  // 带 id 的结构化多行正文不拆碎
  const structured = C.parseLatentHarvest([{ id: 'm1', text: '第一行正文\n第二行正文', level: 'L2' }])
  assert.equal(structured.length, 1); assert.equal(structured[0].id, 'm1')
})

test('P1-1b 等级深扫认JSON字符串化嵌套与tags字符串', () => {
  assert.equal(C.levelOfLegacy({ current_state: '{"level":"L3"}' }), 'L3')
  assert.equal(C.levelOfLegacy({ currentState: '{"summary":"当下","privacyLevel":"L3_intimate"}' }), 'L3')
  assert.equal(C.levelOfLegacy({ history: '[{"state":{"category":"亲密边界"}}]' }), 'L3')
  assert.equal(C.levelOfLegacy({ source: '{"sensitivity":"高度私密"}' }), 'L3')
  assert.equal(C.levelOfLegacy({ tags: '["L3_intimate"]' }), 'L3')
  assert.equal(C.levelOfLegacy({ tags: '日常,L3' }), 'L3')
  assert.equal(C.levelOfLegacy({ tags: '日常,工作' }), 'L1')
  assert.equal(C.levelOfLegacy({ current_state: JSON.stringify(JSON.stringify({ level: 'L3' })) }), 'L3', '双重编码也认')
  assert.equal(C.levelOfLegacy({ text: '聊到私密话题', current_state: '{"summary":"普通当下"}' }), 'L1', '正文/普通JSON不误判')
  // 服务器真实行：蛇形+字符串化嵌套迁入 core 保 L3，群聊不注入
  const migrated = C.migrateLegacyToCore({ entries: [{
    id: 'srv-l3', content: '服务器私密旧事', lifecycle: 'active',
    current_state: '{"summary":"当下状态","level":"L3"}',
    history: '[{"text":"更早的说法"}]', source: '{"sessionId":"c1","startMessageId":"m1"}',
    tags: '["日常"]',
  }] }).state
  assert.equal(migrated.records[0].level, 'L3')
  assert.equal(migrated.records[0].currentState, '当下状态')
  assert.doesNotMatch(C.sessionStartContext(migrated), /服务器私密/)
  // 存量 core 记录 currentState 是 JSON 串时归一化也升 L3
  const normalized = C.normalizeMemoryState({ records: [{ id: 'r1', text: '存量私密事', state: 'current',
    level: 'L1', currentState: '{"privacy":"L3_intimate"}', chain: [] }] })
  assert.equal(normalized.records[0].level, 'L3')
  assert.equal(C.searchRecords(normalized, { query: '存量私密事' }).length, 0, '默认检索不带L3')
})

test('P1-2 propagateDestroy并入全扫：unknown/已移除core一并scrub', async () => {
  const storage = fakeStorage()
  globalThis.localStorage = storage
  let a = C.appendRecord(C.blankMemoryState(), { text: '秘密事项甲的完整细节在这里' }).state
  saveCoreState('assistant-a', a, storage)
  for (const person of ['assistant-unknown', 'assistant-removed']) {
    let s = C.appendRecord(C.blankMemoryState(), { text: '转述秘密事项甲的完整细节那件事' }).state
    s = C.appendRecord(s, { text: person + ' 的无关事' }).state
    saveCoreState(person, s, storage)
  }
  storage.setItem('ai-home.memoryCore.assistant-a.corrupt-backup', '{损坏原文')
  assert.deepEqual(discoverCorePersons(storage).sort(),
    ['assistant-a', 'assistant-removed', 'assistant-unknown'], '损坏保留键不算归属')
  const vectorPeople = []
  const result = await propagateDestroy('assistant-a', a.records[0], {
    storage, people: ['assistant-a'], // 调用方只传当前名单
    vectorStoreImpl: { getAll: async person => { vectorPeople.push(person); return [] }, deleteKeys: async () => {} },
  })
  assert.deepEqual(result.failures, [])
  for (const person of ['assistant-unknown', 'assistant-removed']) {
    const after = readCoreState(person, storage)
    assert.deepEqual(after.records.map(r => r.text), [person + ' 的无关事'], person + ' 改述副本清掉')
    assert.ok(after.tombstones.length > 0, person + ' 登记墓碑防复活')
  }
  assert.ok(vectorPeople.includes('assistant-unknown') && vectorPeople.includes('assistant-removed'),
    '向量清理也覆盖全扫名单')
})

test('P1-5/7a 备份恢复覆盖损坏当前core/身份卡：保留原文+明示+scrub', () => {
  // core 形状损坏（records 异形）但墓碑可解析：抢救 scrub 恢复包
  const corruptCore = JSON.stringify({ records: '坏形状', tombstones: [{ legacyId: 'dead1' }], rejected: [] })
  const storage = fakeStorage({
    'ai-home.memoryCore.assistant-a': corruptCore,
    'ai-home.identityCard': JSON.stringify({ bannedCallNames: ['先生'], history: '坏形状' }),
  })
  const { restored, report } = transformLegacyRestore(storage, {
    'ai-home.memoryCore.assistant-a': coreJson([
      { id: 'x1', legacyId: 'dead1', text: '已销毁备份事', state: 'current', level: 'L1', chain: [] },
      { id: 'x2', text: '备份保留事', state: 'current', level: 'L1', chain: [] }]),
    'ai-home.identityCard': JSON.stringify({ fields: { callName: '先生' }, bannedCallNames: [], history: [], proposals: [] }),
  }, {})
  assert.equal(storage.getItem('ai-home.memoryCore.assistant-a.corrupt-backup'), corruptCore, '损坏core原文保留')
  assert.ok(storage.getItem('ai-home.identityCard.corrupt-backup'), '损坏身份卡原文保留')
  assert.ok(report.warnings.some(w => w.includes('记忆当前数据损坏') && w.includes('原文已保留')), '明示不静默')
  assert.ok(report.warnings.some(w => w.includes('身份卡当前数据损坏')))
  const core = JSON.parse(restored['ai-home.memoryCore.assistant-a'])
  assert.deepEqual(core.records.map(r => r.text), ['备份保留事'], '抢救墓碑scrub恢复包')
  const card = JSON.parse(restored['ai-home.identityCard'])
  assert.equal(card.fields.callName, '', '抢救禁用称呼scrub恢复包')
  assert.ok(card.bannedCallNames.includes('先生'))
  // 完全无法解析：原文保留+明示无法抢救，不假装 scrub 过
  const storage2 = fakeStorage({ 'ai-home.memoryCore.assistant-a': '{彻底损坏' })
  const out2 = transformLegacyRestore(storage2, {
    'ai-home.memoryCore.assistant-a': coreJson([{ id: 'y1', text: '恢复包事', state: 'current', level: 'L1', chain: [] }]),
  }, {})
  assert.equal(storage2.getItem('ai-home.memoryCore.assistant-a.corrupt-backup'), '{彻底损坏')
  assert.ok(out2.report.warnings.some(w => w.includes('无法解析') && w.includes('无法抢救')))
  assert.equal(JSON.parse(out2.restored['ai-home.memoryCore.assistant-a']).records.length, 1, '恢复本身是修复手段照常落')
  // 只有墓碑/禁用、缺 records/fields 不算损坏也不丢（merge 与 replace）
  for (const replace of [false, true]) {
    const storage3 = fakeStorage({
      'ai-home.memoryCore.assistant-a': JSON.stringify({ tombstones: [{ legacyId: 'dead9' }], rejected: ['fpX'] }),
      'ai-home.identityCard': JSON.stringify({ bannedCallNames: ['先生'] }),
    })
    const out3 = transformLegacyRestore(storage3, {
      'ai-home.memoryCore.assistant-a': coreJson([
        { id: 'z1', legacyId: 'dead9', text: '已销毁事九', state: 'current', level: 'L1', chain: [] },
        { id: 'z2', text: '保留事九', state: 'current', level: 'L1', chain: [] }]),
      'ai-home.identityCard': JSON.stringify({ fields: { callName: '先生' }, bannedCallNames: [], history: [], proposals: [] }),
    }, { replace })
    assert.deepEqual(JSON.parse(out3.restored['ai-home.memoryCore.assistant-a']).records.map(r => r.text),
      ['保留事九'], '缺records的墓碑不丢 replace=' + replace)
    assert.equal(JSON.parse(out3.restored['ai-home.identityCard']).fields.callName, '', '缺fields的禁用不丢')
    assert.deepEqual(out3.report.warnings, [], '缺字段不误报损坏')
  }
})

test('P1-5b replace保当前独有人core墓碑/rejected/禁用壳', () => {
  const storage = fakeStorage({
    'ai-home.memoryCore.assistant-a': coreJson([{ id: 'a1', text: '甲当前事', state: 'current', level: 'L1', chain: [] }]),
    // 独有人：恢复包里没有，只有当前本机有，含墓碑+rejected
    'ai-home.memoryCore.assistant-removed': coreJson(
      [{ id: 'r1', text: '已移除者当前事', state: 'current', level: 'L1', chain: [] }],
      { tombstones: [{ legacyId: 'gone1', norm: '已销毁独有事' }], rejected: ['fpRejected'] }),
    // 独有人只有记录无墓碑：replace 正常删，不留壳
    'ai-home.memoryCore.assistant-plain': coreJson([{ id: 'p1', text: '普通独有事', state: 'current', level: 'L1', chain: [] }]),
    'ai-home.identityCard': JSON.stringify({ fields: { callName: '当前称呼' }, bannedCallNames: ['先生'], history: [], proposals: [] }),
  })
  const { restored } = transformLegacyRestore(storage, {
    'ai-home.memoryCore.assistant-a': coreJson([{ id: 'a0', text: '那一天甲事', state: 'current', level: 'L1', chain: [] }]),
    'ai-home.local.state': JSON.stringify({ version: 1 }),
  }, { replace: true })
  const shell = JSON.parse(restored['ai-home.memoryCore.assistant-removed'])
  assert.deepEqual(shell.records, [], '独有人记录随replace删')
  assert.ok(shell.tombstones.some(t => t.legacyId === 'gone1'), '独有人墓碑保留不随删键丢')
  assert.ok(shell.rejected.includes('fpRejected'), '独有人rejected保留')
  assert.equal(restored['ai-home.memoryCore.assistant-plain'], undefined, '无墓碑独有人不留空壳')
  const card = JSON.parse(restored['ai-home.identityCard'])
  assert.ok(card.bannedCallNames.includes('先生'), 'replace保禁用称呼')
  assert.notEqual(card.fields.callName, '当前称呼', '当前称呼不并入replace')
})
