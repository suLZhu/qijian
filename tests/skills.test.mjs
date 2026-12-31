import test from 'node:test'
import assert from 'node:assert/strict'
import { normalizeSkills, parseSkillMarkdown, buildSkillsInjection, readEnabledSkill, runSkillTool } from '../src/skills.mjs'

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

test('启用技能只注入目录；长技能不挡短技能，正文分页可恢复',()=>{
  const list=[{id:'a',name:'长技能',instructions:'正文'.repeat(3100)},{id:'b',name:'短技能',instructions:'短正文'},{id:'c',name:'停用',instructions:'秘密',enabled:false}]
  const block=buildSkillsInjection(list,{budget:5000}).catalog
  assert.match(block,/长技能/)
  assert.match(block,/短技能/)
  assert.doesNotMatch(block,/短正文|正文正文|秘密/)
  assert.equal(buildSkillsInjection([list[2]]).catalog,'')
  let text='',offset=0
  do {
    const page=readEnabledSkill(list,{id:'a',offset})
    assert.equal(page.ok,true)
    assert.ok(page.nextOffset>offset)
    assert.ok(JSON.stringify(page).length<3501)
    text+=page.instructions;offset=page.nextOffset
    if(!page.hasMore)break
  }while(true)
  assert.equal(text,list[0].instructions)
  assert.equal(readEnabledSkill(list,{id:'b'}).instructions,'短正文')
  assert.equal(readEnabledSkill(list,{id:'c'}).ok,false)
  assert.equal(readEnabledSkill(list,{name:'短技能'}).instructions,'短正文')
})

test('合并口径：skill_read 主动取分页、目录分页、建改启停仍在', () => {
  const list = [{ id: 'a', name: '长技能', instructions: '文'.repeat(5000), triggers: ['长'] }]
  const page1 = runSkillTool('skill_read', { name: '长技能' }, { skills: list }).result
  assert.equal(page1.hasMore, true)
  const page2 = runSkillTool('skill_read', { name: '长技能', offset: page1.nextOffset }, { skills: list }).result
  assert.ok(page2.nextOffset > page1.nextOffset)
  const dir = runSkillTool('skill_read', {}, { skills: list }).result
  assert.equal(dir.skills[0].name, '长技能')
  assert.deepEqual(dir.skills[0].triggers, ['长'])
})
