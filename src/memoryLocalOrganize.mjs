// 本地模式下的「记忆自动整理」：没有服务器调度器，就在这台设备上用当前模型跑。
//
// 全局默认按任一阈值自动整理；可核对的用户原句才能自动生效。
import { apiFetch } from './apiBase.mjs'
import {normalizeDreamSchedule} from './dreamRules.mjs'
import { embedText } from './memoryModels.mjs'
import { memoryTransaction } from './memoryDatabase.mjs'
import { normalizeMemory, reviseMemory } from './memorySchema.mjs'
import { hasUnresolvedMemoryWork } from './memoryWorkState.mjs'
import { memoryHistoryAllowed } from './memoryContinuity.mjs'
import { isPrivateMemory } from './memoryPrivacy.mjs'
import { BUILTIN_MEMORY_RULES, findMemoryUserEvidence, normalizeMemoryAutoRules, planMemoryMaintenance } from './memoryAutoRules.mjs'

export const LOCAL_AUTO_KEY = 'ai-home.memoryAuto'
export const LOCAL_MEMORY_RULES_CHANGED = 'aihome:memory-auto-rules-changed'

export const DEFAULT_LOCAL_AUTO = {
  enabled: true,
  minMessages: 12,
  minChars: 1200,
  minDays: 3,
  autoConfirm: true,
  autoMerge: true,
  archiveAfterDays: 0,
  rules: '',
  ...normalizeDreamSchedule(null),
  lastRunAt: null,
}

export function normalizeLocalAuto(raw) {
  const v = raw && typeof raw === 'object' ? raw : {}
  const num = (x, min, max, fallback) => {
    const n = Math.round(Number(x))
    return Number.isFinite(n) && n >= min && n <= max ? n : fallback
  }
  return {
    enabled: v.enabled !== false,
    ...normalizeDreamSchedule(v),
    minMessages: num(v.minMessages, 2, 500, DEFAULT_LOCAL_AUTO.minMessages),
    minChars: num(v.minChars, 100, 200000, DEFAULT_LOCAL_AUTO.minChars),
    minDays: num(v.minDays, 1, 365, DEFAULT_LOCAL_AUTO.minDays),
    autoConfirm: v.autoConfirm !== false,
    ...normalizeMemoryAutoRules({autoMerge:DEFAULT_LOCAL_AUTO.autoMerge,...v}),
    rules: typeof v.rules === 'string' ? v.rules.slice(0, 500) : '',
    lastRunAt: typeof v.lastRunAt === 'string' && v.lastRunAt ? v.lastRunAt : null,
    lastRuleRunAt: typeof v.lastRuleRunAt === 'string' && Number.isFinite(Date.parse(v.lastRuleRunAt)) ? v.lastRuleRunAt : null,
    lastRuleRun: v.lastRuleRun && typeof v.lastRuleRun === 'object' ? v.lastRuleRun : null,
    lastRun: v.lastRun && typeof v.lastRun === 'object' ? v.lastRun : null,
  }
}

function localAutoKey(person) { return person ? LOCAL_AUTO_KEY + '.' + encodeURIComponent(person) : LOCAL_AUTO_KEY }

export function readLocalAuto(person = '') {
  try {
    const own = localStorage.getItem(localAutoKey(person))
    const legacy = JSON.parse(own ?? localStorage.getItem(LOCAL_AUTO_KEY) ?? 'null')
    return normalizeLocalAuto(person && own === null && legacy ? { ...legacy, autoMerge:false, archiveAfterDays:0, lastRunAt: null, lastRun: null, lastRuleRunAt: null, lastRuleRun: null } : legacy)
  } catch { return normalizeLocalAuto(null) }
}

export function writeLocalAuto(patch, person = '') {
  const next = normalizeLocalAuto({ ...readLocalAuto(person), ...patch })
  try { localStorage.setItem(localAutoKey(person), JSON.stringify(next)) } catch { /* 私密模式忽略 */ }
  return next
}

function messageText(m) {
  const parts = []
  if (typeof m?.content === 'string') parts.push(m.content)
  if (Array.isArray(m?.content)) for (const part of m.content) if (typeof part?.text === 'string') parts.push(part.text)
  return parts.join('').trim()
}

