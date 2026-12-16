import {compactToolSchemaPreserving} from './toolSchema.mjs'

// Hard context budgets shared by chat assembly.
// These are character budgets, not token estimates: the goal is to prevent
// unbounded prompt growth before provider-specific tokenization happens.

export function clipContextText(value, maxChars = 4000) {
  const text = String(value ?? '').trim()
  const limit = Math.max(64, Number(maxChars) || 4000)
  if (text.length <= limit) return text
  return text.slice(0, Math.max(0, limit - 18)).trimEnd() + '\n…（内容已按上下文预算截断）'
}

// 保结构压缩：嵌套 properties/required/minItems 不再被压没（见 toolSchema.mjs）。
export function compactToolSchema(schema, maxChars = 6000) {
  return compactToolSchemaPreserving(schema, maxChars)
}

export function takeWithinBudget(items, maxChars = 8000, perItemChars = 2000) {
  const out = []
  let used = 0
  for (const item of Array.isArray(items) ? items : []) {
    const text = clipContextText(item, perItemChars)
    if (!text) continue
    if (used + text.length > maxChars) break
    out.push(text)
    used += text.length
  }
  return out
}

// 总预算守卫：请求组装后按字符封顶，优先截断 system 召回块，
// 不动最近对话与当前用户消息。返回 {messages,total,trimmed} 诊断。
export function guardRequestBudget(messages,maxChars=90000){
  const list=(Array.isArray(messages)?messages:[]).map(m=>({...m}))
  const size=m=>typeof m.content==='string'?m.content.length:JSON.stringify(m.content||'').length
  let total=list.reduce((n,m)=>n+size(m),0);let trimmed=0
  for(let i=0;i<list.length&&total>maxChars;i++){
    const m=list[i]
    if(m.role!=='system'||typeof m.content!=='string'||m.content.length<200)continue
    const cut=Math.min(m.content.length-200,total-maxChars)
    m.content=m.content.slice(0,m.content.length-cut)+'\n…（总预算守卫截断）'
    total-=cut;trimmed+=cut
  }
  return{messages:list,total,trimmed}
}
