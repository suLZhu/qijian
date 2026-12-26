import { readStoredJsonGuarded } from './corruptBackup.mjs'
import {centralSet} from './centralWriteGate.mjs'
// SKILL（真技能，顾惟 2026-12-26 定：留下做好，空也要真能用，
// 不并进世界书）：按助手保存。平时只注入目录（名字+一句话+触发词），
// 相关文本命中触发词、或助手用 skill_read 主动取，才加载全文；
// 闲聊不背全文。目录+全文共用一个预算，超了明示哪条没加载。
// 纯函数、可单测；存储键与旧版一致（ai-home.skills.<person>）。
export const SKILLS_KEY_PREFIX = 'ai-home.skills.'
export const SKILL_BUDGET_CHARS = 6000

const clip = (s, n) => { const t = String(s ?? ''); return t.length > n ? t.slice(0, n) : t }

// 触发词：新字段 triggers（数组或逗号分隔串）；旧数据没有该字段，
// 也兼容 trigger/keywords 两种旧写法，归一化成数组存回。
export function normalizeTriggers(raw) {
  const list = Array.isArray(raw) ? raw : String(raw ?? '').split(/[,，、\n]/)
  const seen = new Set()
  const out = []
  for (const item of list) {
    const word = String(item ?? '').trim().slice(0, 60)
    if (!word || seen.has(word.toLowerCase())) continue
    seen.add(word.toLowerCase())
    out.push(word)
    if (out.length >= 20) break
  }
  return out
}

export function normalizeSkill(raw) {
  const x = raw && typeof raw === 'object' ? raw : {}
  return {
    id: String(x.id || ''),
    name: String(x.name || '').trim().slice(0, 100),
    description: String(x.description || '').trim().slice(0, 300),
    instructions: String(x.instructions || '').trim().slice(0, 20000),
    triggers: normalizeTriggers(x.triggers ?? x.trigger ?? x.keywords),
    enabled: x.enabled !== false,
    updatedAt: String(x.updatedAt || ''),
  }
}

export function normalizeSkills(list) {
  return (Array.isArray(list) ? list : []).map(normalizeSkill).filter((s) => s.name && s.instructions)
}

// 形状校验（rescan P1-1）：存成对象/标量算损坏，原文保留，不再
// normalize 回空后被首写抹掉。
export const validSkillsShape = value => Array.isArray(value)
export function loadSkills(person, storage) {
  const store = storage || (typeof localStorage !== 'undefined' ? localStorage : null)
  if (!store) return []
  return normalizeSkills(readStoredJsonGuarded(store, SKILLS_KEY_PREFIX + person, [], validSkillsShape).value)
}

export function saveSkills(person, list, storage) {
  const store = storage || (typeof localStorage !== 'undefined' ? localStorage : null)
  const normalized = normalizeSkills(list)
  // 假成功改抛错（rescan P1-3/4）：journal 禁写、损坏空写回被拦、
  // 配额写失败都明示，调用方不再以为已保存。
  if (!store) throw new Error('本地存储不可用，技能未保存')
  centralSet(store,SKILLS_KEY_PREFIX + person, JSON.stringify(normalized),{validate:validSkillsShape})
  return normalized
}