// 只统计「上次整理之后」的新对话：没有 lastRunAt 时从最近 60 条算起。
// 只做廉价的非空判断，不 join/trim 复制正文：全历史逐条复制字符串
// 是启动后空闲整理也能把主线程占满的原因之一。
const hasText = m => typeof m?.content==='string' ? /\S/.test(m.content)
  : Array.isArray(m?.content) && m.content.some(part=>typeof part?.text==='string'&&/\S/.test(part.text))
const isOrganizeMessage = m => m && !isPrivateMemory(m) && !m.nonFactual && !m.taskRunId && (m.role==='user'||m.role==='assistant') &&
  !String(m.id||'').startsWith('pending-') && hasText(m)
export function collectLocalMemoryMaterial(conversations, since=null) {
  // since=上次整理时间：自动整理只需要增量素材。以前每次启动都把全部
  // 历史逐条复制一遍再过滤，历史越大启动越重；现在先按时间过滤再复制。
  const sinceAt = since ? Date.parse(since) || 0 : 0
  const result=[]
  for(const conversation of (conversations||[]).filter(row=>row?.id&&!row.archived&&!isPrivateMemory(row)).slice(0,40)){
    for(const message of (conversation.messages||[])){
      if(sinceAt){
        const at=Date.parse(message.at||message.createdAt)||0
        if(!at||at<=sinceAt)continue
      }
      if(!isOrganizeMessage(message))continue
      result.push({...message,organizeSession:conversation.id})
    }
  }
  return result.sort((a,b)=>(Date.parse(a.at||a.createdAt)||0)-(Date.parse(b.at||b.createdAt)||0))
}
export function pendingStats(messages, lastRunAt) {
  const list = Array.isArray(messages) ? messages : []
  const since = lastRunAt ? new Date(lastRunAt).getTime() : 0
  let pendingMessages = 0
  let pendingChars = 0
  let oldest = 0
  for (const m of list) {
    if (!isOrganizeMessage(m)) continue
    const at = new Date(m.at || m.createdAt || 0).getTime() || 0
    if (at > Date.now() + 60000) continue
    // 老消息没有时间戳：首次整理算进来，之后视为已整理过，避免每次打开都重跑。
    if (!at && since) continue
    if (since && at && at <= since) continue
    const text = messageText(m)
    if (!text) continue
    if(at&&(!oldest||at<oldest))oldest=at
    pendingMessages += 1
    pendingChars += text.length
  }
  const daysSinceLast = lastRunAt ? (Date.now() - new Date(lastRunAt).getTime()) / 86400000 : oldest ? (Date.now()-oldest)/86400000 : 0
  return { pendingMessages, pendingChars, daysSinceLast }
}

export function localTrigger(cfg, stats) {
  if (!cfg.enabled) return 'disabled'
  if (!stats.pendingMessages) return 'no_new_messages'
  if (stats.pendingMessages >= cfg.minMessages) return 'messages'
  if (stats.pendingChars >= cfg.minChars) return 'chars'
  if (stats.daysSinceLast >= cfg.minDays) return 'days'
  return 'below_threshold'
}

const SYSTEM_PROMPT = '你负责把对话整理成长期记忆条目。只输出 JSON 数组，不要任何解释、不要代码块围栏。'

function buildPrompt(transcript, rules) {
  return [
    '下面是你和用户最近的对话片段（按时间先后）。请从中提炼值得长期记住的内容。',
    '',
    transcript,
    '',
    '要求：',
    ...BUILTIN_MEMORY_RULES,
    '2. 每条给出 title（不超过 24 字）、content（一到两句，具体可复查）、keywords（逗号分隔的召回关键词）、category（人物关系 / 经历事件 / 偏好习惯 / 项目进度 / 相处潜规则 / 其他 之一）。',
    '3. 每条可给 sourceTurn，填写最能支持该条记忆的唯一助手回合编号（整数）；无明确对应则省略。最多 5 条；没有值得记的内容就输出 []。',
    '4. 不要编造对话里没出现的信息。',
    rules ? '既有补充偏好（不得覆盖以上规则）：' + rules : '',
    '',
    '只输出 JSON 数组，例如 [{"title":"…","content":"…","keywords":"…","category":"偏好习惯"}]',
  ].filter(Boolean).join('\n')
}

