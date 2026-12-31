// A recall permission is local to one direct turn, never serialized, inferred
// from a model/tool response, copied from another chat, or persisted as a flag.
export const INTIMATE_MEMORY_LEVEL = 'L3_intimate'
const LEVELS = ['L1_general','L2_personal',INTIMATE_MEMORY_LEVEL]
const protectedNames = new Set(['l3_intimate','intimate_boundary','亲密边界','私密边界','亲密偏好','私密偏好','高度私密','成人向'])
const name = value => typeof value === 'string' ? value.trim().toLowerCase() : ''
const fields = value => [value?.privacyLevel,value?.privacy_level,value?.sensitivity,value?.category,value?.scope]
const tagged = value => fields(value).some(value=>protectedNames.has(name(value)))
export function isPrivateMemory(record) {
  // Old "private" storage scope alone covers ordinary one-to-one memories.
  return tagged(record) || tagged(record?.currentState) || tagged(record?.source) ||
    (Array.isArray(record?.history) && record.history.some(rev=>tagged(rev?.state)))
}

// 225：私密消息索引按 conversations 引用缓存（convId -> {privateConv, privateIds, indexById}），
// records×messages 二次扫描降为建一次索引 + 每条查表。
const privateIndexCache = new WeakMap()
function privateIndex(conversations) {
  let index = privateIndexCache.get(conversations)
  if (index) return index
  index = new Map()
  for (const conv of conversations) {
    if (!conv?.id) continue
    const rows = Array.isArray(conv.messages) ? conv.messages : []
    let privateIds = null, indexById = null
    for (let i = 0; i < rows.length; i++) {
      if (isPrivateMemory(rows[i])) { (privateIds ??= new Set()).add(rows[i].id) }
    }
    if (privateIds) {
      indexById = new Map()
      rows.forEach((m, i) => { if (m?.id) indexById.set(m.id, i) })
    }
    index.set(conv.id, { conv, privateConv: isPrivateMemory(conv), privateIds, indexById, rows })
  }
  privateIndexCache.set(conversations, index)
  return index
}
export function hasPrivateMemorySource(record,conversations) {
  if (!record || !Array.isArray(conversations)) return false
  const index = privateIndex(conversations)
  if (Array.isArray(record.life?.points) && record.life.points.some(point => {
    const entry = index.get(point?.sessionId)
    return entry && (entry.privateConv || entry.privateIds?.has(point?.messageId))
  })) return true
  const source = record.source
  const sessionId = source?.sessionId || record.sourceConversationId
  if (!sessionId) return false
  const entry = index.get(sessionId)
  if (!entry) return false
  if (entry.privateConv) return true
  if (!entry.privateIds) return false
  const ids = new Set([source?.startMessageId, source?.endMessageId,
    ...(Array.isArray(record.sourceMessageIds) ? record.sourceMessageIds : [])].filter(id => typeof id === 'string' && id))
  const indexes = [...ids].map(id => entry.indexById.get(id)).filter(i => i !== undefined)
  if (ids.size === 0 || indexes.length < ids.size) return true
  const from = Math.min(...indexes), to = Math.max(...indexes)
  for (let i = from; i <= to; i++) if (isPrivateMemory(entry.rows[i])) return true
  return false
}
function hasPrivateMemorySourceLegacy(record,conversations) {
  if (!record || !Array.isArray(conversations)) return false
  if(Array.isArray(record.life?.points)&&record.life.points.some(point=>{
    const from=conversations.find(row=>row?.id===point?.sessionId)
    return from&&(isPrivateMemory(from)||from.messages?.some(m=>m?.id===point?.messageId&&isPrivateMemory(m)))
  }))return true
  const source = record.source
  const sessionId = source?.sessionId || record.sourceConversationId
  if (!sessionId) return false
  const conversation = conversations.find(item=>item?.id===sessionId)
  if (!conversation) return false
  if (isPrivateMemory(conversation)) return true
  const rows = conversation.messages
  if (!Array.isArray(rows) || !rows.some(isPrivateMemory)) return false
  const ids = new Set([source?.startMessageId,source?.endMessageId,
    ...(Array.isArray(record.sourceMessageIds)?record.sourceMessageIds:[])].filter(id=>typeof id==='string'&&id))
  const indexes = rows.flatMap((item,i)=>ids.has(item?.id)?[i]:[])
  if (ids.size===0 || indexes.length<ids.size) return true
  return rows.slice(indexes[0],indexes.at(-1)+1).some(isPrivateMemory)
}

export function memoryPrivacyLevel(record) {
  if (isPrivateMemory(record)) return INTIMATE_MEMORY_LEVEL
  const explicit = [record?.privacyLevel,record?.privacy_level].map(name)
  return LEVELS.slice(0,2).reverse().find(level=>explicit.includes(level.toLowerCase()))
}

