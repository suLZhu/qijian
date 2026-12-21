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
    // 超预算只跳过这一条，后面更小的条目仍可装下，不整段截断。
    if (used + text.length > maxChars) continue
    out.push(text)
    used += text.length
  }
  return out
}

// 总预算守卫：请求组装后按字符封顶。先截动态尾部的 system 召回块
// （从后往前），再截最旧历史；开头稳定 system/摘要与当前用户消息不动——
// 旧版从第 0 条 system 开始截，截多少随每轮总长变化，稳定前缀每轮都变。
// 返回 {messages,total,trimmed} 诊断。
export function guardRequestBudget(messages,maxChars=90000){
  const list=(Array.isArray(messages)?messages:[]).map(m=>({...m}))
  const size=m=>typeof m.content==='string'?m.content.length:JSON.stringify(m.content||'').length
  let total=list.reduce((n,m)=>n+size(m),0);let trimmed=0
  let leading=0
  while(leading<list.length&&(list[leading]?.role==='system'||list[leading]?.role==='developer'))leading++
  const trimAt=(i)=>{
    const m=list[i]
    if(typeof m.content!=='string'||m.content.length<200)return
    const cut=Math.min(m.content.length-200,total-maxChars)
    if(cut<=0)return
    m.content=m.content.slice(0,m.content.length-cut)+'\n…（总预算守卫截断）'
    total-=cut;trimmed+=cut
  }
  for(let i=list.length-1;i>=leading&&total>maxChars;i--)if(list[i].role==='system'||list[i].role==='developer')trimAt(i)
  for(let i=leading;i<list.length-1&&total>maxChars;i++)trimAt(i)
  return{messages:list,total,trimmed}
}
