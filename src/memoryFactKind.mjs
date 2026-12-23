// 221 G3：单次高价值沉淀的事实类型与候选落表（消费侧）。
//
// 接口假设（整合时与 G1 对齐）：整理轮产出的高价值候选为 JSON 数组，单条形如
//   { id?, kind|factKind, title?, content|text, factKey?, keywords?, category?,
//     sensitive?, confidence?, expiresAt?, occurredAt?,
//     evidence:{sessionId?, messageId?, quote?, at?},
//     event?:{id?, title, status?, nodeText?, at?} }
// kind 取值：fact 真实事实 / joke 玩笑 / hypothesis 假设 / mood 临时情绪 /
// changed 已变更（旧值）。也接受中文别名（真实事实/玩笑/假设/临时情绪/已变更）。
//
// 落表规则：
// - 必须带证据（evidence.quote 或 evidence.messageId），无证据不落表。
// - joke/hypothesis 落表可见，但不进事实召回（eligibleForRecall 排除），
//   也不 supersede 真实事实。
// - fact 带 factKey 且同 key 已有当前事实、内容不同 → 旧事实 supersede
//   （factState:'superseded' + factKind:'changed'，不再召回为现状），
//   新事实 previousFactId 指回旧的；内容相同视为重复跳过（幂等）。
// - mood 带 expiresAt（候选未给时默认 72 小时），过期不召回。
// - sensitive 单独标记（sensitive:true + privacyLevel 至少 L2_personal），
//   召回权限谓词见 sensitiveRecallAllowed：只允许话题明确命中时进事实召回，
//   不进主动/情绪/近期通道（通道配额在 G2，整合时接此谓词）。
import { normalizeMemory } from './memorySchema.mjs'
import { hasSensitiveContent } from './backgroundOutput.mjs'

export const FACT_KINDS = Object.freeze(['fact', 'joke', 'hypothesis', 'mood', 'changed'])
export const FACT_KIND_LABEL = Object.freeze({
  fact: '真实事实', joke: '玩笑', hypothesis: '假设', mood: '临时情绪', changed: '已变更',
})
const KIND_ALIASES = {
  fact: 'fact', 真实事实: 'fact', 事实: 'fact',
  joke: 'joke', 玩笑: 'joke',
  hypothesis: 'hypothesis', 假设: 'hypothesis', 猜测: 'hypothesis',
  mood: 'mood', 临时情绪: 'mood', 情绪: 'mood',
  changed: 'changed', 已变更: 'changed', 旧值: 'changed',
}
export const normalizeFactKind = value => KIND_ALIASES[String(value || '').trim()] || null
// 存量记录没有 factKind：按真实事实对待（兼容旧库），已 supersede/retracted 的
// 视为已变更。
export function recordFactKind(record) {
  const kind = normalizeFactKind(record?.factKind)
  if (kind) return kind
  if (record?.factState === 'superseded' || record?.factState === 'retracted') return 'changed'
  return 'fact'
}
export const MOOD_DEFAULT_TTL_MS = 72 * 3600000

// factKey 别名归一：模型每轮可能换写法（salary/wage/monthly_salary/工资），
// 不归一就各成一条链、旧值不退役。归一到稳定英文键；未知键做
// 小写/去分隔符归一，同义中文键映射到英文。
const FACT_KEY_ALIASES = {
  salary: 'salary', wage: 'salary', monthlysalary: 'salary', income: 'salary',
  monthlyincome: 'salary', pay: 'salary', 工资: 'salary', 月薪: 'salary', 收入: 'salary',
  city: 'city', hometown: 'city', residence: 'city', 城市: 'city', 住址城市: 'city', 居住城市: 'city',
  job: 'job', work: 'job', occupation: 'job', employer: 'job', 工作: 'job', 职业: 'job', 单位: 'job',
  weight: 'weight', bodyweight: 'weight', 体重: 'weight',
  height: 'height', 身高: 'height',
  schedule: 'schedule', routine: 'schedule', 作息: 'schedule',
  phone: 'phone', mobile: 'phone', 手机号: 'phone', 电话: 'phone',
  address: 'address', 住址: 'address', 地址: 'address',
}
export function normalizeFactKey(value) {
  const raw = String(value || '').trim().normalize('NFKC')
  if (!raw) return null
  const folded = raw.toLowerCase().replace(/[\s_-]+/gu, '')
  return FACT_KEY_ALIASES[raw] || FACT_KEY_ALIASES[folded] || folded.slice(0, 80) || null
}

