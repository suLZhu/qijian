// 上下文压缩：保留较早对话的有限原文摘录，并按当前话题检索遗漏内容。
//
// 设计目标（避免「压缩后失忆」）：
//   1. 原文永不删除：只把早段总结进 conversation.summary，messages 仍完整保留；
//   2. 摘录之后的消息原样带上；摘录只覆盖部分内容，未被选中的原文仍可检索；
//   3. AI 可以回顾：摘要会作为 system 消息注入，同时提供 conversation_search 工具，
//      需要核对原话时按关键词检索当前助手的所有会话。
//
// 纯函数放这里，React/网络/存储都不依赖，可直接单测。

import { conversationTextWithVoice } from './assistantVoiceDelivery.mjs'
import { asksExplicitRecall } from './explicitRecall.mjs'
import { historyMatchExcerpt } from './historyIndex.mjs'

export const CONTEXT_LIMITS = {
  maxMessages: 24,   // 超过这个条数就考虑压缩
  keepMessages: 14,  // 压缩后至少保留的最近消息数
  maxChars: 16000,   // 最近消息的字数预算；超了就从最旧的开始多压几条
}

export const LEAN_HISTORY_LIMITS={messages:12,chars:6000,perMessage:2000}
const OMITTED_TEXT='\n【较早消息过长，中段未随本次请求发送；原文仍保留】\n'

// 缓存分块滞后：窗口起点向下取整到 8 条一块。滑动窗口每轮起点都挪 2 条，
// 历史前缀永远命中不了；分块后起点连着约 4 轮不动，历史只在尾部追加，
// 整段可命中，代价是窗口最多多带 7 条（多带的是缓存价，不是全价）。
export const WINDOW_CHUNK=8
export function chunkedStart(start,extraCharsOk=true){
  if(!extraCharsOk||start<WINDOW_CHUNK)return start
  return Math.floor(start/WINDOW_CHUNK)*WINDOW_CHUNK
}

// Bound both retained messages and long text before the model request. The
// source array, newer message, stored archives and image parts are untouched.
export function leanHistoryStart(history) {
  const list=Array.isArray(history)?history:[]
  let start=list.length,total=0
  while(start>0&&list.length-start<LEAN_HISTORY_LIMITS.messages){
    const length=Math.min(LEAN_HISTORY_LIMITS.perMessage,conversationTextWithVoice(list[start-1]).length)
    if(total+length>LEAN_HISTORY_LIMITS.chars)break
    total+=length
    start--
  }
  const chunked=chunkedStart(start)
  if(chunked<start){
    // 分块多带的消息总量最多抵一条长消息（perMessage）：旧的 1.5 倍
    // 放宽在长消息窗口把轻量体积撑到标准的 82.5%，轻量名存实亡；
    // 短消息分块多带几条仍远低于此线，前缀缓存不受影响。
    let extra=0
    for(let i=chunked;i<start;i++)extra+=Math.min(LEAN_HISTORY_LIMITS.perMessage,conversationTextWithVoice(list[i]).length)
    if(total+extra>LEAN_HISTORY_LIMITS.chars+LEAN_HISTORY_LIMITS.perMessage)return start
  }
  return chunked
}

function clipHistoryText(text,budget){
  if(text.length<=budget)return text
  if(budget<=OMITTED_TEXT.length)return text.slice(0,budget)
  const bodySize=budget-OMITTED_TEXT.length
  const head=Math.ceil(bodySize*0.65)
  const tail=bodySize-head
  return text.slice(0,head)+OMITTED_TEXT+(tail>0?text.slice(-tail):'')
}
export function clipLeanHistoryContent(content) {
  let left=LEAN_HISTORY_LIMITS.perMessage
  if(typeof content==='string')return clipHistoryText(content,left)
  if(!Array.isArray(content))return content
  return content.flatMap(part=>{
    if(part?.type!=='text'||typeof part.text!=='string')return [part]
    if(left<=0)return []
    const text=clipHistoryText(part.text,left)
    left-=text.length
    return [{...part,text}]
  })
}

