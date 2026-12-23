import { canRecallMemory } from './memoryPrivacy.mjs'
import { EXPLICIT_BOUNDARY } from './dreamRules.mjs'
import { eligibleForRecall, memoryRecallTier } from './memoryActivity.mjs'
import { hasDirectMemoryTopic } from './memoryFade.mjs'
import { hasUnresolvedMemoryWork } from './memoryWorkState.mjs'
import { isSensitiveMemory, sensitiveRecallAllowed, recordFactKind, factKindRecallable } from './memoryFactKind.mjs'
import { numericTokens, parseRecallTimeRange } from './historyIndex.mjs'
import { asksExplicitRecall, asksTopicQuestion, recallQueryTerms, isGenericRecallTerm, isGenericTimeAsk, expandRecallTerms } from './explicitRecall.mjs'

const DAY = 86400000
// 反复提及权重半衰期衰减（220 清单 23）：repeatWeightAt 起每 14 天减半，
// 老主题不再长期顶着召回；无时间戳的旧记录按未衰减处理（兼容存量）。
export const REPEAT_WEIGHT_HALF_LIFE_MS = 14 * DAY
export function decayedRepeatWeight(record, now = Date.now()) {
  const base = Math.min(0.6, Math.max(0, Number(record?.repeatWeight) || 0))
  const at = Date.parse(record?.repeatWeightAt || '')
  if (!base || !Number.isFinite(at) || at >= now) return base
  return base * Math.pow(0.5, (now - at) / REPEAT_WEIGHT_HALF_LIFE_MS)
}
// 召回冷却分档降权：刚召回过的不反复塞；强相关（关键词命中或词面多命中
// 或向量高相似）豁免，他真问到时照常浮现。
export function recallCooldownFactor(record, now, strong) {
  if (strong) return 1
  const at = Date.parse(record?.lastRecalledAt || '')
  if (!Number.isFinite(at) || at > now) return 1
  const age = now - at
  return age < 6 * 3600000 ? 0.35 : age < DAY ? 0.6 : age < 3 * DAY ? 0.85 : 1
}
const encoder = new TextEncoder()
const emotionTerms = {
  sad:/难过|委屈|想哭|伤心|失落/u,
  angry:/生气|愤怒|火大|恼火/u,
  anxious:/焦虑|紧张|害怕|担心/u,
  happy:/开心|高兴|快乐|兴奋/u,
  lonely:/孤单|孤独|寂寞/u,
}

const tensionTerms = {
  悸动:/心跳|心动|怦然/u, 渴慕:/渴望|好想靠近|好想抱/u,
  撩拨:/撩拨|撩我|撩你|暧昧/u, 沉溺:/沉溺|上瘾|越陷越深/u,
  偏爱:/偏爱|例外|只对我|只对你/u, 妒意:/妒意|吃醋|嫉妒|醋了/u,
  委屈:/委屈|难过|受伤/u, 嗔怒:/嗔怒|嗔怪|讨厌你|生气/u,
  戏谑:/戏谑|逗你|逗我|调侃/u, 雀跃:/雀跃|开心|兴奋/u,
  思念:/思念|想你|想我|想念/u,
}

// 221 G2 召回配额（顾惟定版）：近期相关 4 / 语义历史 3 / 稳定事实 2 /
// 未完成约定 1。无相关宁缺不凑（稳定事实为置顶/相处规则，用户设定常驻）；
// 综合语义相似、时间距离、重要度、有效性（eligibleForRecall 已滤
// 删除/撤回/被取代）、未完成状态、去重与 220 冷却分档。
export const RECALL_QUOTA = { recent: 4, facts: 3, stable: 2, unfinished: 1 }
const IMPORTANT_CATEGORIES = new Set(['相处潜规则','重要约定','承诺','关系边界','长期偏好'])
// 时间权重：180 天半衰期、地板 0.55，老事实不消失只让位；无时间戳按 0.85。
export function recallTimeFactor(time, now = Date.now()) {
  if (!time || time > now) return time ? 1 : 0.85
  return 0.55 + 0.45 * Math.pow(0.5, (now - time) / (180 * DAY))
}

