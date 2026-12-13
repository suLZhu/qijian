// Recall weight is derived, not a storage or lifecycle migration.
import {hasUnresolvedMemoryWork} from './memoryWorkState.mjs'

const DAY=86_400_000
const FADING_DAYS=30 // 放松：轻微情绪记忆一个月后才淡忘
const fold=value=>String(value??'').normalize('NFKC').trim().toLowerCase()
const tags=record=>[...String(record.keywords??'').split(/[,，、;；|｜\n]+/u),...(Array.isArray(record.tags)?record.tags:[])]
  .map(value=>fold(value).replace(/^#+/u,''))
const importantCategories=new Set(['相处潜规则','重要约定','承诺','关系边界','长期偏好'])
const protectTags=new Set(['重要','重要事项','重要约定','长期约定','长期偏好','承诺','关系边界','安全边界','常驻','保护'])
const lowTags=new Set(['不重要','低重要度','轻微琐事','日常琐事'])
const transientTags=new Set(['临时情绪','轻度负面情绪','情绪碎片'])
const moodTags=new Set(['委屈','嗔怒','妒意','难过','失落','生气','焦虑','紧张','烦躁'])
const moodCategories=new Set(['情绪','情绪记录','情绪碎片','临时情绪','轻度负面情绪'])
const generic=new Set(['记忆','回忆','情绪','绊嘴','难过','开心','平淡','思念','心情','想念','失落','吵架','好热','好冷','生病',
  '那次','上次','以前','过去','日常','最近','昨天','今天','我们','你说','我说','感觉','状态','琐事','其他','临时','开始淡忘',...moodTags,...lowTags,...transientTags])
const nonTopic=/(?:你还记得|你记不记得|记不记得|还记不记得|还记得|记得|回忆一下|回忆|想想|帮我查|说说|我们|当时|那一次|那次|上一次|上次|很久以前|以前|那天|怎么回事|发生了什么|是什么|是哪天|好不好|吗|呢)/gu
const deliberate=/还记得|记不记得|回忆|那次|那一次|上次|以前|很久之前|当时|过去.{0,8}那件|以前.{0,8}那天|哪天.{0,6}发生|翻一下|查旧|核对.{0,8}(?:往事|原话|日期)|\b(?:remember|recall|back then)\b/iu

export function memoryFadeProtected(record) {
  return hasUnresolvedMemoryWork(record)||importantCategories.has(fold(record.category))||
    record.channel==='relationship'||tags(record).some(tag=>protectTags.has(tag))||
    /^(?:重要|长期)?(?:约定|承诺|边界)\s*[:：]/u.test(fold(record.title))
}

export function isFadingMemory(record, now=Date.now()) {
  if(record.lifecycle!=='active'||record.deletedAt||record.nonFactual||record.supersededBy||
      ['pinned','archived'].includes(record.tier??record.activityTier))return false
  const e=record.emotion||{}
  const labels=tags(record)
  const intensity=Number(e.emotionIntensity)
  const mildMood=moodTags.has(fold(e.primaryEmotion))&&intensity>=1&&intensity<=2&&
    (moodCategories.has(fold(record.category))||record.channel==='emotion'||labels.some(tag=>transientTags.has(tag)))
  if(!mildMood&&!lowTags.has(fold(record.category))&&!labels.some(tag=>lowTags.has(tag)))return false
  if(memoryFadeProtected(record))return false
  // Recalling a memory isn't the original event happening again. A fresh
  // source date can make a new event hot; a lookup or edit can't do that.
  const at=Date.parse(record.source?.occurredAt||record.occurredAt||record.createdAt||'')
  return Number.isFinite(at)&&now-at>=FADING_DAYS*DAY
}

const compact=value=>fold(value).replace(/[^\p{L}\p{N}]+/gu,'')
const topical=value=>{
  const term=compact(value)
  const stripped=term.replace(/^(?:(?:我|你|他|她|今天|昨天|刚才|最近|现在|感觉|真的|特别|很|好|太|有点儿|有点|有些|一点|又|也|只是|不太|不))+/u,'')
  return term.length>=3&&!generic.has(term)&&!!stripped&&!generic.has(stripped)
}
// A slow lane needs content evidence. Mere affect, recency, or embedding
// resemblance cannot make a faded/archived anecdote reappear.
export function hasDirectMemoryTopic(record, value, similarity=0){
  const query=fold(value).slice(0,500)
  const target=compact(query)
  const keys=[record.title,...tags(record)].filter(topical).map(compact)
  if(keys.some(key=>target.includes(key)))return true
  const words=query.replace(nonTopic,' ').split(/[^\p{L}\p{N}]+/gu).filter(topical)
  const original=compact([record.title,record.summary,record.content].filter(Boolean).join(' '))
  if(words.some(word=>original.includes(compact(word))))return true
  if(!deliberate.test(query))return false
  const strongPieces=new Set(words.flatMap(word=>/[\u3400-\u9fff]/u.test(word)&&word.length>=5
    ?Array.from({length:Math.min(28,word.length-2)},(_,i)=>word.slice(i,i+3)):[]).filter(topical))
  const matching=[...strongPieces].filter(piece=>original.includes(piece))
  return matching.length>=2||(matching.length===1&&similarity>=0.65)
}
