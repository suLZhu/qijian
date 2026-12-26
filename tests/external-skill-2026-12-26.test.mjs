import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import {
  buildSkillsInjection, normalizeSkills, parseSkillMarkdown,
  runSkillTool, skillToolSchemas, SKILL_BUDGET_CHARS,
  migrateWorldbookSupplement, chunkSupplementText,
} from '../src/skills.mjs'
import { buildCapabilities } from '../src/capabilities.mjs'
import { createChatToolMountPlan } from '../src/chatToolMountPlan.mjs'
import { worldEntryMatches } from '../src/worldbookMatch.mjs'
import { triggeredWorldBySlot } from '../src/contextAssembly.mjs'
import { runWorldbookTool } from '../src/worldbookTools.mjs'

const travel = {
  id: 's-travel', name: '旅行整理', description: '把行程整理成清单',
  triggers: ['旅行', '行程'], instructions: '第一步收集截图，第二步按天分组，第三步标出要订票的。',
  enabled: true,
}
const legacy = { id: 's-old', name: '旧技能', description: '', instructions: '旧版正文，没有触发词字段。', enabled: true }

test('假技能闲聊不加载全文，只露目录（名字+一句话+触发词）', () => {
  const { catalog, loadedBlock, loaded } = buildSkillsInjection([travel], { text: '今天好累，想早点睡' })
  assert.match(catalog, /旅行整理/)
  assert.match(catalog, /把行程整理成清单/)
  assert.match(catalog, /触发：旅行、行程/)
  assert.doesNotMatch(catalog, /第一步收集截图/)
  assert.equal(loadedBlock, '')
  assert.deepEqual(loaded, [])
})

test('相关文本命中触发词才加载全文；旧数据无 triggers 兼容', () => {
  const hit = buildSkillsInjection([travel, legacy], { text: '帮我整理一下这次旅行' })
  assert.match(hit.loadedBlock, /第一步收集截图/)
  assert.deepEqual(hit.loaded, ['旅行整理'])
  assert.doesNotMatch(hit.loadedBlock, /旧版正文/)
  // 旧技能没触发词：提到技能名才命中，闲聊不命中
  assert.equal(buildSkillsInjection([legacy],{text:'随便聊聊'}).loaded.length, 0)
  assert.equal(buildSkillsInjection([legacy],{text:'用一下旧技能'}).loaded.length, 1)
  assert.deepEqual(normalizeSkills([legacy])[0].triggers, [])
  assert.deepEqual(normalizeSkills([{ ...legacy, keywords: '甲,乙' }])[0].triggers, ['甲', '乙'])
  // 停用不进目录也不加载
  const off = buildSkillsInjection([{ ...travel, enabled: false }], { text: '旅行' })
  assert.equal(off.catalog, '')
  assert.equal(off.loadedBlock, '')
})

test('预算统一 6000：超了明示哪条没加载，不静默', () => {
  assert.equal(SKILL_BUDGET_CHARS, 6000)
  const big = { ...travel, id: 's-big', name: '大技能', triggers: ['大'], instructions: '字'.repeat(7000) }
  const small = { ...travel, id: 's-small', name: '小技能', triggers: ['大'], instructions: '小步骤。' }
  const { catalog, loadedBlock, loaded, omitted } = buildSkillsInjection([big, small], { text: '大' })
  assert.ok(catalog.length + loadedBlock.length <= 6000 + 200, '目录+全文应在统一预算量级内')
  assert.deepEqual(loaded, ['小技能'])
  assert.ok(omitted.includes('大技能'))
  assert.match(loadedBlock, /没加载全文.*大技能/)
  assert.match(loadedBlock, /skill_read/)
})