// Detail questions are common without an explicit verb like “search”.
export const asksForCurrentDetail=text=>/(?:哪(?:几|[一二三四五六七八九十]|[1-9])个字|(?:上次|刚才|之前|前面|以前|那次|昨天|前天|那天).{0,20}(?:写的|叫什么|用什么颜色)|原话是什么|写的是什么来着)/u.test(String(text||'').slice(0,180))

export function asksForOlderChat(text) {
  // 统一词表：昨天/前天/上周/那天明确问过去，与记得/上次同级触发 lookup 与未完成提示。
  return asksForCurrentDetail(text)||asksExplicitRecall(text)||/回忆|翻.{0,5}(?:记录|以前|原话|聊天)|查.{0,6}(?:记录|以前|原话|聊天|前情)|前情|说过什么|原话|(?:之前|以前|上次|上回|前阵子).{0,12}(?:约定|说过|提过|聊过|聊的|讲过|提的)|那次.{0,8}(?:说|聊|约|发生)|\b(?:remember|recall|search chat|last time)\b/iu.test(String(text||'').slice(0,500))
}

function textLen(message) {
  return conversationTextWithVoice(message).length
}

function totalChars(list) {
  return list.reduce((sum, message) => sum + textLen(message), 0)
}

/**
 * 需要压掉最旧的多少条？
 * 返回 { needed, cut }：cut=0 表示这一段不需要压缩。
 */
export function planCompaction(history, limits = {}) {
  const list = Array.isArray(history) ? history.filter(item => item && typeof item === 'object') : []
  const maxMessages = Math.max(4, Number(limits.maxMessages) || CONTEXT_LIMITS.maxMessages)
  const keepMessages = Math.min(maxMessages, Math.max(1, Number(limits.keepMessages) || CONTEXT_LIMITS.keepMessages))
  const maxChars = Math.max(1000, Number(limits.maxChars) || CONTEXT_LIMITS.maxChars)
  if (!list.length) return { needed: false, cut: 0 }
  if (list.length <= maxMessages && totalChars(list) <= maxChars) return { needed: false, cut: 0 }
  let cut = Math.max(0, list.length - keepMessages)
  let suffixChars = totalChars(list.slice(cut))
  // 字数也超预算：从最旧的开始多压几条，但始终至少留一条。
  while (cut < list.length - 1 && suffixChars > maxChars) {
    suffixChars -= textLen(list[cut])
    cut += 1
  }
  // 分块滞后（见 chunkedStart）：cut 连着约 4 轮不动，摘要摘录与历史起点
  // 保持稳定可命中；多留的字数超过预算 1.5 倍时不分块。
  const chunked = chunkedStart(cut)
  if (chunked > 0 && chunked < cut && totalChars(list.slice(chunked)) <= maxChars * 1.5) cut = chunked
  return cut > 0 ? { needed: true, cut } : { needed: false, cut: 0 }
}

const SUMMARY_SYSTEM = [
  '你是对话压缩器。把「已有摘要」和「新增旧对话」合并成一份前情提要，供后续继续聊天时参考。',
  '要求：',
  '1. 保留人物、关系、约定、时间、数字、地点、未完成的事、重要偏好与情绪；',
  '2. 不要编造，不要评价，不要写「用户说/助手说」的流水账；',
  '3. 用紧凑的条目或短段落，控制在 400–800 字；',
  '4. 只输出摘要正文，不要解释，不要加「摘要：」前缀。',
].join('\n')

/**
 * 构造压缩请求的 messages。已有摘要会和新增旧对话一起给模型合并。
 * 从最新往回取，保证最近的细节优先进入预算。
 */