// 事实召回资格（类型维度）：玩笑/假设/已变更永不进事实召回；临时情绪过期失效。
export function factKindRecallable(record, now = Date.now()) {
  const kind = recordFactKind(record)
  if (kind === 'joke' || kind === 'hypothesis' || kind === 'changed') return false
  if (kind === 'mood') {
    const until = Date.parse(record?.expiresAt || '')
    if (Number.isFinite(until)) return until > now
    // 存量 mood 无 expiresAt：按发生/创建时间 + 默认 TTL 过期，不永生。
    const born = Date.parse(record?.occurredAt || record?.createdAt || record?.updatedAt || '')
    return Number.isFinite(born) ? born + MOOD_DEFAULT_TTL_MS > now : false
  }
  return true
}
// 敏感单独权限：标记在案；只有本轮话题明确命中才允许进事实召回，
// 主动/ambient 通道（pinned/recent/emotion/relationship）一律不带。
// 话题命中不限于 keywords 字段：速记的 keywords 曾是整句原文、整理
// 事实的敏感词又被关键词过滤剔掉，只认 keywordHit 会把「我手机号
// 尾号是多少」这类明确问句也挡死。调用方按证据线口径算 topicHit
// （关键词/多词面/数字精确/语义强相似/明确问+词面命中，见
// memoryRecall），ambient 无证据浮现仍被 channel 门挡住。
// L2_personal 与 sensitive 同等受控：存量/手动记录可能只带等级没带
// 标记，不能因此走 ambient 通道带出。
export const isSensitiveMemory = record => record?.sensitive === true ||
  record?.sensitivity === 'sensitive' ||
  String(record?.privacyLevel || record?.privacy_level || '').toLowerCase() === 'l2_personal'
export function sensitiveRecallAllowed(record, { channel = 'facts', keywordHit = false, topicHit = false } = {}) {
  if (!isSensitiveMemory(record)) return true
  return channel === 'facts' && (keywordHit === true || topicHit === true)
}

// 脱敏占位（R3）：证据外发脱敏后模型只能产出「工资到手[金额]」
// 「有[某种病]」「住在[住址]」这类占位事实。占位不是新值，绝不能
// 按同 factKey 把已有的具体现行值退役顶掉，否则之后问工资只能答
// [金额]。占位候选遇具体现行值整条跳过（skipped 明示原因）；
// 无现行值或现行值同为占位时照常落表，具体新值仍可取代占位。
const REDACTED_PLACEHOLDER = /\[(?:金额|某种病|住址|邮箱|手机号|数字|剂量|已隐藏|链接)\]/u
export const hasRedactedPlaceholder = text => REDACTED_PLACEHOLDER.test(String(text || ''))

const trim = x => typeof x === 'string' ? x.trim() : ''
const fold = x => trim(x).normalize('NFKC').toLowerCase().replace(/[。！？.!?\s]+$/u, '')
const validTime = x => { const t = Date.parse(x || ''); return Number.isFinite(t) ? t : 0 }

function candidateEvidence(candidate) {
  const ev = candidate?.evidence && typeof candidate.evidence === 'object' ? candidate.evidence : {}
  const quote = trim(ev.quote || candidate?.quote)
  // 兼容 G1 整理轮形状：facts:[{title,content,category,keywords,evidenceIds}]
  const messageId = trim(ev.messageId || candidate?.sourceMessageId ||
    (Array.isArray(candidate?.evidenceIds) ? candidate.evidenceIds[0] : ''))
  const sessionId = trim(ev.sessionId || candidate?.sourceConversationId)
  const at = validTime(ev.at || candidate?.occurredAt)
  return quote || messageId ? { quote, messageId, sessionId, at } : null
}