test('助手自建技能工具逻辑：空库建第一条→命中→改→启停→取全文', () => {
  let skills = []
  const empty = runSkillTool('skill_list', {}, { skills })
  assert.equal(empty.result.total, 0)
  assert.match(empty.result.note, /skill_create/)
  const created = runSkillTool('skill_create', {
    name: '论坛巡逻', description: '逛论坛回来汇报', triggers: ['论坛', '巡逻'],
    instructions: '先看热帖，再挑两条回复，最后回来汇报。',
  }, { skills })
  skills = created.skills
  assert.equal(skills.length, 1)
  assert.throws(() => runSkillTool('skill_create', { name: '论坛巡逻', instructions: 'x' }, { skills }), /同名/)
  // 建完立刻能触发
  assert.match(buildSkillsInjection(skills, { text: '去论坛看看' }).loadedBlock, /先看热帖/)
  assert.equal(buildSkillsInjection(skills, { text: '晚安' }).loadedBlock, '')
  // 改触发词 + 取全文
  skills = runSkillTool('skill_update', { name: '论坛巡逻', triggers: ['花园'] }, { skills }).skills
  assert.equal(buildSkillsInjection(skills, { text: '去论坛看看' }).loadedBlock, '')
  assert.match(buildSkillsInjection(skills, { text: '去花园看看' }).loadedBlock, /先看热帖/)
  const read = runSkillTool('skill_read', { name: '论坛巡逻' }, { skills })
  assert.match(read.result.skill.instructions, /回来汇报/)
  // 停用后不进目录，启用恢复
  skills = runSkillTool('skill_set_enabled', { name: '论坛巡逻', enabled: false }, { skills }).skills
  assert.equal(buildSkillsInjection(skills, { text: '花园' }).catalog, '')
  skills = runSkillTool('skill_set_enabled', { name: '论坛巡逻', enabled: true }, { skills }).skills
  assert.match(buildSkillsInjection(skills, { text: '花园' }).loadedBlock, /先看热帖/)
  assert.throws(() => runSkillTool('skill_read', { name: '不存在' }, { skills }), /找不到技能/)
  // 工具 schema 五件齐
  assert.deepEqual(skillToolSchemas().map(t => t.function.name),
    ['skill_list', 'skill_read', 'skill_create', 'skill_update', 'skill_set_enabled'])
})

test('SKILL.md frontmatter 带 triggers', () => {
  const p = parseSkillMarkdown('---\nname: 旅行整理\ndescription: 清单\ntriggers: 旅行, 行程\n---\n步骤一')
  assert.deepEqual(p.triggers, ['旅行', '行程'])
})

test('群聊目录：能力清单群聊含技能/世界书/语音生图，intro 不再说用不了', () => {
  const tools = ['skill_list', 'skill_read', 'skill_create', 'skill_update', 'skill_set_enabled',
    'worldbook_list', 'worldbook_read', 'worldbook_create', 'chat_send_voice', 'chat_send_image', 'web_search']
  const group = buildCapabilities({ toolNames: tools, submittedNames: tools, scene: 'group' })
  const ids = group.categories.map(r => r.id)
  for (const id of ['skill', 'worldbook', 'voice-image']) assert.ok(ids.includes(id), '群聊缺 ' + id)
  assert.ok(!ids.includes('call'), '通话类不进群聊清单')
  assert.match(group.intro, /不要再说群里发不了语音\/图、用不了世界书\/技能/)
  assert.doesNotMatch(group.intro, /没列出的（工作流、世界书、语音/)
  const skillRow = group.categories.find(r => r.id === 'skill')
  assert.ok(skillRow.tools.every(t => t.available && t.submitted))
})

test('能力清单补类：通话/SKILL/Notion/Gmail 按真实挂载标注', () => {
  const none = buildCapabilities({ toolNames: [] })
  for (const id of ['call', 'skill', 'notion', 'gmail']) {
    const row = none.categories.find(r => r.id === id)
    assert.ok(row, '缺类别 ' + id)
    assert.ok(row.tryIt)
  }
  assert.match(none.categories.find(r => r.id === 'call').what, /来电开关/)
  assert.match(none.categories.find(r => r.id === 'notion').what, /绑定/)
  assert.ok(none.categories.find(r => r.id === 'notion').tools.every(t => !t.available))
  const bound = buildCapabilities({ toolNames: ['mcp_abcd1234_notion-search', 'mcp_efgh5678_search_threads', 'skill_list'] })
  assert.equal(bound.categories.find(r => r.id === 'notion').tools[0].available, true)
  assert.equal(bound.categories.find(r => r.id === 'gmail').tools[0].available, true)
  assert.equal(bound.categories.find(r => r.id === 'skill').tools[0].available, true)
})

test('mount plan skill 分组：说技能/lookup 查技能都挂上', () => {
  const def = name => ({ type: 'function', function: { name, description: name, parameters: { type: 'object' } } })
  const names = ['qijian_capabilities', 'skill_list', 'skill_read', 'skill_create', 'skill_update', 'skill_set_enabled', 'web_search']
  const byIntent = createChatToolMountPlan(names.map(def), { text: '看看我的技能' })
  assert.ok(byIntent.schemas(false).some(t => t.function.name === 'skill_list'))
  const plan = createChatToolMountPlan(names.map(def), { text: '晚安' })
  const found = plan.lookup('技能')
  assert.ok(found.loaded.some(row => row.name === 'skill_create' && row.category === 'skill'), JSON.stringify(found))
})

