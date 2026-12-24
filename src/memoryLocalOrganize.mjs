import {readDestroyedIntercept,destroyedSourceMatches,textMatchesFingerprints} from './destroyPropagation.mjs'
// 本地模式下的记忆整理配置与规则整理：只在本机用确定性规则提炼可核对的
// 用户原句，并做合并/归档维护，不调用模型。
import {normalizeDreamSchedule} from './dreamRules.mjs'
import { memoryTransaction } from './memoryDatabase.mjs'
import { normalizeMemory, reviseMemory } from './memorySchema.mjs'
import { memoryHistoryAllowed } from './memoryContinuity.mjs'
import { isPrivateMemory } from './memoryPrivacy.mjs'
import { normalizeMemoryAutoRules, planMemoryMaintenance } from './memoryAutoRules.mjs'
import { ordinaryRestoreWriteError } from './restoreWriteGate.mjs'
import { recordUserNotice } from './safeMode.mjs'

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
  // journal 禁写（rescan 82c0 P1-2 同类）：整理策略恢复未完成
  // 不落盘拼代，诊断明示未保存（返回值仅会话内参考）。
  try {
    if (ordinaryRestoreWriteError(localStorage)) {
      recordUserNotice('上次恢复未完成，记忆整理策略未保存，请先完成恢复', '存储落盘')
      return next
    }
    localStorage.setItem(localAutoKey(person), JSON.stringify(next))
  } catch { /* 私密模式忽略 */ }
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
  // 放松：归档窗也是全部聊天记录的一部分，整理素材包含归档窗且不设会话数上限（私密仍排除）。
  for(const conversation of (conversations||[]).filter(row=>row?.id&&!isPrivateMemory(row))){
    const messages=conversation.messages||[]
    // 增量游标：消息按时间追加，从尾部往前收 since 之后的新消息，
    // 连续 200 条都早于 since 就停，不再全历史逐条判。
    let staleRun=0
    for(let i=messages.length-1;i>=0;i--){
      const message=messages[i]
      if(sinceAt){
        const at=Date.parse(message.at||message.createdAt)||0
        if(!at||at<=sinceAt){if(++staleRun>=200)break;continue}
        staleRun=0
      }
      if(!isOrganizeMessage(message))continue
      result.push({...message,organizeSession:conversation.id})
    }
  }
  return result.sort((a,b)=>(Date.parse(a.at||a.createdAt)||0)-(Date.parse(b.at||b.createdAt)||0))
}
const EXPLICIT_REMEMBER = /^(?:请记住|帮我记住|帮我记一下|请记一下|记一下|记住|记忆一下)[：:，,\s]\s*\S/u
export const hasExplicitRemember = text => EXPLICIT_REMEMBER.test(String(text || '').trim())
export function pendingStats(messages, lastRunAt) {
  const list = Array.isArray(messages) ? messages : []
  const since = lastRunAt ? new Date(lastRunAt).getTime() : 0
  let pendingMessages = 0
  let pendingChars = 0
  let explicitRemember = 0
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
    if (m.role === 'user' && hasExplicitRemember(text)) explicitRemember += 1
  }
  const daysSinceLast = lastRunAt ? (Date.now() - new Date(lastRunAt).getTime()) / 86400000 : oldest ? (Date.now()-oldest)/86400000 : 0
  return { pendingMessages, pendingChars, daysSinceLast, explicitRemember }
}

export function localTrigger(cfg, stats) {
  if (!cfg.enabled) return 'disabled'
  if (!stats.pendingMessages) return 'no_new_messages'
  // 显式「请记住：…」不等条数/字数/天数阈值，下一轮检查就整理，
  // 不再被规则阈值压住最长约 3 天。
  if (stats.explicitRemember > 0) return 'explicit'
  if (stats.pendingMessages >= cfg.minMessages) return 'messages'
  if (stats.pendingChars >= cfg.minChars) return 'chars'
  if (stats.daysSinceLast >= cfg.minDays) return 'days'
  return 'below_threshold'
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
const marked = /^(?:请记住|帮我记住|帮我记一下|请记一下|记一下|记住|记忆一下)[：:，,\s]\s*(.+)$/u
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
    const boundary = pending.length>600 ? time(pending[599]) : now
    // 放松：首次整理也从最旧一批开始排空积压，不再只采样最新消息让旧记录被水位跳过。
    const eligible = pending.filter(message=>time(message)<=boundary)
    const parsed = eligible.map(message=>draftLocalRuleMemory(message,now)).filter(Boolean)
    // Bounded writes; advance only through the batch we actually handled.
    parsed.sort((a,b)=>a.occurredAt.localeCompare(b.occurredAt))
    const cutoff = parsed.length > 60 ? Date.parse(parsed[59].occurredAt) : boundary
    const candidates = parsed.filter(item=>Date.parse(item.occurredAt)<=cutoff)
    let created=0, duplicate=0
    if(stillCurrent&&!stillCurrent()) return {created,duplicate,scanned:0,merged:0,archived:0}
    const set = !candidates.length ? {created:0,duplicate:0} : await memoryTransaction(person,(rows,store)=>{
      if(stillCurrent&&!stillCurrent()) return null
      const texts=new Set(rows.map(row=>String(row.content||'').trim()))
      const sources=new Set(rows.filter(row=>row.createdBy==='system'&&row.source?.startMessageId)
        .map(row=>JSON.stringify([row.source.sessionId,row.source.startMessageId])))
      let created=0,duplicate=0
      const stamp=new Date(now).toISOString()
      const destroyed=readDestroyedIntercept(person)
      for(const item of candidates){
        if(destroyedSourceMatches(destroyed,item.sessionId,item.id)||textMatchesFingerprints(item.content,destroyed))continue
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