export function buildSummaryPrompt(previousSummary, messages, { maxChars = 12000 } = {}) {
  const list = Array.isArray(messages) ? messages : []
  const lines = []
  let budget = maxChars
  for (let index = list.length - 1; index >= 0 && budget > 0; index--) {
    const message = list[index]
    const text = conversationTextWithVoice(message).trim()
    if (!text) continue
    const clipped = text.length > 1200 ? text.slice(0, 1200) + '…' : text
    const role = message.role === 'user' ? '用户' : message.role === 'assistant' ? '助手' : '系统'
    const line = role + '：' + clipped
    if (line.length > budget) break
    lines.unshift(line)
    budget -= line.length
  }
  return [
    { role: 'system', content: SUMMARY_SYSTEM },
    {
      role: 'user',
      content: (previousSummary ? '【已有摘要】\n' + previousSummary + '\n\n' : '')
        + '【新增旧对话】\n' + (lines.join('\n') || '（无）'),
    },
  ]
}

/** 注入请求的「前情提要」system 消息：告诉模型摘要覆盖了多少条，以及如何回顾原文。 */
export function buildSummarySystemMessage(summary, coveredMessages) {
  const count = Math.max(0, Number(coveredMessages) || 0)
  return [
    '【前情参考（更早的 ' + count + ' 条对话未逐条发送，内容可能只是部分摘录）】',
    String(summary || '').trim(),
    '',
    '需要核对原话或细节时，可以用 conversation_search 工具按关键词检索更早的对话。',
  ].join('\n')
}