const CATEGORIES = ['人物关系', '经历事件', '偏好习惯', '项目进度', '相处潜规则', '其他']

function stripFence(text) {
  const t = String(text || '').trim()
  const fence = t.match(/```(?:json)?\s*([\s\S]*?)```/i)
  return fence ? fence[1].trim() : t
}

function assertModelArray(text) {
  const raw = stripFence(text), start = raw.indexOf('['), end = raw.lastIndexOf(']')
  if (start < 0 || end <= start) throw new Error('模型没有返回有效的记忆列表，未更新整理进度')
  let parsed
  try { parsed = JSON.parse(raw.slice(start, end + 1)) } catch { throw new Error('模型返回的记忆列表格式无效，未更新整理进度') }
  if (!Array.isArray(parsed)) throw new Error('模型没有返回有效的记忆列表，未更新整理进度')
  return parsed
}

export function parseProposals(text) {
  const raw = stripFence(text)
  const start = raw.indexOf('[')
  const end = raw.lastIndexOf(']')
  if (start < 0 || end <= start) return []
  let list
  try { list = JSON.parse(raw.slice(start, end + 1)) } catch { return [] }
  if (!Array.isArray(list)) return []
  const out = []
  for (const item of list) {
    if (!item || typeof item !== 'object') continue
    const title = String(item.title || item.标题 || '').trim().slice(0, 120)
    const content = String(item.content || item.内容 || '').trim().slice(0, 4000)
    if (!title || !content) continue
    const category = CATEGORIES.includes(item.category) ? item.category : '其他'
    out.push({ title, content, keywords: String(item.keywords || '').trim().slice(0, 500), category, ...(Number.isSafeInteger(item.sourceTurn) && item.sourceTurn > 0 ? {sourceTurn:item.sourceTurn} : {}) })
  }
  return out.slice(0, 5)
}

function extractContent(text) {
  try {
    const data = JSON.parse(text)
    const content = data?.choices?.[0]?.message?.content
    if (typeof content === 'string') return content
    if (Array.isArray(content)) return content.map(p => p?.text || '').join('')
  } catch { /* 上游可能直接返回纯文本 */ }
  return String(text || '')
}

// ── 记忆库 AI 整理：把已经存下来的记忆合并去重、改写清楚 ────────────────
// 和「自动整理」不同：那个是从对话里提炼新记忆，这个是回头收拾已有的那堆。
const TIDY_SYSTEM = '你负责整理长期记忆库：合并重复、去掉冗余、把含糊的条目改写清楚。只输出 JSON 数组，不要解释。'

export function parseTidyItems(text) {
  const raw = stripFence(text)
  const start = raw.indexOf('[')
  const end = raw.lastIndexOf(']')
  if (start < 0 || end <= start) return []
  let list
  try { list = JSON.parse(raw.slice(start, end + 1)) } catch { return [] }
  if (!Array.isArray(list)) return []
  const out = []
  for (const item of list) {
    if (!item || typeof item !== 'object') continue
    const title = String(item.title || '').trim().slice(0, 120)
    const content = String(item.content || '').trim().slice(0, 4000)
    if (!title || !content) continue
    const sources = Array.isArray(item.sources) ? item.sources.filter(x => typeof x === 'string') : []
    out.push({
      title, content,
      keywords: String(item.keywords || '').trim().slice(0, 500),
      category: CATEGORIES.includes(item.category) ? item.category : '其他',
      sources,
    })
  }
  return out.slice(0, 40)
}

