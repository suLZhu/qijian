import { canRecallMemory } from './memoryPrivacy.mjs'
import { EXPLICIT_BOUNDARY } from './dreamRules.mjs'
import { eligibleForRecall, memoryRecallTier } from './memoryActivity.mjs'
import { hasDirectMemoryTopic } from './memoryFade.mjs'

const DAY = 86400000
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

export function selectMemoryRecall(records, query, { now = Date.now(), vector, cosine, model, sessionId, budget = 2000, render, queryEmotion, assistantId, privacyContext } = {}) {
  const text = String(query).toLowerCase().slice(0, 500)
  // Remove retrospective filler for lexical matching without erasing the
  // current user's full question, mood or privacy cues.
  const subject=text.replace(/(?:就是|我|你)?(?:以前|之前|上次|上回|前阵子|前些天)(?:我|你|跟|和|还|又){0,7}(?:说过|讲过|提过|聊过|聊的|提的|说的)?(?:的那个|那个|的)?|你(?:还)?记得(?:我)?|是什么来着|是什么|什么来着|那个/gu,' ')
  const words = subject.match(/[\p{L}\p{N}]+/gu) || []
  const terms = [...new Set(words.flatMap(word => {
    if (word.length < 2) return []
    if (!/[\u3400-\u9fff]/u.test(word) || word.length <= 3) return [word]
    return Array.from({length:Math.min(32, word.length - 1)}, (_, index) => word.slice(index,index+2))
  }))].slice(0,40)
  const moods = Object.keys(emotionTerms).filter(key => emotionTerms[key].test(text))
  const cues = Object.keys(tensionTerms).filter(key=>tensionTerms[key].test(text))
  const affinity = tag => !tag || tag === '平淡' ? 0 : cues.includes(tag) ? 1 : tag === queryEmotion?.primaryEmotion ? 0.55 : tag === queryEmotion?.secondaryEmotion ? 0.4 : 0
  const candidates = records.filter(record => canRecallMemory(record,assistantId,privacyContext,sessionId) && eligibleForRecall(record) && !(EXPLICIT_BOUNDARY.test(text) && (record.category === '相处潜规则' || record.channel === 'relationship'))).map(record => {
    const value = (record.title + '\n' + (record.summary ?? record.content)).toLowerCase()
    const keyword = String(record.keywords || '').toLowerCase().split(/[,，、\s]+/).filter(word => word.length >= 2 && text.includes(word)).length
    const matches = terms.filter(term => value.includes(term)).length
    const similarity = vector && record.embedding && (record.embedModel === model || (!record.embedModel&&!String(model||'').startsWith('qj-vector:'))) ? cosine?.(vector,record.embedding) || 0 : 0
    const tier = memoryRecallTier(record,now)
    const slow = tier==='archived'||tier==='fading'||record.manualArchive
    const direct = slow && hasDirectMemoryTopic(record,text,similarity)
    const penalty = Date.parse(record.cooldownUntil) > now ? 0.25 : 1
    const weight = tier==='fading'?0.4:tier==='archived'?0.35:1
    const time = Date.parse(record.source?.occurredAt || record.occurredAt || record.updatedAt || record.createdAt) || 0
    const emotional = moods.some(key => emotionTerms[key].test(value) || record.emotion?.primaryEmotion === key)
    const primary = affinity(record.emotion?.primaryEmotion)
    const secondary = affinity(record.emotion?.secondaryEmotion)
    const intensity = Number(record.emotion?.emotionIntensity) || 3
    const emotionScore = (primary * 2 + secondary * 1.25) * (0.8 + intensity * 0.08) + (emotional ? 0.6 : 0)
    return {record, tier, slow, direct, penalty, weight, keyword, matches, similarity, time, emotionScore, primary, secondary}
  })
  const hits = [], seen = new Set()
  let remaining = budget
  const perItem = Math.max(24,Math.floor(budget / 13))
  const pick = (channel, quota, rank, reason) => {
    const ranked = candidates.filter(item=>!item.slow||(channel==='facts'&&item.direct)).map(item => ({item,score:rank(item)*item.penalty*item.weight}))
      .filter(({score}) => score > 0).sort((a,b)=>b.score-a.score || b.item.time-a.item.time || a.item.record.id.localeCompare(b.item.record.id))
    let used = 0
    for (const {item} of ranked) {
      if (used >= quota) break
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
      if (!content || tokens > remaining) continue
      hits.push({record, channel, reason:reason(item), tier, penalty, content, tokens})
      seen.add(record.id)
      remaining -= tokens
      used++
    }
  }
  const factual = item => item.keyword * 2 + item.matches + (item.similarity >= 0.35 ? item.similarity : 0)
  pick('pinned',4,item=>item.tier === 'pinned' ? 1 + factual(item) : 0,()=>({pinned:true}))
  pick('facts',3,item=>item.direct?Math.max(1,factual(item)):factual(item),item=>({keywords:item.keyword, lexical:item.matches, similarity:item.similarity}))
  pick('recent',2,item=>{
    if (!item.time || item.time > now || now - item.time > 7*DAY) return 0
    return (item.record.source?.sessionId === sessionId ? 2 : 1) + (1-(now-item.time)/(7*DAY))
  },item=>({sameSession:item.record.source?.sessionId === sessionId, occurredAt:item.time}))
  pick('emotion',2,item=>item.emotionScore ? item.emotionScore + Math.min(2,factual(item))*0.2 : 0,item=>({emotions:[...cues,...moods],primaryMatch:item.primary,secondaryMatch:item.secondary}))
  pick('relationship',2,item=>item.record.category === '相处潜规则' || item.record.channel === 'relationship' ? 1 + factual(item) : 0,()=>({relationship:true}))
  return {hits, tokens:budget-remaining}
}