// 数字字面与 historyIndex 同语义：NFKC 全半角归一后按最大数字串匹配，
// 123 不命中 1234、单个数字只命中独立数字串；中数混搜拆开计分，
// 两者都命中的排在只命中一边的之前。
const normRecall = text => String(text || '').normalize('NFKC').toLowerCase()
const isNumericTerm = term => /^\d+(?:\.\d+)?$/.test(term)
function termHits(normalizedContent, term) {
  if (isNumericTerm(term)) return new RegExp('(?<!\\d)' + term.replace('.', '\\.') + '(?!\\d)').test(normalizedContent)
  return normalizedContent.includes(term)
}
function recallTerms(query) {
  const raw = normRecall(query).trim()
  if (!raw) return []
  const terms = []
  const seen = new Set()
  const push = value => {
    const term = String(value || '').trim()
    if ((term.length < 2 && !isNumericTerm(term)) || seen.has(term)) return
    seen.add(term)
    terms.push(term)
  }
  for (const token of raw.split(/[\s，。！？、,.!?；;：:（）()【】“”"'<>]+/).filter(Boolean)) {
    for (const num of token.match(/\d+(?:\.\d+)?/g) || []) push(num)
    for (const seg of token.match(/[㐀-鿿]+/gu) || []) {
      push(seg)
      // 中文长句常会换个说法继续聊；补少量 2~4 字片段，提高“那个之前说过的事”召回率。
      if (seg.length > 4) {
        for (let size = 4; size >= 2 && terms.length < 18; size--) {
          for (let i = 0; i + size <= seg.length && terms.length < 18; i += Math.max(1, size - 1)) push(seg.slice(i, i + size))
        }
      }
    }
    if (!/[㐀-鿿]/u.test(token)) push(token)
    if (terms.length >= 18) break
  }
  return terms.slice(0, 18)
}

/**
 * 当前聊天窗的本地旧原文召回。
 * 只搜已经因为摘要/窗口预算而没有逐条发送的消息；纯同步、零网络，
 * 用于在长对话中自动把与本轮话题最相关的旧细节补回上下文。
 */
export function searchMessageList(messages, query, limit = 4) {
  const terms = recallTerms(query).map(term=>({lower:term,weight:term.length>=5?4:term.length>=3||(isNumericTerm(term)&&term.length>=2)?2:1}))
  if (!terms.length) return []
  const list = Array.isArray(messages) ? messages : []
  const hits = []
  const cap=Math.min(12,Math.max(1,Math.floor(Number(limit)||4)))
  // Walk newest first and keep only the best few snippets in memory.
  for (let index = list.length-1; index >= 0; index--) {
    const message = list[index]
    if (!message || (message.role !== 'user' && message.role !== 'assistant')) continue
    const content = String(message.content || '').trim()
    if (!content) continue
    const normalizedContent = normRecall(content)
    let score = 0
    for (const term of terms) if(termHits(normalizedContent,term.lower))score+=term.weight
    if(!score||(hits.length===cap&&score<=hits[cap-1].score))continue
    hits.push({
      index,
      id: message.id || '',
      role: message.role,
      at: message.at || '',
      content: historyMatchExcerpt(content,terms.map(term=>term.lower),query).content,
      score,
    })
    hits.sort((a,b)=>b.score-a.score||b.index-a.index)
    if(hits.length>cap)hits.pop()
  }
  return hits
}

/**
 * 通用原文检索。助手调用必须经由 searchCurrentConversation 限定到当前窗口。
 * 按关键词命中数排序，同分时较新的在前。
 */
export function searchHistory(conversations, person, query, limit = 6) {
  const text = normRecall(query).trim()
  if (!text) return []
  const terms = recallTerms(text).slice(0, 8)
  if (!terms.length) return []
  const list = Array.isArray(conversations?.[person]) ? conversations[person] : []
  const hits = []
  for (const conversation of list) { // 全部窗口含归档，不设上限
    const title = String(conversation?.title || '未命名会话')
    for (const message of conversation?.messages || []) {
      const content = String(message?.content || '')
      if (!content) continue
      const normalized = normRecall(content)
      const score = terms.reduce((count, term) => count + (termHits(normalized, term) ? 1 : 0), 0)
      if (!score) continue
      hits.push({
        id: message.id || '',
        conversationId: conversation.id,
        title,
        role: message.role,
        at: message.taskRunId || message.nonFactual ? '' : message.at || '',
        content: historyMatchExcerpt(content,terms,query).content,
        score,
      })
    }
  }
  hits.sort((a, b) => b.score - a.score || String(b.at).localeCompare(String(a.at)))
  return hits.slice(0, Math.min(20, Math.max(1, Number(limit) || 6)))
}

// The model tool cannot choose another window, even if given its ID in a query.
export function searchCurrentConversation({person,sessionId,history,query,limit}={}){
  if(!person||!sessionId||!Array.isArray(history))return []
  const current=history.filter(row=>row&&!row.nonFactual&&!row.taskRunId)
  // Always keep this search scoped to the supplied window. Use overlapping
  // Chinese terms for questions whose entire sentence is not in the source.
  const topic=String(query||'').replace(/(?:写的|说的)?(?:是)?哪(?:几|[一二三四五六七八九十]|[1-9])个字[？?]?$/u,'').trim()
  return searchMessageList(current,topic,limit??6).map(({id,role,at,content,score})=>({
    id:id||'',conversationId:sessionId,title:'当前窗口',role,at,content,score,
  }))
}

// 对被裁剪的原文保留开头的背景和最近的进展；摘录可以在本机随编辑重新生成。
export function conversationExcerpt(messages) {
  const list = (Array.isArray(messages) ? messages : []).filter(message => message && ['user','assistant'].includes(message.role) && conversationTextWithVoice(message).trim())
  const count = list.length
  const indexes = count <= 10 ? list.map((_,index)=>index) : [...new Set([0,1,2,...[1,2,3].map(i=>Math.floor(3 + i * (count - 7) / 4)),count-4,count-3,count-2,count-1])].sort((a,b)=>a-b)
  const lines = []
  let previous = -1
  for (const index of indexes) {
    if (index > previous + 1) lines.push('…')
    const message = list[index], content = conversationTextWithVoice(message).trim().replace(/\s+/g, ' ')
    const excerpt = content.length > 180 ? content.slice(0,110) + '…' + content.slice(-65) : content
    lines.push((message.role === 'user' ? '用户：' : '助手：') + excerpt)
    previous = index
  }
  return lines.join('\n')
}