// 纯函数落表：输入现有 rows + 候选数组，输出 {rows, created, superseded,
// skipped:[{candidate, reason}]}。不写库；调用方在 memoryTransaction 内
// 把 created/superseded 写回（或整表替换 rows 中变化的行）。
// 同文进展 status 变化（open→done 等）不是重复：给已有记录补一个
// 事件节点保留时间线，返回更新后的记录（调用方经 superseded 通道落盘）。
function appendEventNode(existing, candidate, occurredAt, stamp) {
  const ev = candidate?.event
  if (!existing?.event || !ev || !trim(ev.title)) return null
  const eventId = trim(ev.id) || ('event:' + fold(ev.title))
  if (existing.event.id && existing.event.id !== eventId) return null
  const previousStatus=existing.event.status==='done'?'done':'open'
  const nodeKind=trim(ev.nodeKind)
  const status=nodeKind==='mention'?previousStatus:ev.status==='done'?'done':'open'
  if (previousStatus===status && nodeKind!=='mention') return null
  const prior = (Array.isArray(existing.event.nodes) && existing.event.nodes.length
    ? existing.event.nodes : existing.event.node ? [existing.event.node] : [])
    .map(node => ({ ...node, status: node.status || (node.kind === 'done' ? 'done' : 'open') }))
  const effectiveAt=validTime(ev.at)?new Date(validTime(ev.at)).toISOString():occurredAt
  if(nodeKind!=='mention'&&prior.some(old=>old.kind!=='mention'&&validTime(old.at)>validTime(effectiveAt)))return null
  const node = {
    at: effectiveAt,
    text: (trim(ev.nodeText) || trim(candidate.content ?? candidate.text)).slice(0, 500),
    kind: nodeKind==='mention'?'mention':status === 'done' ? 'done' : nodeKind || 'progress',
    status,
  }
  if(prior.some(old=>old.at===node.at&&old.kind===node.kind&&old.text===node.text))return null
  return { ...existing, updatedAt: stamp,
    event: { ...existing.event, status, node, nodes: [...prior, node] } }
}