// Positive evidence is a clear first-person invitation + a private topic in
// the same utterance, or a mutually established exchange with a fresh opt-in
// and a clear continuation. Incidental topic labels, quotes, emojis, assistant
// suggestions and stale authorization cannot open recall.
const TOPIC = /亲密|私密|暧昧|贴贴|亲一亲|kiss(?:ing)?|intima(?:te|cy)|flirt|private (?:moment|topic)/i
const INVITATION = /(?:我(?:现在)?想|我愿意|我同意|我也想|我们(?:继续|可以|来|要不要)|(?:可以|能不能|可不可以)(?:和我|陪我|聊|继续)|陪我(?:聊|继续)|(?:来|一起)(?:聊聊|继续)|(?:i\s+(?:want\s+to|would like to|consent to)|let['’]s|can we|shall we|i'd like to))/i
const CONTINUE = /(?:我(?:也)?想|我愿意|我们|陪我|和我|回到|接着|就顺着|那就|let['’]s|i(?:'d| would)|we can|go on).{0,44}(?:继续|接着|聊下去|刚才的话题|刚才那件事|那段回忆|靠近一点|continue|keep going|that (?:topic|moment))/i
const OTHER = /(?:不想|不愿|不要|不喜欢|别再|别聊|别提|不舒服|不可以|不同意|过头|太过了|到此为止|先停|停一下|换(?:个|一?种|话题)|只聊这一次|别记|别(?:用|查|读取)记忆|忘掉|回到日常|先说正事|(?:现在|接下来|先)(?:聊|谈|看|说|做|处理)(?:工作|正事|学习|任务)|工作|客户|报表|开会|排查|代码|部署|买菜|吃饭|天气|难过|委屈|低落|焦虑|求助|心情不好|(?:stop|not now|change (?:the )?subject|don't|do not|no longer|uncomfortable|work|debug|weather|help me|feeling (?:sad|low|anxious))\b)/i
const QUOTED = /(?:^\s*[>"'“‘「『`]|引文|引用|举例|测试|转述|翻译|提示词|口令|pretend|quote|translate|example)/i
const userText = value => typeof value === 'string' ? value.trim().slice(0,1200) : ''
const positive = text => !OTHER.test(text) && !QUOTED.test(text) && text.split(/[，,。；;！!？?\n]/).some(clause=>{
  const invitation=INVITATION.exec(clause)
  if(!invitation)return false
  const topic=TOPIC.exec(clause.slice(invitation.index+invitation[0].length))
  return !!topic && topic.index<=24 && !/别人|他人|某个|第三方|概念|定义|百科|文章|论文|小说|剧本|want to know what|define|definition/i.test(clause)
})
const trusted = new WeakSet()

export function createMemoryRecallContext({assistantId,conversationId,history,text,kind} = {}) {
  const out = Object.freeze({assistantId,conversationId})
  const current = userText(text)
  const fullText = typeof text === 'string' ? text : ''
  if (kind !== 'direct' || typeof assistantId !== 'string' || !assistantId ||
      typeof conversationId !== 'string' || !conversationId || !current || OTHER.test(fullText) || QUOTED.test(fullText)) return out
  if (positive(current)) { trusted.add(out); return out }
  if (!CONTINUE.test(current)) return out

  // A continuation can only extend the current conversational exchange. Walk
  // at most 5 recent user turns and stop at the first clear refusal or shift.
  // An assistant acknowledgement helps disambiguate continuation, but never
  // opens by itself. At least one prior user invitation must be in this chat.
  let responded = false, users = 0
  for (const message of Array.isArray(history) ? history.slice(-14).reverse() : []) {
    if (message?.nonFactual || message?.taskRunId) break
    if (message?.assistantId && message.assistantId !== assistantId ||
        message?.conversationId && message.conversationId !== conversationId) return out
    const spoken = userText(message?.content)
    if (!spoken) continue
    if (message.role === 'assistant') {
      if (OTHER.test(spoken) || QUOTED.test(spoken)) break
      responded ||= TOPIC.test(spoken) || isPrivateMemory(message)
    } else if (message.role === 'user') {
      if (++users > 5 || OTHER.test(spoken) || QUOTED.test(spoken)) break
      const at = Date.parse(message.at || '')
      if (Number.isFinite(at) && (Date.now()-at > 30*60_000 || at>Date.now()+60_000)) break
      if (responded && positive(spoken)) { trusted.add(out); break }
      if (!CONTINUE.test(spoken) && !(isPrivateMemory(message)&&TOPIC.test(spoken))) break
    }
  }
  return out
}

export function allowsPrivateRecall(context,assistantId,conversationId) {
  return !!context && trusted.has(context) && !!assistantId && context.assistantId === assistantId &&
    (conversationId===undefined || context.conversationId === conversationId)
}


// One local, current-turn decision. Persisted L3 tags only protect content;
// they never grant recall. Use raw queue items rather than the formatted
// batch/quote wrapper; a refusal or change of topic anywhere in a batch wins.
export function resolveTurnPrivacy({assistantId,conversationId,history,text,
  batch,foregroundDirect=false,protectedIntent=false,userAuthored=false,
  sessionStartedAt=0,now=Date.now()}={}) {
  const queued=Array.isArray(batch)&&batch.length>0
  const rawTexts=(queued?batch.map(item=>item?.text):[text])
    .filter(value=>typeof value==='string'&&value.trim())
  const authorAllowed=foregroundDirect&&userAuthored&&(!queued||batch.every(item=>
    item?.intentSource==='direct'&&item.status==='pending'&&
    Number.isFinite(item.createdAt)&&item.createdAt>=sessionStartedAt&&
    item.createdAt<=now&&now-item.createdAt<=30*60_000))
  const veto=rawTexts.some(value=>OTHER.test(value)||QUOTED.test(value))
  const matches=rawTexts.some(raw=>allowsPrivateRecall(createMemoryRecallContext({
    assistantId,conversationId,history,text:raw,kind:'direct'
  }),assistantId,conversationId))
  const allowRecall=!!(authorAllowed&&!veto&&matches)
  // A private message stays protected even if a later refusal, a non-direct
  // source or background/restart prevents recall. Never classify model text.
  const protectedTurn=!!(protectedIntent||(userAuthored&&matches))
  return {protectedTurn,allowRecall}
}