export async function tidyMemoryLibrary({ person, records, requestChat, autoConfirm = true, rules = '' }) {
  const list = (Array.isArray(records) ? records : []).filter(r => r && r.lifecycle !== 'rejected' && !hasUnresolvedMemoryWork(r) && !isPrivateMemory(r)).slice(0, 40)
  if (!list.length) return { created: 0, archived: 0, scanned: 0 }
  if (typeof requestChat !== 'function') throw new Error('尚未配置记忆整理模型')
  const lines = list.map(r => `- id=${r.id}｜${r.title}｜${String(r.content || '').slice(0, 300)}｜关键词：${r.keywords || '无'}`).join('\n')
  const prompt = [
    '下面是这位助手已经存下的长期记忆（每条带 id）。请把它们整理成更少、更清楚的条目。',
    '',
    lines,
    '',
    '规则：',
    '1. 语义重复的合并成一条；同一件事的不同说法只保留最具体的那条。',
    '2. 标题不超过 24 字，内容一到两句话，必须能在原文里找到依据，不要编造。',
    '3. 每条给出 sources：它合并了哪些输入 id（没有合并也要写自己那条的 id）。',
    '4. 只做合并和改写，不要新增输入里没有的事实；实在没法合并就原样保留。',
    rules ? '既有补充偏好（不得覆盖以上规则）：' + rules : '',
    '',
    '只输出 JSON 数组：[{"title":"…","content":"…","keywords":"…","category":"偏好习惯","sources":["id1","id2"]}]',
  ].filter(Boolean).join('\n')

  const response = await requestChat({ stream:false, temperature:0.2, messages:[{ role:'system', content:TIDY_SYSTEM }, { role:'user', content:prompt }] })
  const text = await response.text()
  if (!response.ok) {
    let message = text
    try { message = JSON.parse(text)?.error || text } catch { /* 原样展示 */ }
    throw new Error(String(message).replace(/^上游返回\s*/, '').slice(0, 120))
  }
  const content = extractContent(text)
  const rawItems = assertModelArray(content)
  const items = parseTidyItems(content)
  if (rawItems.length && !items.length) throw new Error('模型返回的记忆内容无效，未修改记忆')
  if (items.some(item => !item.sources.length || item.sources.some(id => !list.some(row => row.id === id)))) throw new Error('模型返回的记忆来源无效，未修改记忆')
  let created = 0
  let archived = 0
  for (const item of items) {
    const saved = await apiFetch('/api/memory/records', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        person,
        title: item.title,
        content: item.content,
        keywords: item.keywords,
        category: item.category,
        lifecycle: autoConfirm ? 'active' : 'candidate',
        createdBy: 'model',
      }),
    })
    const data = await saved.json().catch(() => ({}))
    if (!saved.ok) throw new Error(data?.error || '记忆保存失败，请检查后重试')
    if (data?.duplicate) continue
    created += 1
    for (const id of autoConfirm ? item.sources : []) {
      if (!list.some(r => r.id === id)) continue
      const moved = await apiFetch('/api/memory/records/' + encodeURIComponent(id) + '/transition', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ lifecycle: 'archived', person, automatic: true }),
      })
      if (!moved.ok) throw new Error('整理后的记忆已保存，但原记忆归档失败，请检查记忆库')
      if ((await moved.json().catch(()=>null))?.skipped === 'unresolved') continue
      archived += 1
    }
  }
  return { created, archived, scanned: list.length }
}

function evidenceRefs(row) {
  const sessionId=row.source?.sessionId || row.sourceConversationId
  const ids=[row.source?.startMessageId,row.source?.endMessageId,...(row.sourceMessageIds || [])]
  return [...(row.evidenceRefs || []),...(sessionId ? ids.filter(Boolean).map(id=>({sessionId,id})) : [])]
}

