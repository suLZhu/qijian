import { isPrivateMemory } from './memoryPrivacy.mjs'
import { MEMORY_PARTITION, inMemoryPartition } from './memorySchema.mjs'
export const DREAM_IDLE_MS = 90000
export const DREAM_PERIOD_MS = 6 * 3600000
export const DREAM_RETRY_MS = 15 * 60000
export const TRAIT_SUBJECTS = ['user','assistant','relationship']
export const TRAIT_KINDS = ['routine','preference','boundary','concern','indirect','growth','procedure']
export const EXPLICIT_BOUNDARY = /不要|不想|不愿|不同意|不可以|不许|不能|不行|不接受|放开我|到此为止|没同意|别|拒绝|停止|隐私|安全|边界|不授权|离开我|\b(?:no|stop|do not|don't|refuse|private|unsafe)\b/iu

export function consolidationDecision(similarity, confidence) {
  const score = Math.min(similarity, confidence)
  return score > 0.9 ? 'merge' : score >= 0.7 ? 'observe' : 'link'
}

// 每晚必梦：失败隔一刻钟重试，次数给足一整天；模型修好后当天仍能补上这一夜的梦。
export const DREAM_MAX_DAILY_ATTEMPTS=48

export function normalizeDreamSchedule(raw) {
  return {
    dreamEnabled:raw?.dreamEnabled!==false,
    dreamTime:typeof raw?.dreamTime==='string'&&/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(raw.dreamTime)?raw.dreamTime:'03:00',
  }
}

/** The user's device clock sets the threshold; do not backfill missed days. */
export function dreamScheduledDay(config, now=Date.now()) {
  const {dreamEnabled,dreamTime}=normalizeDreamSchedule(config)
  if(!dreamEnabled||!Number.isFinite(now))return null
  const d=new Date(now), [hour,minute]=dreamTime.split(':').map(Number)
  if(d.getHours()*60+d.getMinutes()<hour*60+minute)return null
  const pad=n=>String(n).padStart(2,'0')
  return [d.getFullYear(),pad(d.getMonth()+1),pad(d.getDate())].join('-')
}

export function collectDreamEvidence(conversations, limit = 100, partition=MEMORY_PARTITION) {
  const rows = []
  for (const session of conversations || []) {
    if (!inMemoryPartition(session,partition)) continue
    for (const message of session.messages || []) {
      if (message.nonFactual || isPrivateMemory(message) || !message.id || !['user','assistant'].includes(message.role) || !message.content?.trim()) continue
      rows.push({id:message.id,sessionId:session.id,role:message.role,content:message.content.trim().slice(0,300),at:message.at || session.updatedAt || ''})
    }
  }
  return rows.sort((a,b)=>String(a.at).localeCompare(String(b.at))).slice(-limit)
}

export function validateEvidence(ids, evidence) {
  if (!Array.isArray(ids) || !ids.length || ids.length > 12 || ids.some(id=>typeof id !== 'string' || !evidence.has(id))) return null
  return [...new Set(ids)].map(id=>evidence.get(id))
}

export function traitEvidence(subject, kind, ids, evidence) {
  const refs = validateEvidence(ids,evidence)
  if (!refs || !TRAIT_SUBJECTS.includes(subject) || !TRAIT_KINDS.includes(kind)) return null
  const user = refs.filter(ref=>ref.role === 'user')
  if (subject === 'user' && !user.length) return null
  if (kind === 'indirect' && (user.length < 2 || refs.some(ref=>EXPLICIT_BOUNDARY.test(ref.content)))) return null
  // 证据可来自聊天消息，也可来自已导入/已生效记忆（kind:'memory'，带标题
  // 供展示确认；正文不复制进画像，删记忆不留副本）。
  return refs.map(ref=>({id:ref.id,sessionId:ref.sessionId,role:ref.role,
    ...(ref.kind==='memory'?{kind:'memory',title:String(ref.title||'').slice(0,120)}:{})}))
}

export function proceduralContext(traits, query) {
  // Procedural cues are weak suggestions. Turn-local explicit instructions always take priority.
  if (EXPLICIT_BOUNDARY.test(query)) return []
  return traits.filter(row=>row.status === 'confirmed' && row.subject === 'relationship' && row.kind === 'procedure' &&
    row.evidenceMessageIds?.length && !EXPLICIT_BOUNDARY.test(row.statement) &&
    row.trigger && query.includes(row.trigger)).slice(0,2)
}

export function isDreamQuery(text) {
  return /(?:你|助手).{0,8}(?:做梦|梦见|梦到|梦境)|(?:回顾|查看|看看|翻看|说说|讲讲|读一下).{0,10}(?:梦境|梦里|梦到|梦记|梦见)|(?:梦境|做梦|梦里).{0,6}(?:回顾|小记|是什么|有什么|梦到了什么)/u.test(text)
}

export function parseDreamModel(payload) {
  const value = payload?.choices?.[0]?.message?.content ?? payload?.output_text ?? payload?.content ?? payload
  if (Array.isArray(value)) return parseDreamModel(value.map(part=>part?.text || '').join(''))
  if (value && typeof value === 'object') return value
  const text = String(value || '').slice(0,30000)
  const start = text.indexOf('{'), end = text.lastIndexOf('}')
  if (start < 0 || end < start) return null
  try { return JSON.parse(text.slice(start,end+1)) } catch { return null }
}

export function literaryNote(value) {
  // 真做梦后梦记像日记：长度由助手自定，不再截成三句文艺短句。
  // 旧梦（短句版）仍能通过校验、照常保留。
  if (!value || typeof value.monologue !== 'string') return null
  const monologue = value.monologue.trim().slice(0,12000)
  if (monologue.length < 2) return null
  const summary = (typeof value.summary === 'string' && value.summary.trim()
    ? value.summary.trim()
    : (monologue.match(/[^。！？!?\n]+[。！？!?]?/u)?.[0] || monologue).trim()).slice(0,160)
  if (!summary) return null
  const title = typeof value.title === 'string' ? value.title.trim().slice(0,40) : ''
  return {monologue,summary,...(title?{title}:{}),nonFactual:true}
}
