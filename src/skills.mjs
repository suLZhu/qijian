import { readStoredJsonGuarded } from './corruptBackup.mjs'
import {centralSet} from './centralWriteGate.mjs'
// SKILL：按助手保存技能说明，启用后拼进 system 提示。
// 纯函数、可单测；存储键与旧版一致（ai-home.skills.<person>），向后兼容。
export const SKILLS_KEY_PREFIX = 'ai-home.skills.'
export const SKILL_BUDGET_CHARS = 6000

export function normalizeSkill(raw) {
  const x = raw && typeof raw === 'object' ? raw : {}
  return {
    id: String(x.id || ''),
    name: String(x.name || '').trim().slice(0, 100),
    description: String(x.description || '').trim().slice(0, 300),
    instructions: String(x.instructions || '').trim().slice(0, 20000),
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

// 解析 SKILL.md：支持 YAML frontmatter（name/description），其余作为工作流正文。
export function parseSkillMarkdown(text) {
  const raw = String(text || '').replace(/\r\n/g, '\n')
  const m = raw.match(/^---\n([\s\S]*?)\n---\n?([\s\S]*)$/)
  let name = ''
  let description = ''
  let body = raw
  if (m) {
    for (const line of m[1].split('\n')) {
      const kv = line.match(/^(\w+):\s*(.*)$/)
      if (!kv) continue
      const key = kv[1].toLowerCase()
      const value = kv[2].replace(/^['"]|['"]$/g, '').trim()
      if (key === 'name') name = value
      if (key === 'description') description = value
    }
    body = m[2]
  }
  return { name, description, instructions: body.trim() }
}

// 只注入目录，不把全部技能正文常驻。每个助手的启用列表独立；
// 长技能分页读取，不因一个大条目导致后面的技能消失。
export function enabledSkillsBlock(list,budget=SKILL_BUDGET_CHARS){
  const enabled=normalizeSkills(list).filter(s=>s.enabled)
  if(!enabled.length)return ''
  const head='【已启用技能目录】按实际需要使用 skill_read 读取技能正文，未读不得声称已执行。'
  let body=head
  for(const skill of enabled){
    const row='\n- '+(skill.id?'['+skill.id+'] ':'')+skill.name+(skill.description?'：'+skill.description:'')
    if(body.length+row.length<=budget)body+=row
  }
  return body+'\n目录按预算展示；可用 skill_read 不传名称查看启用技能完整列表。'
}
export const SKILL_READ_TOOL='skill_read'
export function skillReadSchema(){
  return {type:'function',function:{name:SKILL_READ_TOOL,description:'读取当前助手已启用的 SKILL 技能正文，按名称或 ID 精确匹配，不填列出目录。长文按 offset 继续读。',parameters:{type:'object',properties:{name:{type:'string'},id:{type:'string'},offset:{type:'integer',minimum:0}},additionalProperties:false}}}
}
export function readEnabledSkill(list,args={}){
  const enabled=normalizeSkills(list).filter(s=>s.enabled)
  const offset=Math.max(0,Math.floor(Number(args.offset)||0))
  if(!args.id&&!args.name){
    const rows=enabled.slice(offset,10).map(({id,name,description})=>({id,name,description:description.slice(0,150)}))
    return {ok:true,skills:rows,nextOffset:offset+rows.length,hasMore:offset+rows.length<enabled.length}
  }
  const matches=enabled.filter(s=>args.id?s.id===args.id:s.name===args.name)
  if(matches.length!==1)return {ok:false,error:matches.length?'技能名称不唯一，请用 ID':'没有找到已启用的技能'}
  const row=matches[0]
  let content=row.instructions.slice(offset,offset+2200)
  const result=()=>({ok:true,id:row.id,name:row.name,instructions:content,nextOffset:offset+content.length,hasMore:offset+content.length<row.instructions.length})
  while(content.length>1&&JSON.stringify(result()).length>3500)content=content.slice(0,Math.floor(content.length/2))
  return result()
}