// 解析 SKILL.md：支持 YAML frontmatter（name/description/triggers），
// 其余作为工作流正文。
export function parseSkillMarkdown(text) {
  const raw = String(text || '').replace(/\r\n/g, '\n')
  const m = raw.match(/^---\n([\s\S]*?)\n---\n?([\s\S]*)$/)
  let name = ''
  let description = ''
  let triggers = []
  let body = raw
  if (m) {
    for (const line of m[1].split('\n')) {
      const kv = line.match(/^(\w+):\s*(.*)$/)
      if (!kv) continue
      const key = kv[1].toLowerCase()
      const value = kv[2].replace(/^['"]|['"]$/g, '').trim()
      if (key === 'name') name = value
      if (key === 'description') description = value
      if (key === 'triggers' || key === 'trigger' || key === 'keywords')
        triggers = normalizeTriggers(value.replace(/^\[|\]$/g, ''))
    }
    body = m[2]
  }
  return { name, description, triggers, instructions: body.trim() }
}

// 命中判断：触发词出现在相关文本里（不分大小写）；没设触发词的
// 旧技能退到「文本里提到技能名」才命中，其余靠助手看目录主动取。
export function skillMatchesText(skill, text) {
  const hay = String(text || '').toLowerCase()
  if (!hay.trim()) return false
  const words = skill.triggers?.length ? skill.triggers : [skill.name]
  return words.some(w => w && hay.includes(String(w).toLowerCase()))
}
export function matchedSkills(list, text) {
  return normalizeSkills(list).filter(s => s.enabled && skillMatchesText(s, text))
}

const catalogLine = s => '- ' + s.name + (s.id ? '（id:' + s.id + '）' : '')
  + '：' + (s.description || '（无简介）')
  + '｜触发：' + (s.triggers.length ? s.triggers.join('、') : '说到「' + s.name + '」或你判断相关时用 skill_read 取全文')

// 技能注入组装：目录（常驻 system）+ 命中全文（动态尾部），
// 两部分合计不超 budget（默认统一 6000）。超了明示哪条没加载、
// 怎么取，不静默省略；单条全文本身超预算也明示并指 skill_read。
export function buildSkillsInjection(list, { text = '', budget = SKILL_BUDGET_CHARS, toolsAvailable = true } = {}) {
  const enabled = normalizeSkills(list).filter(s => s.enabled)
  if (!enabled.length) return { catalog: '', loadedBlock: '', loaded: [], omitted: [] }
  const head = '【技能目录】你有以下技能（SKILL）。平时只看目录；话题命中触发词时全文会自动加载，'
    + (toolsAvailable
      ? '没命中但你判断相关时用 skill_read 按 id/名字取全文（长文按 offset 分页续读，未读不得声称已执行）再照着做，不相关不要硬套。'
        + '技能可以自己建/改/启停（skill_create/skill_update/skill_set_enabled），不用先问。'
      : '本轮没有技能工具，没自动加载的全文取不到，不要假装看过；不相关不要硬套。')
  let catalog = head
  const catalogOmitted = []
  for (const s of enabled) {
    const line = '\n' + catalogLine(s)
    if (catalog.length + line.length > budget) { catalogOmitted.push(s.name); continue }
    catalog += line
  }
  if (catalogOmitted.length) {
    const note = '\n（目录超长，以下技能没列进目录，可用 skill_list 查看：' + catalogOmitted.join('、') + '）'
    if (catalog.length + note.length <= budget) catalog += note
  }
  let remaining = budget - catalog.length
  const loaded = []
  const omitted = [...catalogOmitted]
  const hitOmitted = []
  const parts = []
  for (const s of enabled.filter(s => skillMatchesText(s, text))) {
    const part = '### 技能：' + s.name + '\n' + s.instructions
    const cost = part.length + (parts.length ? 2 : 0)
    if (cost > remaining) { if (!omitted.includes(s.name)) omitted.push(s.name); hitOmitted.push(s.name); continue }
    parts.push(part)
    loaded.push(s.name)
    remaining -= cost
  }
  let loadedBlock = parts.length ? '【已加载技能全文】本轮话题命中，按技能步骤执行：\n\n' + parts.join('\n\n') : ''
  if (hitOmitted.length) {
    const note = '（以下命中的技能因长度预算本轮没加载全文，' + (toolsAvailable ? '需要时用 skill_read 取：' : '本轮也取不到全文：') + hitOmitted.join('、') + '）'
    loadedBlock = loadedBlock ? loadedBlock + '\n\n' + note : '【技能】' + note
  }
  return { catalog, loadedBlock, loaded, omitted }
}


// 目录-only 注入（与 buildSkillsInjection.catalog 同源口径的简版：
// 只露名字/简介/触发词，不把正文常驻；长技能不挡后面的技能）。
export function enabledSkillsBlock(list, budget = SKILL_BUDGET_CHARS) {
  const enabled = normalizeSkills(list).filter(s => s.enabled)
  if (!enabled.length) return ''
  const head = '【已启用技能目录】话题命中触发词时全文自动加载；没命中但相关时用 skill_read 读取技能正文（长文按 offset 分页），未读不得声称已执行。'
  let body = head
  for (const skill of enabled) {
    const row = '\n- ' + (skill.id ? '[' + skill.id + '] ' : '') + skill.name
      + (skill.description ? '：' + skill.description : '')
      + (skill.triggers.length ? '｜触发：' + skill.triggers.join('、') : '')
    if (body.length + row.length <= budget) body += row
  }
  return body + '\n目录按预算展示；可用 skill_read 不传名称分页查看启用技能完整列表。'
}
export const SKILL_READ_TOOL = 'skill_read'
export function skillReadSchema() {
  return { type: 'function', function: { name: SKILL_READ_TOOL, description: '读取当前助手已启用的 SKILL 技能正文，按名称或 ID 精确匹配，不填列出启用目录。长文按 offset 分页继续读，未读不得声称已执行。', parameters: { type: 'object', properties: { name: { type: 'string' }, id: { type: 'string' }, offset: { type: 'integer', minimum: 0 } }, additionalProperties: false } } }
}
// 分页读已启用技能：不填 id/name 列启用目录（每页 10 条，offset 续页）；
// 填了按 id/名字精确取正文一页（≤2200 字且整包 ≤3500），nextOffset/hasMore 续读。
export function readEnabledSkill(list, args = {}) {
  const enabled = normalizeSkills(list).filter(s => s.enabled)
  const offset = Math.max(0, Math.floor(Number(args.offset) || 0))
  if (!args.id && !args.name) {
    const rows = enabled.slice(offset, offset + 10).map(({ id, name, description, triggers }) => ({ id, name, description: description.slice(0, 150), triggers }))
    return { ok: true, skills: rows, nextOffset: offset + rows.length, hasMore: offset + rows.length < enabled.length }
  }
  const matches = enabled.filter(s => args.id ? s.id === args.id : s.name === args.name)
  if (matches.length !== 1) return { ok: false, error: matches.length ? '技能名称不唯一，请用 ID' : '没有找到已启用的技能' }
  const row = matches[0]
  let content = row.instructions.slice(offset, offset + 2200)
  const result = () => ({ ok: true, id: row.id, name: row.name, description: row.description, triggers: row.triggers, enabled: true, instructions: content, offset, nextOffset: offset + content.length, hasMore: offset + content.length < row.instructions.length })
  while (content.length > 1 && JSON.stringify(result()).length > 3500) content = content.slice(0, Math.floor(content.length / 2))
  return result()
}

// ── 助手 SKILL 工具（与世界书工具同形：纯逻辑，调用方落盘）──
export const SKILL_TOOL_NAMES = ['skill_list', 'skill_read', 'skill_create', 'skill_update', 'skill_set_enabled']

const publicSkill = (s, { full = false } = {}) => ({
  id: s.id, name: s.name, description: s.description, triggers: s.triggers,
  enabled: s.enabled, updatedAt: s.updatedAt, instructionsChars: s.instructions.length,
  ...(full ? { instructions: s.instructions } : { instructionsPreview: clip(s.instructions, 160) }),
})

function findSkill(skills, args) {
  const id = String(args?.id || '').trim()
  const name = String(args?.name || '').trim()
  const found = (id && skills.find(s => s.id === id))
    || (name && skills.find(s => s.name === name))
    || (name && skills.find(s => s.name.toLowerCase() === name.toLowerCase()))
  if (!found) throw Error('找不到技能' + (id || name ? '「' + clip(id || name, 60) + '」' : '') + '，先 skill_list 看有哪些')
  return found
}

// 返回 {skills: nextList|null, result}；null 表示只读。
export function runSkillTool(name, args = {}, { skills = [] } = {}) {
  const list = normalizeSkills(skills)
  switch (name) {
    case 'skill_list': {
      const query = String(args.query || '').trim().toLowerCase()
      const items = list.filter(s => !query
        || (s.name + ' ' + s.description + ' ' + s.triggers.join(' ')).toLowerCase().includes(query))
      return { skills: null, result: { ok: true, total: items.length,
        items: items.map(s => publicSkill(s)),
        note: list.length ? '目录平时只露名字/简介/触发词；取全文用 skill_read。' : '还没有技能，可以用 skill_create 建第一条（名字+一句话简介+触发词+步骤全文）。' } }
    }
    case 'skill_read': {
      // 不填 id/name：列启用目录（分页）；填了取正文一页，长文 offset 续读。
      if (!args.id && !args.name) return { skills: null, result: readEnabledSkill(list, args) }
      const skill = findSkill(list, args)
      const offset = Math.max(0, Math.floor(Number(args.offset) || 0))
      let content = skill.instructions.slice(offset, offset + 2200)
      const page = () => ({ ok: true, id: skill.id, name: skill.name, enabled: skill.enabled,
        instructions: content, offset, nextOffset: offset + content.length,
        hasMore: offset + content.length < skill.instructions.length,
        skill: { ...publicSkill(skill), instructions: content } })
      while (content.length > 1 && JSON.stringify(page()).length > 3500) content = content.slice(0, Math.floor(content.length / 2))
      return { skills: null, result: { ...page(),
        ...(skill.enabled ? {} : { note: '这条技能已停用，不会自动触发；全文照样给你看，要用先 skill_set_enabled 启用。' }),
        ...(skill.instructions.length > SKILL_BUDGET_CHARS
          ? { budgetNote: '全文 ' + skill.instructions.length + ' 字，超过注入预算 ' + SKILL_BUDGET_CHARS + '，命中时不会自动加载、会明示没加载；用 offset 分页读完，建议拆短或拆成两条。' } : {}) } }
    }
    case 'skill_create': {
      const skillName = String(args.name || '').trim().slice(0, 100)
      const instructions = String(args.instructions || '').trim().slice(0, 20000)
      if (!skillName || !instructions) throw Error('新建技能需要 name 和 instructions（步骤全文）')
      if (list.some(s => s.name.toLowerCase() === skillName.toLowerCase()))
        throw Error('已有同名技能「' + skillName + '」，改它用 skill_update，不要建重复的')
      const skill = normalizeSkill({
        id: globalThis.crypto?.randomUUID ? globalThis.crypto.randomUUID() : 'skill-' + Date.now().toString(36),
        name: skillName, description: args.description, instructions,
        triggers: args.triggers, enabled: args.enabled !== false,
        updatedAt: new Date().toISOString(),
      })
      return { skills: [skill, ...list], result: { ok: true, skill: publicSkill(skill, { full: true }),
        effective: '已保存，下一轮起进技能目录；话题命中触发词自动加载全文'
          + (skill.triggers.length ? '' : '。没设触发词：只有说到技能名才自动加载，建议补 triggers') } }
    }
    case 'skill_update': {
      const skill = findSkill(list, args)
      const next = { ...skill }
      if (typeof args.newName === 'string' && args.newName.trim()) {
        const renamed = args.newName.trim().slice(0, 100)
        if (list.some(s => s.id !== skill.id && s.name.toLowerCase() === renamed.toLowerCase()))
          throw Error('已有同名技能「' + renamed + '」，不能改成这个名字')
        next.name = renamed
      }
      if (typeof args.description === 'string') next.description = args.description.trim().slice(0, 300)
      if (typeof args.instructions === 'string' && args.instructions.trim())
        next.instructions = args.instructions.trim().slice(0, 20000)
      if (args.triggers !== undefined) next.triggers = normalizeTriggers(args.triggers)
      if (typeof args.enabled === 'boolean') next.enabled = args.enabled
      next.updatedAt = new Date().toISOString()
      const normalized = normalizeSkill(next)
      return { skills: list.map(s => s.id === skill.id ? normalized : s),
        result: { ok: true, skill: publicSkill(normalized, { full: true }), effective: '已保存，下一轮生效' } }
    }
    case 'skill_set_enabled': {
      const skill = findSkill(list, args)
      if (typeof args.enabled !== 'boolean') throw Error('skill_set_enabled 需要 enabled=true/false')
      const next = { ...skill, enabled: args.enabled, updatedAt: new Date().toISOString() }
      return { skills: list.map(s => s.id === skill.id ? next : s),
        result: { ok: true, skill: publicSkill(next),
          note: args.enabled ? '已启用，下一轮起进目录、命中触发词加载全文' : '已停用，不再进目录也不自动触发；全文保留，skill_read 仍可取' } }
    }
    default:
      throw Error('未知技能工具 ' + name)
  }
}

export const SKILL_TOOL_DEFS = [
  { name: 'skill_list', description: '列出你自己的技能（SKILL）：名字/一句话简介/触发词/启停。平时目录只露这些，全文按需取。',
    properties: { query: { type: 'string', description: '可选关键词过滤' } } },
  { name: 'skill_read', description: '取一条技能的全文（按 id 或名字；不填列启用目录）。话题相关但没自动加载时自己取，长文按 offset 分页续读，未读不得声称已执行，取了就按里面的步骤做。',
    properties: { id: { type: 'string' }, name: { type: 'string' }, offset: { type: 'integer', minimum: 0, description: '长文分页续读起点，用上次返回的 nextOffset' } } },
  { name: 'skill_create', description: '给自己新建一条技能：反复要用的做事方法写成技能（名字+一句话简介+触发词+步骤全文），以后话题命中触发词自动加载全文。默认可用、不用先问；只属于你自己。',
    properties: { name: { type: 'string' }, description: { type: 'string', description: '一句话简介，进目录' },
      triggers: { type: 'array', items: { type: 'string' }, description: '触发词数组，话题里出现就自动加载全文' },
      instructions: { type: 'string', description: '步骤全文（触发条件/步骤/限制/输出格式），建议 6000 字内' },
      enabled: { type: 'boolean' } },
    required: ['name', 'instructions'] },
  { name: 'skill_update', description: '改你自己的一条技能（简介/触发词/全文/改名/启停），只传要改的字段。',
    properties: { id: { type: 'string' }, name: { type: 'string', description: '定位用：现有名字' },
      newName: { type: 'string' }, description: { type: 'string' },
      triggers: { type: 'array', items: { type: 'string' } },
      instructions: { type: 'string' }, enabled: { type: 'boolean' } } },
  { name: 'skill_set_enabled', description: '启用/停用一条技能。停用后不进目录、不自动触发，全文保留可恢复。',
    properties: { id: { type: 'string' }, name: { type: 'string' }, enabled: { type: 'boolean' } },
    required: ['enabled'] },
]
export const skillToolSchemas = () => SKILL_TOOL_DEFS.map(def => ({
  type: 'function',
  function: { name: def.name, description: def.description,
    parameters: { type: 'object', properties: def.properties, required: def.required || [], additionalProperties: false } },
}))

// ── 旧「世界书补充」纯文本迁移 ──
// 旧轨：每位助手一段纯文本（ai-home.worldbook），每轮注入 8000 字、
// 没有编辑入口。迁移成世界书常驻条目（可在世界书页看/改/停用），
// 按段落切成 ≤1600 字的块（单条注入截 1800，不切会静默丢后半）。
// 确定性 id + 内容哈希：重复跑不重复建（幂等）；迁移后条目被改过、
// 旧补充又从老备份回来且内容不同时，不覆盖改过的条目，补充原文
// 保留待处理（pending），数据不丢。
export const SUPPLEMENT_ENTRY_PREFIX = 'wb-supplement-'
const SUPPLEMENT_CHUNK_CHARS = 1600

export function supplementHash(text) {
  let hash = 0x811c9dc5
  const value = String(text || '')
  for (let i = 0; i < value.length; i++) { hash ^= value.charCodeAt(i); hash = Math.imul(hash, 0x01000193) }
  return (hash >>> 0).toString(16).padStart(8, '0')
}

export function chunkSupplementText(text, limit = SUPPLEMENT_CHUNK_CHARS) {
  const paragraphs = String(text || '').split(/\n{2,}/).map(p => p.trim()).filter(Boolean)
  const chunks = []
  let current = ''
  const push = () => { if (current.trim()) chunks.push(current.trim()); current = '' }
  for (const paragraph of paragraphs.length ? paragraphs : [String(text || '').trim()].filter(Boolean)) {
    if (paragraph.length > limit) {
      push()
      for (let i = 0; i < paragraph.length; i += limit) chunks.push(paragraph.slice(i, i + limit))
      continue
    }
    if (current && current.length + 2 + paragraph.length > limit) push()
    current = current ? current + '\n\n' + paragraph : paragraph
  }
  push()
  return chunks
}

// supplement: {person: text}；entries: 现有世界书条目全量。
// 返回 {entries, supplement（迁移后剩余）, migrated:[person], pending:[person]}
export function migrateWorldbookSupplement(supplement, entries) {
  const remaining = { ...(supplement && typeof supplement === 'object' ? supplement : {}) }
  let next = Array.isArray(entries) ? [...entries] : []
  const migrated = []
  const pending = []
  for (const [person, rawText] of Object.entries(remaining)) {
    const text = String(rawText || '').trim()
    if (!text) continue
    const chunks = chunkSupplementText(text)
    const wanted = chunks.map((content, i) => ({
      id: SUPPLEMENT_ENTRY_PREFIX + person + '-' + (i + 1),
      title: '世界书补充（旧版迁移）' + (chunks.length > 1 ? ' ' + (i + 1) + '/' + chunks.length : ''),
      keywords: '', content, enabled: true, always: true,
      boundCharacters: [person], useRegex: false, caseSensitive: false,
      target: 'system', position: 'tail', depth: 4, priority: 0,
      category: '旧版迁移', aiManaged: false, version: 1,
      migratedFrom: 'worldbook-supplement', supplementHash: supplementHash(content),
      updatedAt: new Date().toISOString(),
    }))
    const existing = next.filter(e => String(e?.id || '').startsWith(SUPPLEMENT_ENTRY_PREFIX + person + '-'))
    const already = existing.length === wanted.length
      && wanted.every(w => existing.some(e => e.id === w.id && String(e.content || '') === w.content))
    if (already) { remaining[person] = ''; migrated.push(person); continue }
    const unedited = existing.every(e => e.supplementHash && supplementHash(e.content) === e.supplementHash)
    if (existing.length && !unedited) { pending.push(person); continue }
    next = [...wanted, ...next.filter(e => !existing.includes(e))]
    remaining[person] = ''
    migrated.push(person)
  }
  return { entries: next, supplement: remaining, migrated, pending }
}
