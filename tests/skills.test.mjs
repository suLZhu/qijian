import test from 'node:test'
import assert from 'node:assert/strict'
import { normalizeSkills, parseSkillMarkdown, buildSkillsInjection } from '../src/skills.mjs'

test('SKILL.md：解析 frontmatter 名称与描述', () => {
  const p = parseSkillMarkdown('---\nname: 旅行整理\ndescription: 把行程整理成清单\n---\n第一步：收集截图\n第二步：按天分组')
  assert.equal(p.name, '旅行整理')
  assert.equal(p.description, '把行程整理成清单')
  assert.match(p.instructions, /第一步/)
})

test('SKILL.md：没有 frontmatter 时正文即工作流', () => {
  const p = parseSkillMarkdown('直接写步骤\n- 一\n- 二')
  assert.equal(p.name, '')
  assert.equal(p.instructions, '直接写步骤\n- 一\n- 二')
})

test('技能归一化：缺名称或正文的条目被丢弃', () => {
  const list = normalizeSkills([{ name: '', instructions: 'x' }, { name: 'A', instructions: 'do' }, null])
  assert.equal(list.length, 1)
  assert.equal(list[0].name, 'A')
})

test('只注入已启用技能目录，命中才加载全文，超预算明示省略', () => {
  assert.equal(buildSkillsInjection([{ name: 'A', instructions: 'x', enabled: false }], { text: 'A' }).catalog, '')
  const idle = buildSkillsInjection(
    [{ name: 'A', instructions: 'do A', triggers: ['甲'], enabled: true },
     { name: 'B', instructions: 'do B', triggers: ['乙'], enabled: true }], { text: '闲聊' })
  assert.match(idle.catalog, /技能目录/)
  assert.match(idle.catalog, /- A/)
  assert.equal(idle.loadedBlock, '')
  const hit = buildSkillsInjection(
    [{ name: 'A', instructions: 'do A', triggers: ['甲'], enabled: true },
     { name: 'B', instructions: 'do B', triggers: ['乙'], enabled: true }], { text: '甲和乙' })
  assert.match(hit.loadedBlock, /### 技能：A/)
  assert.match(hit.loadedBlock, /do B/)
  const truncated = buildSkillsInjection(
    [{ name: 'A', instructions: 'x'.repeat(200), triggers: ['甲'], enabled: true }], { text: '甲', budget: 60 })
  assert.match(truncated.loadedBlock, /没加载全文/)
})
