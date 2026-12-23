// 显式问旧事词表（批1 昨天专项）：冷却豁免、跨窗 lookup、未完成提示、
// 当前窗细节召回共用同一份，避免「记得」有优待、「昨天」没优待。
// 昨天/前天/上周/那天与记得/上次/以前同级，都是他明确在问过去。
export const EXPLICIT_RECALL_RE = /记得|记不记得|上次|上回|以前|之前|先前|那次|当时|昨天|昨儿|昨晚|前天|上周|上星期|那天|那晚|前阵子|前些天/u
export const TIME_RECALL_RE = /昨天|昨儿|昨晚|前天|上周|上星期|那天|那晚/u
export const asksExplicitRecall = text => EXPLICIT_RECALL_RE.test(String(text || '').slice(0, 500))
export const asksTimeRecall = text => TIME_RECALL_RE.test(String(text || '').slice(0, 500))
// 剥掉显式/时间问法词后剩下的实质话题（查「耳机」不查「昨天」二字本身）。
export const stripRecallCues = text => String(text || '')
  .replace(/你还记得|还记得|记不记得|你记得|记得|昨天|昨儿|昨晚|前天|上周|上星期|那天|那晚|上次|上回|以前|之前|先前|那次|当时|前阵子|前些天/gu, ' ')

// 话题问句：「耳机找到了吗/露营准备得怎么样」是真在问这件事的进展，
// 与随口提一句（「耳机好烦」）不同。证据线冷却靠它区分：问句直接
// 豁免，提及只吃紧邻一轮的短冷却（见 injectionEvidenceCooling）。
// 「我想问耳机」无语气词也是真问（R5 探针：分词命中了仍被当提及
// 挡紧邻轮）；只认第一人称想问，「他想问我工资」不算他在问。
export const TOPIC_QUESTION_RE = /[？?]|吗|呢|怎么样|怎么了|如何|有没有|有消息|找到了|找着|在哪|哪里|放哪|去哪|哪了|后来|进展|结果|还去|还记得|记不记得|是什么|什么来着|多少|几号|什么时候|我(?:想|要)问/u
export const asksTopicQuestion = text => TOPIC_QUESTION_RE.test(String(text || '').slice(0, 500))

// 泛问某段时间（「说说昨天/回顾一下昨天/昨天我们聊了什么」）：带时间
// 词、剥掉时间词与泛问动词后没有实质话题。这类问法关键词查不到原文
// （原文里没有「昨天」二字），要靠按天分段取样兜底，不能只取尾段。
const GENERIC_ASK_WORDS = /说说|讲讲|聊聊|回顾|总结|复盘|提一下|说一下|讲一下|聊了什么|说了什么|聊的什么|发生了什么|发生什么|有什么事|有什么|什么事|干嘛|干了什么|忙什么|在忙|怎么样|过得|新鲜事|有消息|消息|什么|忙|我们|你们|一下|还记得|记得|吗|呢|啊|呀|吧|的|了|事|事情|都|还|又|和|跟|我|你|在/gu
export function isGenericTimeAsk(text) {
  const s = String(text || '').slice(0, 500)
  if (/还好吗|还好么/u.test(s)) return false
  if (!asksTimeRecall(s) && !/最近|前几天|这几天|近几天|前些天|前阵子/u.test(s)) return false
  const rest = stripRecallCues(s).replace(/最近|前几天|这几天|近几天|晚上|上午|早上|下午|中午|些啥|啥|来着/gu, ' ').replace(GENERIC_ASK_WORDS, ' ')
    .replace(/[，。！？、；：,.!?;:\s]/gu, '')
  // 剩 2 字就是实质话题（「昨天胶片」），不是泛问；只剩语气字才算。
  return rest.length <= 1
}