test('旧世界书补充迁移不丢、幂等、长文切块', () => {
  const long = Array.from({ length: 30 }, (_, i) => '第' + (i + 1) + '段设定：' + '雾潮灯塔。'.repeat(20)).join('\n\n')
  const supplement = { 'assistant-a': long, 'assistant-b': '乙的补充：说话轻一点。', 'assistant-c': '' }
  const first = migrateWorldbookSupplement(supplement, [])
  assert.deepEqual(first.migrated.sort(), ['assistant-a', 'assistant-b'])
  assert.equal(first.supplement['assistant-a'], '')
  assert.equal(first.supplement['assistant-b'], '')
  const aEntries = first.entries.filter(e => e.boundCharacters.includes('assistant-a'))
  assert.ok(aEntries.length > 1, '长补充应切块')
  assert.ok(aEntries.every(e => e.always && e.enabled && e.content.length <= 1600))
  // 内容不丢：拼回与原文同段落集
  assert.equal(aEntries.map(e => e.content).join('\n\n'), long)
  assert.equal(chunkSupplementText(long).join('\n\n'), long)
  // 幂等：补充从老备份回来、条目已在，不重复建
  const again = migrateWorldbookSupplement(supplement, first.entries)
  assert.equal(again.entries.length, first.entries.length)
  assert.equal(again.supplement['assistant-a'], '')
  // 条目被改过 + 旧补充回来：不覆盖，原文保留 pending
  const edited = first.entries.map(e => e.id === 'wb-supplement-assistant-b-1'
    ? { ...e, content: '我改过的版本' } : e)
  const conflict = migrateWorldbookSupplement({ 'assistant-b': '乙的补充：说话轻一点。' }, edited)
  assert.deepEqual(conflict.pending, ['assistant-b'])
  assert.equal(conflict.supplement['assistant-b'], '乙的补充：说话轻一点。')
  assert.equal(conflict.entries.find(e => e.id === 'wb-supplement-assistant-b-1').content, '我改过的版本')
})

test('自主世界书扫任务文本 + 缺 target 存量条目命中注入', () => {
  const forum = { id: 'wb1', title: '论坛习惯', keywords: '论坛', content: '逛论坛先看热帖', enabled: true, boundCharacters: ['a'] }
  // 无 target/position 的存量条目：关键词命中后进 systemTail，不再蒸发
  assert.equal(worldEntryMatches(forum, '去论坛逛逛', []), true)
  const slots = triggeredWorldBySlot([forum])
  assert.equal(slots.systemTail.length, 1)
  assert.equal(slots.systemTail[0].target, 'system')
  const depthEntry = { ...forum, id: 'wb2', position: 'depth', depth: 2 }
  assert.equal(triggeredWorldBySlot([depthEntry]).depth[0].target, 'system')
  // App 自主回合把任务文本传给世界书扫描，不再传空串
  const app = readFileSync(new URL('../src/App.tsx', import.meta.url), 'utf8')
  assert.doesNotMatch(app, /worldEntryMatches\(entry,options\.agent\?'':text/)
  assert.match(app, /worldEntryMatches\(entry,agentTaskText,worldHistory\)/)
  // 群聊注入世界书+技能目录+世界书/技能工具
  assert.match(app, /circleSkills=buildSkillsInjection/)
  assert.match(app, /\.\.\.worldbookToolSchemas\(\),\.\.\.skillToolSchemas\(\)/)
  // 旧补充注入轨已删
  assert.doesNotMatch(app, /【世界书补充】/)
  assert.doesNotMatch(app, /enabledSkillsBlock/)
})

test('世界书死字段清理：新建不生成、更新摘掉、存量照常命中', () => {
  const created = runWorldbookTool('worldbook_create',
    { title: '新条目', content: '内容', keywords: '雾潮' }, { entries: [], person: 'a' })
  const entry = created.entries[0]
  for (const field of ['sticky', 'cooldown', 'delay', 'scanDepth', 'locked', 'aiAccess'])
    assert.ok(!(field in entry), '新条目不应带死字段 ' + field)
  const legacyEntry = { ...entry, id: 'wb-legacy', sticky: 9, cooldown: 9, delay: 9, locked: true, aiAccess: 'off', scanDepth: 2 }
  assert.equal(worldEntryMatches(legacyEntry, '雾潮来了', []), true)
  const updated = runWorldbookTool('worldbook_update',
    { id: 'wb-legacy', appendText: '补一句' }, { entries: [legacyEntry], person: 'a' })
  const next = updated.entries[0]
  for (const field of ['sticky', 'cooldown', 'delay', 'locked', 'aiAccess'])
    assert.ok(!(field in next), '更新后应摘掉死字段 ' + field)
  assert.equal(next.scanDepth, 2, 'scanDepth 存量值保留兼容')
})