export function applyHighValueCandidates(rows, candidates, { person, now = Date.now(), idFactory } = {}) {
  const stamp = new Date(now).toISOString()
  const nextId = idFactory || (() => crypto.randomUUID())
  const out = [...(Array.isArray(rows) ? rows : [])]
  const created = [], superseded = [], skipped = []
  const seenCandidateIds = new Set(out.map(row => row.candidateId).filter(Boolean))
  for (let candidate of Array.isArray(candidates) ? candidates : []) {
    // G1 候选无 kind 字段（整理指令已排除玩笑/假设）→ 默认真实事实。
    const kind = normalizeFactKind(candidate?.kind ?? candidate?.factKind) ||
      (candidate?.kind === undefined && candidate?.factKind === undefined ? 'fact' : null)
    const content = trim(candidate?.content ?? candidate?.text).slice(0, 4000)
    if (!kind || !content) { skipped.push({ candidate, reason: 'invalid' }); continue }
    const evidence = candidateEvidence(candidate)
    if (!evidence) { skipped.push({ candidate, reason: 'no-evidence' }); continue }
    const occurredAt = evidence.at ? new Date(evidence.at).toISOString() : stamp
    // Event identity and evidence time are independent of the model's write time.
    // A mention is timeline evidence, never a fact replacement or a state transition.
    if(kind==='fact' && trim(candidate.event?.title)){
      const ev=candidate.event
      const eventKind=trim(ev.nodeKind)
      const hosts=out.filter(row=>row.person===person&&!row.deletedAt&&row.factState!=='retracted'&&
        row.event&&(ev.id?row.event.id===ev.id:fold(row.event.title)===fold(ev.title)))
      const eventAt=row=>Math.max(0,...(row.event?.nodes||[row.event?.node]).filter(node=>node&&node.kind!=='mention').map(node=>validTime(node.at)))||validTime(row.occurredAt||row.createdAt)
      const host=hosts.sort((a,b)=>eventAt(b)-eventAt(a))[0]
      const hostDone=host?.event?.status==='done'
      if(host&&(eventKind==='mention'||(hostDone&&ev.status!=='done'&&!['start','reopen'].includes(eventKind)))){
        const updated=appendEventNode(host,{...candidate,event:{...ev,id:host.event.id,nodeKind:'mention'}},occurredAt,stamp)
        if(updated){out[out.indexOf(host)]=updated;superseded.push(updated)}
        else skipped.push({candidate,reason:'duplicate-mention'})
        continue
      }
      if(eventKind==='mention'&&!host){skipped.push({candidate,reason:'mention-without-event'});continue}
      if(host&&hostDone&&eventKind==='start'){
        candidate={...candidate,event:{...ev,id:'event:'+fold(ev.title)+':'+encodeURIComponent(evidence.sessionId+':'+evidence.messageId+':'+occurredAt)}}
      }else if(host&&!ev.id)candidate={...candidate,event:{...ev,id:host.event.id}}
    }
    const candidateId = trim(candidate.id) || null
    if (candidateId && seenCandidateIds.has(candidateId)) {
      const existing = out.find(row => row.candidateId === candidateId)
      const updated = existing && appendEventNode(existing, candidate,
        evidence.at ? new Date(evidence.at).toISOString() : stamp, stamp)
      if (updated) { out[out.indexOf(existing)] = updated; superseded.push(updated); continue }
      skipped.push({ candidate, reason: 'duplicate' }); continue
    }
    const factKey = normalizeFactKey(candidate.factKey)
    // 同 factKey 的当前真实事实（只认 fact 类型；玩笑/假设不参与替代链）。
    // 同 key 现行事实可能有多条（别名未归一时各成链）：全部找出，
    // 新值落表时一并退役，不只退第一条留矛盾旧值。
    // Existing user-corrected rows from old versions may have lost their key.
    // Follow the replacement chain without modifying unrelated historical rows.
    const keyOfRow=row=>{
      const seen=new Set()
      while(row&&!seen.has(row.id)){
        seen.add(row.id)
        const key=normalizeFactKey(row.factKey)
        if(key)return key
        row=out.find(prior=>prior.person===person&&prior.id===row.previousFactId)
      }
      return null
    }
    const factTime=row=>validTime(row.source?.occurredAt||row.occurredAt||row.createdAt)
    const currents = factKey && kind === 'fact'
      ? out.filter(row => row.person === person && keyOfRow(row) === factKey &&
          recordFactKind(row) === 'fact' &&
          row.factState !== 'superseded' && row.factState !== 'retracted' && !row.deletedAt &&
          ['active', 'archived'].includes(row.lifecycle))
      : []
    currents.sort((a,b)=>factTime(b)-factTime(a)||Number(b.createdBy==='user')-Number(a.createdBy==='user'))
    const current = currents[0] || null
    // A retracted value is not a vacant slot that a delayed old summary may fill.
    if(factKey&&kind==='fact'&&!current&&out.some(row=>row.person===person&&keyOfRow(row)===factKey&&
      row.factState==='retracted'&&(validTime(row.factChangedAt||row.updatedAt)||factTime(row))>=validTime(occurredAt))){
      skipped.push({candidate,reason:'retracted-evidence'});continue
    }
    // 占位候选不顶具体值（R3）：同 factKey 已有具体现行值时整条跳过，
    // 不落占位副本、不退役旧值。以 content 为准：标题带占位而正文
    // 具体时不挡具体新值落表（标题在落表时换成正文）。
    if (current && hasRedactedPlaceholder(content) &&
        currents.some(row => !hasRedactedPlaceholder(row.content))) {
      skipped.push({ candidate, reason: 'redacted-placeholder' }); continue
    }
    if(current&&(factTime(current)>validTime(occurredAt)||
       (factTime(current)===validTime(occurredAt)&&current.createdBy==='user'))){
      skipped.push({candidate,reason:'older-evidence'});continue
    }
    // 手动纠正不被重生成覆盖：纠正时刻之前的旧证据产出的同 key 候选
    // 不得退役纠正值（整理轮重扫旧聊天时最容易把错值写回来）。
    // 纠正之后的新证据（值又变了）照常取代。
    if(current?.manualCorrection&&validTime(current.correctedAt)>validTime(occurredAt)){
      skipped.push({candidate,reason:'manual-correction'});continue
    }
    if (current && fold(current.content) === fold(content)) {
      const updated = appendEventNode(current, candidate,
        evidence.at ? new Date(evidence.at).toISOString() : stamp, stamp)
      if (updated) { out[out.indexOf(current)] = updated; superseded.push(updated); continue }
      skipped.push({ candidate, reason: 'duplicate' }); continue
    }
    // 落表兜底自动标记：模型/调用方漏标 sensitive 时，软敏感内容
    // （工资额/病名/住址/手机号等）也不能当普通 active 走 ambient
    // 召回；标 L2 后只在明确话题的证据线进 facts 通道。
    const sensitive = candidate.sensitive === true || candidate.sensitivity === 'sensitive' ||
      hasSensitiveContent((trim(candidate.title) + '。' + content))
    // keywords 不复述敏感值（病名/金额/手机号词本身）：关键词字段会进
    // 候选预筛/治理面板/向量文本，留话题词（工资/尾号）足够命中。
    const keywords = trim(candidate.keywords).split(/[\s,，、;；]+/u).filter(Boolean)
      .filter(token => !hasSensitiveContent(token)).join(' ')
    const record = normalizeMemory({
      person, id: nextId(),
      // 标题是脱敏占位而正文具体时用正文作标题，不留 [金额] 标题。
      title: (hasRedactedPlaceholder(trim(candidate.title)) && !hasRedactedPlaceholder(content)
        ? content : trim(candidate.title) || content).slice(0, 90),
      content,
      keywords,
      category: trim(candidate.category) || '高价值沉淀',
      scope: candidate.scope === 'world' || candidate.scope === 'ops' ? candidate.scope : 'private',
      createdBy: 'model', lifecycle: 'active',
      factKind: kind, factState: kind === 'changed' ? 'superseded' : 'current',
      ...(factKey ? { factKey } : {}),
      ...(candidateId ? { candidateId } : {}),
      ...(Number.isFinite(candidate.confidence) ? { confidence: candidate.confidence } : {}),
      ...(sensitive ? { sensitive: true, sensitivity: 'sensitive', privacyLevel: 'L2_personal' } : {}),
      ...(kind === 'mood' ? { expiresAt: validTime(candidate.expiresAt) ? new Date(validTime(candidate.expiresAt)).toISOString() : new Date(now + MOOD_DEFAULT_TTL_MS).toISOString() } : {}),
      ...(current ? { previousFactId: current.id } : {}),
      ...(candidate.event && trim(candidate.event.title) ? {
        event: {
          id: trim(candidate.event.id) || ('event:' + fold(candidate.event.title)),
          title: trim(candidate.event.title).slice(0, 90),
          status: candidate.event.status === 'done' ? 'done' : 'open',
          node: {
            at: validTime(candidate.event.at) ? new Date(validTime(candidate.event.at)).toISOString() : occurredAt,
            text: (trim(candidate.event.nodeText) || content).slice(0, 500),
            kind: candidate.event.status === 'done' ? 'done' : trim(candidate.event.nodeKind) || 'progress',
          },
        },
      } : {}),
      createdAt: stamp, updatedAt: stamp, occurredAt, recallCount: 0,
      sourceConversationId: evidence.sessionId,
      sourceMessageIds: evidence.messageId ? [evidence.messageId] : [],
      source: {
        sessionId: evidence.sessionId, startMessageId: evidence.messageId || undefined,
        endMessageId: evidence.messageId || undefined, occurredAt,
        ...(evidence.quote ? { coreQuote: evidence.quote.slice(0, 220) } : {}),
      },
    })
    for (const stale of currents) {
      const index = out.indexOf(stale)
      const retired = {
        ...stale, factKey, factKind: 'changed', factState: 'superseded', supersededBy: record.id,
        nextFactId: record.id, factChangedAt: occurredAt, updatedAt: stamp,
        lifecycle: 'archived', tier: 'archived', activityTier: 'archived', manualArchive: true,
      }
      out[index] = retired
      superseded.push(retired)
    }
    out.push(record)
    created.push(record)
    if (candidateId) seenCandidateIds.add(candidateId)
  }
  return { rows: out, created, superseded, skipped }
}