export async function runLocalMemoryMaintenance(person, config, now = Date.now(), db) {
  const rules=normalizeMemoryAutoRules(config)
  if (!person || (!rules.autoMerge && !rules.archiveAfterDays)) return {merged:0,archived:0}
  return memoryTransaction(person,(rows,store)=>{
    const plan=planMemoryMaintenance(rows,person,rules,now)
    const current=new Map(rows.map(row=>[row.id,row]))
    const at=new Date(now).toISOString()
    for(const pair of plan.merge){
      const target=current.get(pair.targetId),source=current.get(pair.sourceId)
      const evidence=[...new Map([...evidenceRefs(target),...evidenceRefs(source)].map(ref=>[JSON.stringify([ref.sessionId,ref.id]),ref])).values()]
      const evidenceMessageIds=[...new Set(evidence.map(ref=>ref.id))]
      const merged={...target,updatedAt:at,evidenceRefs:evidence,evidenceMessageIds,history:[...target.history,
        {state:target.currentState,reason:'auto-merge',changedAt:at,evidenceMessageIds}]}
      current.set(target.id,merged)
      store.put(merged)
      store.put({...reviseMemory(source,{...source,lifecycle:'archived',tier:'archived',activityTier:'archived',
        manualArchive:true,updatedAt:at},'auto-merged-into',at),supersededBy:target.id})
    }
    for(const id of plan.archive){
      const record=current.get(id)
      store.put(reviseMemory(record,{...record,lifecycle:'archived',tier:'archived',activityTier:'archived',
        manualArchive:false,updatedAt:at},'auto-idle-archive',at))
    }
    return {merged:plan.merge.length,archived:plan.archive.length}
  },db)
}

// Distinct progress: a local scan never consumes pending material for manual AI.
export const localRuleSince = cfg => cfg.lastRuleRunAt || cfg.lastRunAt
const marked = /^(?:请记住|帮我记住|帮我记一下|记忆一下)[：:]\s*(.+)$/u
const preference = /^我(?:一直|平时|每天|通常)?(?:更喜欢|不喜欢|喜欢|偏爱|习惯)[^，,！!？?；;。]{2,100}[。！!]?$/u
const excluded = /(?:别记|不要记|不用记|忘掉|删掉|假如|如果|假设|比如|例子|开玩笑|角色扮演|歌词|台词|密码|口令|验证码|身份证|手机号|密钥|api[ _-]?key|token|https?:|私密|亲密|病历|用药)/iu