// 证据/ambient 分账冷却（Lapis 借鉴1 推广到全部注入路）：
// - 明确问旧事（昨天/记得/上次）豁免；
// - 话题真命中（evidence）且是问句（「耳机找到了吗」）豁免——他真在
//   问进展，10 分钟前随口注入过也不能 2 小时硬挡；
// - 话题真命中但只是提及：只挡紧邻一轮（默认 30 分钟），防连轮原样
//   重复；
// - 无证据保底浮现（ambient）：吃满 ambient 窗口（默认 2 小时）。
// 内容在注入后更新过（updatedAt 晚于注入时刻）不挡，新进展不是重复。
export const EVIDENCE_COOLDOWN_MS = 30 * 60000
export const AMBIENT_COOLDOWN_MS = 2 * 3600000
export function injectionEvidenceCooling({ at, now = Date.now(), query = '', evidence = false,
  explicit, updatedAt, ambientWindowMs = AMBIENT_COOLDOWN_MS,
  evidenceWindowMs = EVIDENCE_COOLDOWN_MS } = {}) {
  const injectedAt = Number(at) || 0
  if (!injectedAt || injectedAt > now) return false
  if (explicit ?? (asksExplicitRecall(query) || isGenericTimeAsk(query))) return false
  // 话题问句豁免只救「随口注入过、隔一会儿真问」；紧邻连轮同问
  // （<5分钟）刚注入过同一证据，再塞就是重复提旧事，仍吃短冷却。
  if (evidence && asksTopicQuestion(query) && now - injectedAt >= 5 * 60000) return false
  const updated = typeof updatedAt === 'number' ? updatedAt : (Date.parse(updatedAt || '') || 0)
  if (updated > injectedAt) return false
  return now - injectedAt < (evidence ? evidenceWindowMs : ambientWindowMs)
}

// 召回词面分词（记忆召回/候选预筛/事件/过去事实共用同一口径，
// 避免预筛与召回分词不一致把证据线记录切在门外）：中文长词拆
// 二字组；三字词（「尾号呢」「工资呢」「手机号」）整词+二字组都给，
// 否则整词永远命中不了正文里的「尾号/工资」，明确话题问句也召回
// 不到。非中文词整词保留，数字串整串保留供精确命中。
// 泛词不算话题命中（2026-12-23 失忆复查）：「今天工作好忙」里的
// 今天/晚上/什么与记录正文撞上，不等于话题相关——旧版 matches 把
// 泛词算进去，闲聊每轮塞 7 条无关近期记录轮换（老提旧事），真正
// 的昨天事实反而被噪声挤。记忆召回/候选预筛共用同一份泛词表。
export const GENERIC_RECALL_TERMS = new Set([
  '今天','昨天','前天','明天','昨晚','那天','那晚','上周','最近','晚上','早上',
  '什么','怎么','我们','你们','这个','那个','聊了','说了','记得','时候','一下',
  '真的','觉得','知道','没有','事情','东西','刚才','现在','后来','有没','消息',
  '找到','了吗','来着','怎么','样了','在哪','放哪','不见','有消',
  '作好','班好','排好','吃火','饭好','天我','们聊','了什','天工','上想','想吃','吃点','点什','么好','天好','近聊',
])
export const isGenericRecallTerm = term => GENERIC_RECALL_TERMS.has(term)

// 同义扩展共享表（记忆召回/候选/历史/自主维护工具同一口径）：
// 零词面重叠改述（证件↔护照、听歌的东西↔耳机）不能只在历史层救。
// 只收等价稳的组；手机/电话、钥匙/门锁这类易拿错物的不收。
export const RECALL_SYNONYMS = [
  ['护照', '证件', '身份证'], ['耳机', '听歌'], ['相机', '胶片相机'],
  ['猫', '猫咪', '小猫'], ['约定', '说好', '答应'], ['工作', '上班'],
  ['生日', '生辰'], ['日落', '夕阳', '落日'], ['纸箱', '箱子'],
]
export function expandRecallTerms(terms, text) {
  const out = new Set(terms)
  const s = String(text || '')
  for (const group of RECALL_SYNONYMS)
    if (group.some(word => s.includes(word))) for (const word of group) out.add(word)
  return [...out]
}

export function recallQueryTerms(text, limit = 40) {
  const words = String(text || '').normalize('NFKC').toLowerCase().slice(0, 500)
    .match(/[\p{L}\p{N}]+/gu) || []
  return [...new Set(words.flatMap(word => {
    if (word.length < 2) return []
    if (!/[\u3400-\u9fff]/u.test(word) || word.length <= 2) return [word]
    const bigrams = Array.from({ length: Math.min(32, word.length - 1) },
      (_, index) => word.slice(index, index + 2))
    return word.length === 3 ? [word, ...bigrams] : bigrams
  }))].slice(0, limit)
}