export function selectMemoryRecall(records, query, { now = Date.now(), vector, cosine, model, sessionId, budget = 2000, render, queryEmotion, assistantId, privacyContext, quota, cooldownMap = null, ignoreCooldown = false, timeZone, ignoreDbRecall = false } = {}) {
  const quotas = { ...RECALL_QUOTA, ...(quota || {}) }
  const text = String(query).normalize('NFKC').toLowerCase().slice(0, 500)
  // 明确时间问句（昨天/前天/上周…）只在该范围内找，不拿今天的同词
  // 条目替代；今天/最近等当下词不硬锁（P1-12：「我今天很难过，耳机
  // 找到了吗」不能把昨天耳机事实挡掉）。
  const timeRange = parseRecallTimeRange(text, now, timeZone)
  const subject=text.replace(/(?:就是|我|你)?(?:以前|之前|上次|上回|前阵子|前些天|昨天|昨儿|昨晚|前天|上周|上星期|那天|那晚)(?:我|你|跟|和|还|又){0,7}(?:说过|讲过|提过|聊过|聊的|提的|说的)?(?:的那个|那个|的)?|你(?:还)?记得(?:我)?|是什么来着|是什么|什么来着|那个|昨天|昨儿|昨晚|前天|上周|上星期|那天|那晚/gu,' ')
  const terms = expandRecallTerms(recallQueryTerms(subject), subject)
  const genericAsk = isGenericTimeAsk(text)
  // 短话题句（「京都」「护照呢」实质词≤2）单命中就是真话题；
  // 长闲聊里随口沾一个词不算。
  const focusedQuery = terms.filter(term => !isGenericRecallTerm(term)).length <= 2 ||
    subject.replace(/[\s，。！？、；：,.!?;:]/gu, '').length <= 6
  const moods = Object.keys(emotionTerms).filter(key => emotionTerms[key].test(text))
  const cues = Object.keys(tensionTerms).filter(key=>tensionTerms[key].test(text))
  const affinity = tag => !tag || tag === '平淡' ? 0 : cues.includes(tag) ? 1 : tag === queryEmotion?.primaryEmotion ? 0.55 : tag === queryEmotion?.secondaryEmotion ? 0.4 : 0
  // 调试真话：进池前被资格门挡下的也记真实原因，不只报「相关性不足」。
  const excludedReason = record => {
    if (record.deletedAt) return '已删除/回收站，不召回'
    if (record.factState === 'retracted') return '已撤回，不召回'
    if (record.factState === 'superseded' || record.supersededBy) return '已被新值替代（历史事实）'
    if (record.nonFactual) return '虚构/任务消息，不进事实召回'
    if (record.scope === 'ops') return '事务（ops）记录，不进聊天召回'
    if (record.source?.redacted) return '来源已脱敏/销毁，不召回'
    const kind = recordFactKind(record)
    if (kind === 'joke') return '玩笑（joke），不当事实召回'
    if (kind === 'hypothesis') return '假设（hypothesis），不当事实召回'
    if (kind === 'changed') return '已变更旧值，不召回为现状'
    if (kind === 'mood' && !factKindRecallable(record, now)) return '临时情绪已过期'
    if (!['active', 'archived'].includes(record.lifecycle)) return '未生效（' + (record.lifecycle || '未知状态') + '），不召回'
    if (!canRecallMemory(record, assistantId, privacyContext, sessionId)) return '隐私/归属门挡下（私密等级或非本助手）'
    if (EXPLICIT_BOUNDARY.test(text) && (record.category === '相处潜规则' || record.channel === 'relationship'))
      return '本轮明确拒绝相处规则注入'
    return ''
  }
  const excluded = []
  const candidates = records.filter(record => {
    const reason = excludedReason(record)
    if (reason) { excluded.push({ id: record.id, title: String(record.title || ''), channel: '', score: 0, reason }); return false }
    return true
  }).map(record => {
    // 摘要+正文都查：摘要改述掉关键词（听歌设备）时正文（蓝牙耳机）
    // 还能命中，旧版只查 summary??content 二选一。
    const value = (record.title + '\n' + (record.summary || '') + '\n' + (record.content || '')).normalize('NFKC').toLowerCase()
    const keywordWords = String(record.keywords || '').normalize('NFKC').toLowerCase().split(/[,，、\s]+/).filter(word => word.length >= 2 && !isGenericRecallTerm(word) && text.includes(word))
    const keyword = keywordWords.length
    // 数字按完整数字串精确命中：查 48291 不命中 148291/48292 的子串；全角已 NFKC 归一。
    const numbers = new Set(numericTokens(value))
    const isNumeric = term => /^\d+(?:\.\d+)?$/.test(term)
    // 情绪词本身不算话题相关（P1-12 连带）：「我今天很难过」不能靠
    // 难过/委屈词面把旧难过记忆顶进来，情绪只加权（emotionScore）；
    // 有实质话题词（考试/耳机）时照常召回。旧版靠今天硬锁掩盖此洞。
    const EMOTION_TERMS = new Set(['难过','委屈','想哭','伤心','失落','生气','愤怒','火大','恼火','焦虑','紧张','害怕','担心','开心','高兴','快乐','兴奋','孤单','孤独','寂寞'])
    // 日常高频词（工作/吃饭/火锅）闲聊随口提不算话题证据，真问
    // （问句/明确追忆/短话题）时照常计。
    const DAILY_TERMS = new Set(['工作','上班','吃饭','火锅','睡觉','好忙','好累','忙碌','加班','下班','起床','洗澡','出门','回家'])
    const dailyCounts = asksTopicQuestion(text) || asksExplicitRecall(text) || focusedQuery
    const matchedTerms = terms.filter(term => !EMOTION_TERMS.has(term) && !isGenericRecallTerm(term) &&
      (dailyCounts || !DAILY_TERMS.has(term)) &&
      (isNumeric(term) ? numbers.has(term) : value.includes(term)))
    const matches = matchedTerms.length
    // 实质命中去重计数：关键词字段与正文撞同一个词只算一处——闲聊
    // 随口提「工作」，keywords 含工作+正文含工作旧版算强证据连塞
    // 7 条；真话题问句（护照呢/耳机找到了吗）单命中仍放行。
    // 相邻 bigram 折叠成一个概念：回声式摘要「工作好忙晚上想吃火锅」
    // 与问句整段重叠时，工作/作好/好忙是同一概念不是三处证据。
    const positions = [...new Set(matchedTerms.map(term => subject.indexOf(term)).filter(i => i >= 0))].sort((a, b) => a - b)
    const synonymHits = matchedTerms.filter(term => subject.indexOf(term) < 0).length
    let concepts = 0, lastPos = -10
    for (const pos of positions) { if (pos - lastPos > 1) concepts++; lastPos = pos }
    concepts += Math.min(1, synonymHits)
    const distinctHits = Math.max(concepts, new Set(keywordWords).size ? concepts + (keywordWords.some(w => !matchedTerms.includes(w)) ? 1 : 0) : concepts)
    // 长关键词整词命中（航班改签）本身就是强话题，不按单词面弱命中挡。
    if (!dailyCounts) { for (let i = keywordWords.length - 1; i >= 0; i--) if (DAILY_TERMS.has(keywordWords[i])) keywordWords.splice(i, 1) }
    const strongKeyword = keywordWords.some(word => word.length >= 4 && !/^(工作|吃饭|睡觉|手机|最近|今天|明天|安排|事情)/u.test(word))
    const exactNumeric = terms.some(term => isNumeric(term) && numbers.has(term))
    const similarity = vector && record.embedding && (record.embedModel === model || (!record.embedModel&&!String(model||'').startsWith('qj-vector:'))) ? cosine?.(vector,record.embedding) || 0 : 0
    const tier = memoryRecallTier(record,now)
    const slow = tier==='archived'||tier==='fading'||record.manualArchive
    const direct = slow && hasDirectMemoryTopic(record,text,similarity)
    const strong = keyword > 0 || matches >= 3 || similarity >= 0.6 || exactNumeric
    const lastRecalled = Date.parse(record.lastRecalledAt || '') || 0
    // 强相关不再无条件豁免冷却：同一旧事刚注入过、他又没明确问旧事时，
    // 连轮重复注入正是「老重复提旧事」的来源；明确问（记得/上次/以前）
    // 或记录在注入后更新过，照常浮现。
    // 显式问旧事统一词表：昨天/前天/上周/那天与记得/上次同级豁免冷却。
    const explicitAsk = asksExplicitRecall(text)
    const updatedAfterRecall = (Date.parse(record.updatedAt || '') || 0) > lastRecalled
    // 统一注入冷却账本（群聊注入也记这里）：群里刚提过的记忆，
    // 私聊 2 小时内不再原样塞；明确问旧事豁免，更新过不挡。
    const ledgerAt = Number(cooldownMap?.['memory:' + record.id]) || 0
    const ledgerCooling = ledgerAt > 0 && ledgerAt <= now && now - ledgerAt < 2 * 3600000 &&
      !((Date.parse(record.updatedAt || '') || 0) > ledgerAt)
    // 自主回合不被用户冷却挡、也不烧冷却（记账侧由调用方跳过）。
    // 证据/ambient 分账（Lapis 借鉴1）：话题真命中（关键词/多词面/
    // 向量≥0.5/数字精确）或明确追忆是证据线，冷却只挡紧邻上一轮
    // （horizon=1，30 分钟内连轮不原样重复），不再 2 小时硬排除；
    // 无证据保底浮现（ambient）才吃满 2 小时冷却且每轮上限 1 条。
    const evidence = explicitAsk || genericAsk || strongKeyword || distinctHits >= 2 || similarity >= 0.5 || exactNumeric ||
      ((asksTopicQuestion(text)||focusedQuery) && distinctHits >= 1)
    // sensitive/L2 的话题命中（证据线口径）：关键词字段命中、多词面
    // 命中、数字精确、语义强相似、慢层直达话题，或明确追忆/话题
    // 问句 + 至少一处词面命中（「我工资现在多少」「尾号是多少」）。
    // 泛问昨天（explicitAsk 但零词面）不算，不借泛问带出敏感值；
    // 随口提及只沾一个词面也不算，ambient 仍受控。
    const topicHit = keyword > 0 || matches >= 2 || exactNumeric || similarity >= 0.6 ||
      direct || ((explicitAsk || asksTopicQuestion(text)) && matches >= 1)
    // 群聊分账：DB lastRecalledAt 不分发言者，甲刚注入过的记忆不能
    // 挡乙（230 回归残留通道）；群聊只认按发言者分的本地账本。
    const injectedAt = ignoreDbRecall ? ledgerAt : Math.max(lastRecalled, ledgerAt)
    const horizonMs = evidence ? 30 * 60000 : 2 * 3600000
    // 证据+话题问句（「耳机找到了吗」）直接豁免 horizon，与中期/事件/
    // 历史路同一口径（P1-10）；只是提及仍挡紧邻一轮防连轮重复。
    const recentlyInjected = !ignoreCooldown && !explicitAsk &&
      !(evidence && asksTopicQuestion(text) && now - injectedAt >= 5 * 60000) &&
      injectedAt > 0 && now - injectedAt < horizonMs &&
      !((Date.parse(record.updatedAt || '') || 0) > injectedAt)
    const penalty = (Date.parse(record.cooldownUntil) > now && !ignoreCooldown ? 0.25 : 1) *
      recallCooldownFactor(ignoreDbRecall ? {...record, lastRecalledAt: null} : record, now, ignoreCooldown || (strong && explicitAsk))
    const weight = tier==='fading'?0.4:tier==='archived'?0.35:1
    const time = Date.parse(record.source?.occurredAt || record.occurredAt || record.updatedAt || record.createdAt) || 0
    const emotional = moods.some(key => emotionTerms[key].test(value) || record.emotion?.primaryEmotion === key)
    const primary = affinity(record.emotion?.primaryEmotion)
    const secondary = affinity(record.emotion?.secondaryEmotion)
    const intensity = Number(record.emotion?.emotionIntensity) || 3
    const emotionScore = (primary * 2 + secondary * 1.25) * (0.8 + intensity * 0.08) + (emotional ? 0.6 : 0)
    const stable = tier === 'pinned' || record.category === '相处潜规则' || record.channel === 'relationship'
    const unfinished = hasUnresolvedMemoryWork(record)
    const importance = (tier === 'pinned' ? 1.2 : 1) * (IMPORTANT_CATEGORIES.has(record.category) ? 1.15 : 1) * (unfinished ? 1.1 : 1)
    return {record, tier, slow, direct, penalty, weight, keyword, matches, distinctHits, strongKeyword, exactNumeric, similarity, time, emotionScore, primary, secondary, strong, evidence, topicHit, lastRecalled, recentlyInjected,
      stable, unfinished, importance, timeFactor: recallTimeFactor(time, now)}
  })
  const hits = [], seen = new Set()
  let ambientUsed = 0 // ambient 全轮上限 1（跨通道）
  const bestScore = new Map(), budgetSkipped = new Set()
  let remaining = budget
  const perItem = Math.max(24,Math.floor(budget / 10))
  const pick = (channel, quota, rank, reason) => {
    // 敏感门控（221 整合）：sensitive/L2 只允许话题明确命中（证据线
    // topicHit，不限于 keywords 字段）时进 facts 通道，
    // stable/recent/unfinished 等主动/ambient 通道一律不带。
    // stable 背景无关时冷却挡下；与本轮话题真相关时照常浮现
    // （相处规则在相关话题里不能缺席），其余通道冷却一律挡。
    const ranked = candidates.filter(item=>(!item.recentlyInjected ||
      (channel==='stable' && (item.keyword>0 || item.matches>0 || item.similarity>=0.35))) &&
      (!timeRange || channel==='stable' || (item.time>=timeRange.from && item.time<timeRange.to)) &&
      (!item.slow||(channel==='facts'&&item.direct)) &&
      sensitiveRecallAllowed(item.record, {channel, keywordHit:item.keyword>0, topicHit:item.topicHit}))
      .map(item => ({item,score:rank(item)*item.penalty*item.weight}))
      .filter(({score}) => score > 0).sort((a,b)=>b.score-a.score || a.item.lastRecalled-b.item.lastRecalled || b.item.time-a.item.time || a.item.record.id.localeCompare(b.item.record.id))
    for (const {item,score} of ranked) {
      const prior = bestScore.get(item.record.id)
      if (!prior || score > prior.score) bestScore.set(item.record.id, {channel, score})
    }
    let used = 0
    for (const {item,score} of ranked) {
      if (used >= quota) break
      // ambient 每轮上限 1 条：无证据保底浮现不连塞，证据线不受限。
      if (!item.evidence && channel !== 'stable' && ambientUsed >= 1) continue // stable 常驻配额2是顾惟定版，不被 ambient 上限覆盖
      const {record,tier,penalty} = item
      if (seen.has(record.id)) continue
      let content = render?.(record) ?? record.summary ?? record.content
      if (!content) continue
      if (encoder.encode(content).length > perItem) {
        const chars = Array.from(content)
        let size = 0, end = 0
        while (end < chars.length && (size += encoder.encode(chars[end]).length) <= perItem - 5) end++
        content = chars.slice(0,end).join('') + '…'
      }
      const tokens = encoder.encode(content + '\n\n').length
      // 预算预留：非 facts 通道不能花掉给强相关 facts 留的份额，
      // 弱 recent/stable 不把昨天/强相关材料挤出预算。
      const reserve = channel === 'facts' ? 0 : quotas.facts * perItem
      if (!content || tokens > remaining - reserve) { budgetSkipped.add(record.id); continue }
      hits.push({record, channel, tier, penalty, content, tokens,
        reason:{...reason(item), lane:item.evidence?'evidence':'ambient', score:Math.round(score*1000)/1000, similarity:item.similarity,
          timeFactor:Math.round(item.timeFactor*1000)/1000, importance:item.importance,
          unfinished:item.unfinished, cooldownPenalty:penalty}})
      seen.add(record.id)
      remaining -= tokens
      used++
      if (!item.evidence && channel !== 'stable') ambientUsed++
    }
  }
  // 反复提及只加权：已相关时按衰减后的 repeatWeight 加分（全链路只此一处），
  // 单独不把无关记忆顶上来。语义相似 ≥0.35 起计分，同义扩展靠向量。
  const factual = item => { const base = item.keyword * 2 + item.matches + (item.similarity >= 0.35 ? item.similarity * 2 : 0)
    return base > 0 ? base + decayedRepeatWeight(item.record, now) : base }
  // 情绪共鸣只加权、不能单独顶进：今天难过不等于要塞一条无关的
  // 旧难过记忆。必须先有词面/语义相关，情绪才参与排序。
  const relevant = item => item.keyword > 0 || item.matches > 0 || item.similarity >= 0.35
  // 配额装载顺序 stable→unfinished→recent→facts（通道配额语义不变），
  // 预算靠 pick 内的 facts 预留保强相关/昨天材料不被弱通道挤掉。
  const stableCount = candidates.filter(item => item.stable).length
  pick('stable', quotas.stable, item => {
    if (!item.stable) return 0
    if (stableCount <= quotas.stable && factual(item) <= 0 && item.lastRecalled && now - item.lastRecalled < DAY) return 0
    return (item.tier === 'pinned' ? 2 : 1) + factual(item) * 0.5
  },
    item => ({stable:true, pinned:item.tier === 'pinned', relationship:item.record.category === '相处潜规则' || item.record.channel === 'relationship'}))
  pick('unfinished', quotas.unfinished, item => item.unfinished && relevant(item) && (item.strongKeyword || item.distinctHits >= 2 || item.similarity >= 0.35 || focusedQuery || asksTopicQuestion(text) || asksExplicitRecall(text))
    ? (0.5 + factual(item)) * item.timeFactor * item.importance : 0,
    () => ({unfinished:true}))
  // 泛问昨天/前天/最近（无实质话题词）：记忆层也要兜底——旧版
  // relevant() 恒 false，泛问只靠中期+历史，摘要没整理到就整段空。
  // 按时间范围取最新几条（配额内），与中期/原话互补不重复占满。
  pick('recent', genericAsk ? Math.min(quotas.recent, 3) : quotas.recent, item => {
    if (!item.time || item.time > now || now - item.time > 7*DAY) return 0
    if (genericAsk && timeRange && item.time >= timeRange.from && item.time < timeRange.to)
      return (1 + item.importance + (1 - (now - item.time) / (7 * DAY)) * 0.5)
    if (genericAsk && !timeRange && now - item.time <= 3 * DAY)
      return (1 + item.importance + (1 - (now - item.time) / (7 * DAY)) * 0.5)
    if (!relevant(item)) return 0
    // 弱单命中（闲聊随口提「工作」撞上近期记录一个词）不进近期通道
    // 连塞 4 条轮换——那是「老提旧事」噪声源。真问（话题问句/明确
    // 追忆）或强命中（关键词/≥2 实质词/语义）照常；48h 内新事实
    // 单命中且是问句也放行（「护照呢」）。
    const weakSingle = !(item.strongKeyword || item.distinctHits >= 2 || item.similarity >= 0.35 || item.exactNumeric)
    if (weakSingle && !focusedQuery && !asksExplicitRecall(text) && !asksTopicQuestion(text)) return 0
    return ((item.record.source?.sessionId === sessionId ? 2 : 1) + (1-(now-item.time)/(7*DAY))
      + Math.min(2,factual(item))*0.25 + item.emotionScore*0.15) * item.importance
  }, item => ({sameSession:item.record.source?.sessionId === sessionId, occurredAt:item.time}))
  // 语义历史 3：关键词/≥2 词面/向量强相似/慢层直达话题才进，
  // 情绪只加权不能单独顶进；明确时间范围（昨天）加权优先。
  const factsRank = item => {
    if (item.direct) return Math.max(1,factual(item)) * item.timeFactor
    // topicHit+单词面：明确话题问句（「尾号是多少」）只沾一处词面也
    // 是真在问这件事，计分门与敏感门同一口径，不放行了又计零分。
    if (!(item.strongKeyword||item.distinctHits>=2||item.exactNumeric||(item.similarity>=0.5&&(asksTopicQuestion(text)||asksExplicitRecall(text)||focusedQuery||item.distinctHits>=1))||((asksExplicitRecall(text)||asksTopicQuestion(text)||focusedQuery)&&item.distinctHits>=1))) return 0
    const yesterdayBoost = timeRange && item.time >= timeRange.from && item.time < timeRange.to ? 1.5 : 1
    return (factual(item) + (item.exactNumeric?2:0) + item.emotionScore*0.4) * item.timeFactor * item.importance * yesterdayBoost
  }
  pick('facts', quotas.facts, factsRank, item => ({keywords:item.keyword, lexical:item.matches, emotions:[...cues,...moods], primaryMatch:item.primary, secondaryMatch:item.secondary}))
  // 只扣掉本轮本可命中的事实因冷却而暂不重复时的真实来源。
  // 否则预检/跨窗原话可能绕过冷却，反而让更旧的来源抢答案。
  const cooledSourceIds = [...new Set(candidates.filter(item=>!seen.has(item.record.id)&&item.recentlyInjected&&item.topicHit&&
    (!timeRange||(item.time>=timeRange.from&&item.time<timeRange.to))&&(!item.slow||item.direct)&&
    sensitiveRecallAllowed(item.record,{channel:'facts',keywordHit:item.keyword>0,topicHit:item.topicHit})&&factsRank(item)>0)
    .flatMap(({record})=>[record.source?.startMessageId,record.source?.endMessageId,...(record.sourceMessageIds||[])])
    .filter(Boolean).map(String))]
  // 调试用过滤原因：没选上的候选为什么没选上（G3 面板消费）。
  const filtered = candidates.filter(item => !seen.has(item.record.id)).map(item => {
    const best = bestScore.get(item.record.id)
    const reason = item.recentlyInjected ? '刚注入过，冷却中（明确问旧事可豁免）'
      : timeRange && !(item.time>=timeRange.from && item.time<timeRange.to) ? '不在问句指定时间范围内'
      : isSensitiveMemory(item.record) && !item.topicHit ? '敏感记忆：话题未明确命中，不进主动/近期通道'
      : item.slow && !item.direct ? '慢层（归档/淡忘）且无直达话题'
      : budgetSkipped.has(item.record.id) ? '召回预算不足'
      : best ? '配额已满或排序靠后（' + best.channel + '）'
      : '相关性不足（宁缺不凑）'
    return {id:item.record.id, title:String(item.record.title || ''), channel:best?.channel || '', score:best ? Math.round(best.score*1000)/1000 : 0, reason}
  }).sort((a,b)=>b.score-a.score).slice(0,50)
  // hits（候选命中）≠ selected（真注入）：候选含配额/预算/冷却没选上的，
  // 调试面板分开看，不再同一数组冒充两边。
  const candidateHits = candidates.map(item => {
    const best = bestScore.get(item.record.id)
    return { id: item.record.id, title: String(item.record.title || ''),
      channel: best?.channel || '', score: best ? Math.round(best.score * 1000) / 1000 : 0,
      selected: seen.has(item.record.id) }
  }).filter(row => row.score > 0 || row.selected)
    .sort((a, b) => b.score - a.score).slice(0, 40)
  return {hits, candidateHits, cooledSourceIds, tokens:budget-remaining, terms, quota:quotas,
    filtered: [...filtered, ...excluded].slice(0, 60)}
}