export function draftLocalRuleMemory(message, now = Date.now()) {
  if (!isOrganizeMessage(message) || message.role !== 'user' ||
      typeof message.content !== 'string' || !message.id || !message.organizeSession ||
      message.attachments?.length || message.imported || message.origin === 'operit' || String(message.id).startsWith('operit:') || String(message.organizeSession).startsWith('operit:')) return null
  const content = message.content.trim()
  if (content.length > 145 || /[\n\r“”「」『』"？?]/u.test(content) || excluded.test(content)) return null
  const explicit = marked.exec(content)
  if (!explicit && !preference.test(content)) return null
  const quote = (explicit?.[1] || content).trim()
  const at = Date.parse(message.at || message.createdAt || '')
  if (quote.length < 4 || !Number.isFinite(at) || at > now) return null
  return { content: quote, original: content, occurredAt: new Date(at).toISOString(),
    sessionId:String(message.organizeSession), id:String(message.id), category:explicit?'其他':'偏好习惯' }
}

const rulesInFlight = new Map()
export function runRuleOrganize({person,messages,cfg,stillCurrent,stillEvidence,db,now=Date.now()}) {
  if (!person) return Promise.reject(new Error('无效的助手'))
  if (rulesInFlight.has(person)) return rulesInFlight.get(person)
  const run = (async()=>{
    const since = Date.parse(localRuleSince(cfg) || '') || 0
    const pending = messages.filter(message=>{
      const at=Date.parse(message.at || message.createdAt || '')||0
      return at>since&&at<=now&&isOrganizeMessage(message)
    })
    const time = message=>Date.parse(message.at || message.createdAt)
    const boundary = since&&pending.length>240 ? time(pending[239]) : now
    // Collectors supply chronological material. First launch samples the newest
    // messages; later batches never jump a pending cursor when still draining.
    const eligible = since ? pending.filter(message=>time(message)<=boundary) : pending.slice(-240)
    const parsed = eligible.map(message=>draftLocalRuleMemory(message,now)).filter(Boolean)
    // Bounded writes; advance only through the batch we actually handled.
    parsed.sort((a,b)=>a.occurredAt.localeCompare(b.occurredAt))
    const cutoff = parsed.length > 24 && since ? Date.parse(parsed[23].occurredAt) : boundary
    const candidates = since ? parsed.filter(item=>Date.parse(item.occurredAt)<=cutoff) : parsed.slice(-24)
    let created=0, duplicate=0
    if(stillCurrent&&!stillCurrent()) return {created,duplicate,scanned:0,merged:0,archived:0}
    const set = !candidates.length ? {created:0,duplicate:0} : await memoryTransaction(person,(rows,store)=>{
      if(stillCurrent&&!stillCurrent()) return null
      const texts=new Set(rows.map(row=>String(row.content||'').trim()))
      const sources=new Set(rows.filter(row=>row.createdBy==='system'&&row.source?.startMessageId)
        .map(row=>JSON.stringify([row.source.sessionId,row.source.startMessageId])))
      let created=0,duplicate=0
      const stamp=new Date(now).toISOString()
      for(const item of candidates){
        if(stillEvidence&&!stillEvidence(item)||!memoryHistoryAllowed({id:item.id,content:item.original},item.sessionId,rows))continue
        const key=JSON.stringify([item.sessionId,item.id])
        if(texts.has(item.content)||sources.has(key)){duplicate++;continue}
        texts.add(item.content);sources.add(key)
        store.add(normalizeMemory({id:crypto.randomUUID(),person,scope:'private',lifecycle:cfg.autoConfirm&&readLocalAuto(person).autoConfirm?'active':'candidate',
          createdBy:'system',category:item.category,title:item.content.slice(0,48),content:item.content,keywords:'',
          sourceConversationId:item.sessionId,sourceMessageIds:[item.id],occurredAt:item.occurredAt,
          source:{sessionId:item.sessionId,startMessageId:item.id,endMessageId:item.id,occurredAt:item.occurredAt,coreQuote:item.original},
          createdAt:stamp,updatedAt:stamp,recallCount:0}))
        created++
      }
      return {created,duplicate}
    },db)
    if(!set||stillCurrent&&!stillCurrent())return {created:0,duplicate:0,scanned:0,merged:0,archived:0}
    ;({created,duplicate}=set)
    const stats={created,duplicate,scanned:eligible.filter(m=>Date.parse(m.at||m.createdAt)<=cutoff).length}
    const maintained=await runLocalMemoryMaintenance(person,cfg,now,db)
    if(!stillCurrent||stillCurrent())writeLocalAuto({lastRuleRunAt:new Date(cutoff).toISOString(),
      lastRuleRun:{status:'succeeded',finishedAt:new Date().toISOString(),created,scanned:stats.scanned}},person)
    return {...stats,...maintained}
  })().finally(()=>rulesInFlight.delete(person))
  rulesInFlight.set(person,run)
  return run
}

// embedTarget 有值时顺带算 embedding，聊天召回就能走语义相似度。
const organizeInFlight=new Map()
export function runLocalOrganize(input) {
  if(organizeInFlight.has(input.person))return organizeInFlight.get(input.person)
  const job=organizeLocal(input).catch(error=>{
    if(!input.stillCurrent||input.stillCurrent())writeLocalAuto({lastRun:{status:'failed',finishedAt:new Date().toISOString(),error:'未完成，之后会重试。'}},input.person)
    throw error
  }).finally(()=>organizeInFlight.delete(input.person))
  organizeInFlight.set(input.person,job)
  return job
}
async function organizeLocal({ person, conversationId = '', messages, requestChat, cfg, embedTarget, stillCurrent }) {
  if (typeof requestChat !== 'function') throw new Error('尚未配置记忆整理模型')
  const startedAt = new Date().toISOString()
  const list = (Array.isArray(messages) ? messages : []).filter(isOrganizeMessage)
  const since = cfg.lastRunAt ? new Date(cfg.lastRunAt).getTime() : 0
  const recent = list.filter(m => { const at = new Date(m.at || m.createdAt || 0).getTime() || 0; if (at > Date.now() + 60000) return false; if (!since) return true; return !!at && at > since }).slice(-60)
  if (!recent.length) return { created: 0, scanned: 0, duplicate: 0, ...await runLocalMemoryMaintenance(person,cfg) }

  const suppliedMessages = []
  const transcriptLines = []
  let remaining = 12000
  for (let index = recent.length - 1; index >= 0; index--) {
    const message = recent[index]
    const line = (message.role === 'user' ? '用户：' : '助手回合 '+(index+1)+'：') + messageText(message).slice(0, 800)
    if (line.length > remaining) break
    suppliedMessages.unshift(message)
    transcriptLines.unshift(line)
    remaining -= line.length + 1
  }
  const body = {
    stream: false,
    temperature: 0.2,
    messages: [
      { role: 'system', content: SYSTEM_PROMPT },
      { role: 'user', content: buildPrompt(transcriptLines.join('\n'), cfg.rules) },
    ],
  }
  const response = await requestChat(body)
  const text = await response.text()
  if (!response.ok) {
    let message = text
    try { message = JSON.parse(text)?.error || text } catch { /* 原样展示 */ }
    throw new Error(String(message).replace(/^上游返回\s*/, '').slice(0, 120))
  }
  const content = extractContent(text)
  const rawItems = assertModelArray(content)
  const proposals = parseProposals(content)
  if (rawItems.length && !proposals.length) throw new Error('模型返回的记忆内容无效，未更新整理进度')
  if(stillCurrent&&!stillCurrent())throw Error('原会话已变化，本轮整理未保存')
  let created = 0
  let duplicate = 0
  let embedded = 0
  const scopeOf=message=>message?.organizeSession||conversationId
  const shown=suppliedMessages.map(message=>{const text=messageText(message);return {role:message.role,content:text.slice(0,800),truncated:text.length>800,message}})
  for (const [ordinal, proposal] of proposals.entries()) {
    const {sourceTurn,...fields} = proposal
    const evidence=findMemoryUserEvidence(fields,shown)?.message
    const sourceMessage = Number.isSafeInteger(sourceTurn) && sourceTurn >= recent.length - suppliedMessages.length + 1 ? recent[sourceTurn-1] : undefined
    const sessionId=scopeOf(evidence||sourceMessage)
    const sourceBatch=sessionId?suppliedMessages.filter(message=>scopeOf(message)===sessionId):[]
    const assistantTurns=sourceBatch.filter(message=>message.role==='assistant'&&message.id)
    const assistantMessageId=assistantTurns.at(-1)?.id
    const emotionAssistantMessageId = sourceMessage?.role === 'assistant'&&scopeOf(sourceMessage)===sessionId&&sourceMessage.id
      ? sourceMessage.id : assistantTurns.length===1?assistantMessageId:null
    // 向量是可选的：拿不到 embedding 不影响记忆本身写入。
    let embedding = null
    if (embedTarget) {
      try {
        embedding = await embedText(embedTarget, proposal.title + '\n' + proposal.content)
        if (embedding) embedded += 1
      } catch { embedding = null }
    }
    if(stillCurrent&&!stillCurrent())throw Error('原会话已变化，本轮整理未保存')
    const saved = await apiFetch('/api/memory/records', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        person,
        ...fields,
        lifecycle: evidence&&cfg.autoConfirm&&readLocalAuto(person).autoConfirm ? 'active' : 'candidate',
        createdBy: 'model',
        ...(sessionId ? {
          sourceConversationId: String(sessionId),
          sourceMessageIds: sourceBatch.map(message => message.id).filter(id => typeof id === 'string' && id),
          occurredAt: (evidence||sourceMessage||sourceBatch.at(-1))?.at || sourceBatch.at(-1)?.createdAt,
          ...(evidence ? {coreQuote:messageText(evidence).slice(0,120)} : {}),
          emotionAssistantMessageId,
          ...(assistantMessageId ? {asyncWrite:{sessionId,assistantMessageId,taskType:'organize',ordinal}} : {}),
        } : {}),
        ...(embedding ? { embedding, embedModel: embedTarget.model } : {}),
      }),
    })
    const data = await saved.json().catch(() => ({}))
    if (!saved.ok) throw new Error(data?.error || '记忆保存失败，未更新整理进度')
    if (data?.duplicate) duplicate += 1
    else created += 1
  }
  const lastRunAt = startedAt
  writeLocalAuto({ lastRunAt, lastRun: { status: 'succeeded', finishedAt: new Date().toISOString(), error: '', scanned: recent.length, created, proposals: proposals.length, embedded } }, person)
  return { created, scanned: recent.length, duplicate, ...await runLocalMemoryMaintenance(person,cfg) }
}
