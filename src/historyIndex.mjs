// 本地历史索引：内存倒排（bigram+词）懒构建、增量同步。
// 借鉴 stone_memory 的证据锚点与可见性分级：召回带原文出处
// (sessionId/messageId/at/role)，注入分 inject/searchable 两级；
// 不引入 SQLite/CLI/MCP。隐私过滤由调用方在 sync 时完成，
// 被过滤掉的消息不会进入索引，删除后增量同步即移除。
import {asksExplicitRecall,asksTimeRecall,stripRecallCues,isGenericTimeAsk,injectionEvidenceCooling} from './explicitRecall.mjs'

const SYNONYMS=[
['约定','说好','答应','安排','定好'],['猫','猫咪','小猫'],['纸箱','箱子'],
['喜欢','爱','偏好'],['去','出发','前往'],['买','购买'],['名字','叫啥','叫什么'],
['相机','胶片相机'],['日落','夕阳','落日'],['工作','上班'],['生日','生辰'],
]
const STOP=new Set(['的','了','吗','呢','吧','啊','我','你','他','她','我们','你们','这个','那个','什么','怎么','后来','还','就','都','也','是','在','有','和','跟','去','来','说','想','要','会','能','一下','来着','后来怎么','怎么定','定的','安排后来'])
const norm=s=>String(s||'').normalize('NFKC').toLowerCase()
// 数字字面 token：NFKC 先把全角数字/全角小数点归一为半角，再按
// 「最大数字串」整体入索引。边界语义：123 只命中独立的 123，不命中
// 1234 的子串；单个数字 5 只命中独立的 5，不命中 15/50；3.14 整体
// 一串，查 14 不命中。首尾零按字面区分（0123≠123）。字母相邻不阻断
// （abc123 含数字串 123），只有相邻数字才改变数字串本身。
export function numericTokens(text){
return [...new Set(norm(text).match(/\d+(?:\.\d+)?/g)||[])]
}
const isNumericTerm=t=>/^\d+(?:\.\d+)?$/.test(t)
function exactLiteralHit(content,q){
if(!q)return false
if(isNumericTerm(q))return new RegExp('(?<!\\d)'+q.replace('.','\\.')+'(?!\\d)').test(content)
return content.includes(q)
}
export function historyTokens(text){
const raw=norm(text);const out=new Set()
for(const w of raw.match(/[a-z][a-z0-9_-]{1,}/g)||[])out.add(w)
for(const n of numericTokens(raw))out.add(n)
for(const seg of raw.match(/[㐀-鿿]+/g)||[]){
for(let i=0;i<seg.length-1;i++)out.add(seg.slice(i,i+2))
if(seg.length<=6&&seg.length>=2)out.add(seg)
}
return [...out].filter(t=>!STOP.has(t))
}
const GENERIC_TERMS=new Set(['找到','事情','什么','怎么','后来','记得','昨天','前天','上周','那天','今天','明天','刚才','现在','真的','觉得','知道','时候','东西','一下','我们','你们','这个','那个','有没','没有','消息','聊了','说了'])
function expandQuery(query){
const rawQ=norm(query)
// 显式/时间问法词不是话题：剥掉后查实质词（「昨天耳机」查耳机不查昨天）；
// 剥完没词了（就查「昨天」本身）才用原查询。
const stripped=stripRecallCues(rawQ)
const q=historyTokens(stripped).length?stripped:rawQ;const terms=new Map()
for(const t of historyTokens(q))terms.set(t,Math.max(terms.get(t)||0,t.length>=3||(isNumericTerm(t)&&t.length>=2)?2:1))
for(const group of SYNONYMS){
if(group.some(w=>q.includes(w)))for(const w of group){
terms.set(w,Math.max(terms.get(w)||0,2))
for(const t of historyTokens(w))terms.set(t,Math.max(terms.get(t)||0,1))
}
}
return terms
}

export function parseNaturalTimeRange(text,now=Date.now()){
const s=String(text||'');const d=new Date(now)
const day=(offset,h0=0,h1=24)=>{const a=new Date(d.getFullYear(),d.getMonth(),d.getDate()+offset,h0);const b=new Date(d.getFullYear(),d.getMonth(),d.getDate()+offset,h1);return{from:a.getTime(),to:b.getTime()}}
if(/昨天上午|昨儿上午/.test(s))return day(-1,5,12)
if(/昨天下午|昨天晚上|昨晚/.test(s))return day(-1,12,24)
if(/昨天|昨儿/.test(s))return day(-1)
if(/今天上午|今早|早上/.test(s))return day(0,5,12)
if(/今天下午|今晚|今天晚上/.test(s))return day(0,12,24)
if(/今天|今儿/.test(s))return day(0)
if(/前天/.test(s))return day(-2)
if(/上周|上星期/.test(s))return{from:day(-14).from,to:day(-7).to}
if(/这周|本周/.test(s))return{from:day(-7).from,to:now}
if(/上个月|上月/.test(s)){const a=new Date(d.getFullYear(),d.getMonth()-1,1);const b=new Date(d.getFullYear(),d.getMonth(),1);return{from:a.getTime(),to:b.getTime()}}
if(/这个月|本月/.test(s)){const a=new Date(d.getFullYear(),d.getMonth(),1);return{from:a.getTime(),to:now}}
const m=s.match(/([一二三四五六七八九十]{1,2}|\d{1,2})月/)
if(m){const cn={'一':1,'二':2,'三':3,'四':4,'五':5,'六':6,'七':7,'八':8,'九':9,'十':10,'十一':11,'十二':12}
const month=cn[m[1]]||Number(m[1]);if(month>=1&&month<=12){
let year=d.getFullYear();if(month>d.getMonth()+1)year--
return{from:new Date(year,month-1,1).getTime(),to:new Date(year,month,1).getTime()}}}
if(/去年/.test(s))return{from:new Date(d.getFullYear()-1,0,1).getTime(),to:new Date(d.getFullYear(),0,1).getTime()}
if(/前阵子|前些天|最近/.test(s))return{from:now-30*86400000,to:now}
return null
}

// 召回专用时间锁（P1-12）：parseNaturalTimeRange 是工具参数解析
// （search_by_time 的 when 本来就是范围），召回路不能照单硬过滤——
// 「我今天很难过，耳机找到了吗」里的今天是当下语境，不是范围限定，
// 硬锁今天会把昨天耳机事实全挡掉。今天/早上/这周/本月/最近这类
// 当下词只在它真的限定「问那段时间说过什么」时才锁：
// 「今天我们聊了什么」「早上我说的地址」「最近聊了什么」锁；
// 「今天很难过，耳机呢」「这周的安排是什么」「本月工资发了吗」不锁，
// 靠相关度与时间权重排序。过去词（昨天/前天/上周/上月/去年/月份）
// 仍硬锁，问昨天不用今天同词替代。
const PAST_TIME_LOCK_RE=/昨天|昨儿|昨晚|前天|上周|上星期|上个月|上月|去年|前阵子|前些天/u
const PRESENT_RECALL_LOCK_RE=/(?:今天|今儿|今早|早上|今晚|这周|本周|这个月|本月|最近)[^，。！？；;]{0,8}(?:说过|说的|说了|聊过|聊的|聊了|提过|提的|讲过|讲的|记得|发生|约定|定的|安排过)/u
export function parseRecallTimeRange(text,now=Date.now()){
const s=String(text||'')
const range=parseNaturalTimeRange(s,now)
if(!range)return null
if(PAST_TIME_LOCK_RE.test(s))return range
// 明确月份（「三月说的」）是过去范围；这个月/本月不算（无数字月份）。
if(/(?:\d{1,2}|[一二三四五六七八九十]{1,2})月/u.test(s)&&!/这个月|本月/u.test(s))return range
if(PRESENT_RECALL_LOCK_RE.test(s)||isGenericTimeAsk(s))return range
return null
}

// 分段取样：把一段时间内的原文按时间切成 segments 段，每段取一条
// 代表（用户原话优先、实质内容长优先），覆盖全天而不是只取尾段/
// 中间段。泛问昨天（61 条耳机在上午）和 48h 账本共用。rows 需带
// id/content/at（role 可选）；返回按时间升序，excludeIds 里的不取，
// 同文同日重复（私聊/群聊副本）只留一条。
export function segmentedSample(rows,segments=6,{excludeIds}={}){
const seen=new Set(),seenText=new Set(),pool=[]
for(const row of [...(Array.isArray(rows)?rows:[])].sort((a,b)=>String(a?.at||'').localeCompare(String(b?.at||'')))){
if(!row?.id||excludeIds?.has(row.id))continue
const key=(row.sessionId||'')+'\u0000'+row.id
const textKey=String(row.at||'').slice(0,10)+'\u0000'+String(row.content||'').replace(/\s+/gu,' ').trim().slice(0,200)
if(seen.has(key)||seenText.has(textKey))continue
seen.add(key);seenText.add(textKey);pool.push(row)
}
const count=Math.max(1,Math.min(segments||6,pool.length))
if(pool.length<=count)return pool
const picked=[]
for(let i=0;i<count;i++){
const chunk=pool.slice(Math.floor(i*pool.length/count),Math.floor((i+1)*pool.length/count))
let best=null,bestScore=-1
for(const row of chunk){
const content=String(row.content||'').trim()
// 实质度：长度封顶后靠用字丰富度区分——长填充/复读的唯一字少，
// 「护照放在抽屉第二层蓝色文件袋里」这类实质句唯一字多，不被
// 同段长消息 tie 掉只剩段首。
const unique=new Set(content.replace(/\s/gu,'')).size
const score=Math.min(content.length,160)+Math.min(unique,48)*1.5+
(row.role==='user'?24:0)+(/\d/u.test(content)?8:0)
if(score>bestScore){best=row;bestScore=score}
}
if(best)picked.push(best)
}
return picked
}

export function createHistoryIndex(){
const docs=new Map() // key -> doc
const postings=new Map() // token -> Set key
const keyOf=(sid,id)=>sid+'\u0000'+id
function remove(key){
const doc=docs.get(key);if(!doc)return
for(const t of doc.tokens){const set=postings.get(t);if(set){set.delete(key);if(!set.size)postings.delete(t)}}
docs.delete(key)
}
const convSyncCache=new WeakMap() // messages ref -> {epoch,keys}
function sync(conversations,{allow=()=>true,allowEpoch}={}){
const seen=new Set();let added=0,removed=0
for(const conv of Array.isArray(conversations)?conversations:[]){
if(!conv?.id||!Array.isArray(conv.messages))continue
// 225：会话 messages 引用+epoch 没变整会话跳过（每轮发送不再全遍历）。
const cachedSync=convSyncCache.get(conv.messages)
if(cachedSync&&cachedSync.epoch===allowEpoch&&cachedSync.convId===conv.id){
for(const key of cachedSync.keys)seen.add(key)
continue
}
const convKeys=[]
conv.messages.forEach((msg,index)=>{
if(!msg?.id||!['user','assistant'].includes(msg.role)||msg.nonFactual||msg.workflowFolded)return
const key0=keyOf(conv.id,msg.id),prior=docs.get(key0)
if(prior&&allowEpoch!==undefined&&prior.src===msg&&prior.index===index&&prior.epoch===allowEpoch){seen.add(key0);convKeys.push(key0);return}
// 工作流正常对话消息（ai/fixed/handoff）可搜；折叠工具记录 nonFactual/workflowFolded 已排除
const content=typeof msg.content==='string'?msg.content.trim():''
if(!content||!allow(conv,msg))return
const key=keyOf(conv.id,msg.id);seen.add(key);convKeys.push(key)
const old=docs.get(key)
// 未变消息走字符串相等短路（引擎级比较），不再每轮逐字 JS 哈希全库；
// 大库下每发一条的同步成本从 O(全部字符的 JS 循环) 降到引用/内存比较。
if(old&&old.raw===content&&old.index===index&&old.role===msg.role&&old.at===(msg.at||'')){old.src=msg;old.epoch=allowEpoch;return}
if(old)remove(key)
const tokens=new Set(historyTokens(content))
const doc={key,sessionId:conv.id,title:String(conv.title||'未命名会话'),id:msg.id,index,
role:msg.role,at:msg.at||'',atMs:Date.parse(msg.at||'')||0,content:content.slice(0,8000),raw:content,tokens,src:msg,epoch:allowEpoch}
docs.set(key,doc);added++
for(const t of tokens){let set=postings.get(t);if(!set)postings.set(t,set=new Set());set.add(key)}
})
convSyncCache.set(conv.messages,{epoch:allowEpoch,convId:conv.id,keys:convKeys})
}
if(docs.size!==seen.size)for(const key of [...docs.keys()])if(!seen.has(key)){remove(key);removed++}
return{size:docs.size,added,removed}
}
function search(query,{limit=6,role,from,to,excludeSessionId,excludeIds}={}){
const terms=expandQuery(query);if(!terms.size)return[]
const scores=new Map();const matched=new Map();const strongKeys=new Set()
for(const[term,weight]of terms){
const set=postings.get(term);if(!set)continue
const idf=Math.log(1+docs.size/(1+set.size))
// 单强词：低频实质词（耳机这类）单独命中也够格；泛词（找到/事情）不算。
const strongTerm=term.length>=2&&!GENERIC_TERMS.has(term)&&set.size<=Math.max(3,docs.size*0.03)&&(term.length>=3||idf>=0.6||isNumericTerm(term))
for(const key of set){scores.set(key,(scores.get(key)||0)+weight*idf);matched.set(key,(matched.get(key)||0)+1);if(strongTerm)strongKeys.add(key)}
}
// 单强词注入只开放给显式问旧事/带时间范围/短续问，普通长闲聊不因一个词翻旧账。
const singleStrongGate=asksExplicitRecall(query)||from!=null||to!=null||String(query||'').trim().length<=14
const q=norm(query).trim()
const hits=[]
for(const[key,score]of scores){
const doc=docs.get(key);if(!doc)continue
if(role&&doc.role!==role)continue
if(excludeSessionId&&doc.sessionId===excludeSessionId)continue
if(excludeIds?.has(doc.id))continue
if(from!=null&&doc.atMs<from)continue
if(to!=null&&doc.atMs>=to)continue
let s=score
const exact=(q.length>=4||isNumericTerm(q))&&exactLiteralHit(norm(doc.content),q)
if(exact)s+=6
hits.push({sessionId:doc.sessionId,conversationId:doc.sessionId,title:doc.title,id:doc.id,
role:doc.role,at:doc.at,content:doc.content.slice(0,1200),score:Math.round(s*100)/100,
evidence:{sessionId:doc.sessionId,messageId:doc.id,at:doc.at,role:doc.role},
matchedTerms:matched.get(key)||0,strongTerm:strongKeys.has(key),
visibility:(s>=2&&((matched.get(key)||0)>=2||exact))||(singleStrongGate&&strongKeys.has(key)&&s>=0.6)?'inject':'searchable'})
}
hits.sort((a,b)=>b.score-a.score||String(b.at).localeCompare(String(a.at)))
return hits.slice(0,Math.min(20,Math.max(1,limit)))
}
function readContext(sessionId,messageId,radius=2){
const rows=[...docs.values()].filter(d=>d.sessionId===sessionId).sort((a,b)=>a.index-b.index)
const at=rows.findIndex(d=>d.id===messageId);if(at<0)return[]
const r=Math.min(10,Math.max(0,radius))
return rows.slice(Math.max(0,at-r),at+r+1).map(d=>({sessionId:d.sessionId,id:d.id,role:d.role,at:d.at,content:d.content.slice(0,1200)}))
}
function searchByTime({from,to,query='',limit=8,role}={}){
if(query)return search(query,{limit,role,from,to})
return[...docs.values()].filter(d=>(from==null||d.atMs>=from)&&(to==null||d.atMs<to)&&(!role||d.role===role))
.sort((a,b)=>b.atMs-a.atMs).slice(0,Math.min(20,Math.max(1,limit)))
.map(d=>({sessionId:d.sessionId,conversationId:d.sessionId,title:d.title,id:d.id,role:d.role,at:d.at,content:d.content.slice(0,1200),score:0,evidence:{sessionId:d.sessionId,messageId:d.id,at:d.at,role:d.role},visibility:'searchable'}))
}
function get(sessionId,messageId){const d=docs.get(keyOf(sessionId,messageId));return d?{sessionId:d.sessionId,id:d.id,title:d.title,role:d.role,at:d.at,content:d.content}:null}
// 全范围分段取样（泛问/账本用）：searchByTime 只取最新 20 条，61 条的
// 昨天上午永远进不了候选；这里扫全范围再分段，每段一条代表。
function sampleByTime({from,to,segments=6,role,excludeIds}={}){
const rows=[...docs.values()].filter(d=>(from==null||d.atMs>=from)&&(to==null||d.atMs<to)&&(!role||d.role===role))
.sort((a,b)=>a.atMs-b.atMs)
return segmentedSample(rows,segments,{excludeIds})
.map(d=>({sessionId:d.sessionId,conversationId:d.sessionId,title:d.title,id:d.id,role:d.role,at:d.at,content:d.content.slice(0,1200),score:0,evidence:{sessionId:d.sessionId,messageId:d.id,at:d.at,role:d.role},visibility:'searchable'}))
}
return{sync,search,readContext,searchByTime,sampleByTime,get,has:(s,i)=>docs.has(keyOf(s,i)),get size(){return docs.size}}
}

// 自动预检：当前消息+最近几轮作查询，高相关注入、低相关舍弃。
// 返回 context + diagnostic（组装预览：注入了什么、为什么、预算）。
export function historyPreflight(index,text,recent=[],{now=Date.now(),budget=2400,excludeIds,cooldownMap=null,cooldownWindowMs}={}){
const recentText=(Array.isArray(recent)?recent:[]).slice(-6).map(m=>typeof m==='string'?m:m?.content||'').join(' ')
const range=parseRecallTimeRange(text,now)
const hits=index.search(text,{limit:10,excludeIds,...(range?{from:range.from,to:range.to}:{})})
// 兜底只服务短指代续问（「后来呢」）；有实质内容的问句无命中就是无命中，
 // 不能拿最近几轮的词把无关旧话注入进来（实验发现无匹配注入5条闲聊）。
const referential=text.trim().length<=8||/后来|那个|那件|这件|刚才|之前说|上次说/.test(text)
// 兜底沿用原日期范围：「昨天呢」无命中时借最近几轮的词再查，也只能
// 查昨天，绝不把今天的消息串进昨天召回。
const extra=!hits.some(h=>h.visibility==='inject')&&referential&&recentText?index.search(recentText+' '+text,{limit:6,excludeIds,...(range?{from:range.from,to:range.to}:{})}):[]
const merged=[...hits]
// 同一原消息在兜底里以更强证据命中时，用强版本替换弱版本，不重复注入。
for(const h of extra){
const at=merged.findIndex(x=>x.id===h.id&&x.sessionId===h.sessionId)
if(at<0)merged.push(h)
else if(h.score>merged[at].score)merged[at]=h
}
let chosen=merged.filter(h=>h.visibility==='inject').slice(0,5)
// 泛问昨天兜底（P1-8）：「昨天我们聊了什么/说说昨天/回顾一下昨天」
// 以及同义问「昨天丢的那个听歌的东西有消息吗」关键词查不到（原文里
// 没有「昨天」二字/同义零重叠）时，按时间范围分段取样那天全天原文
// 注入，让模型自己对上指代；不再只取最后 3-6 条闲聊。泛问（无实质
// 话题）或只有弱命中时也补分段样本，强话题命中不补（不浪费预算）。
let timeFallback=false
const genericAsk=isGenericTimeAsk(text)
const questionish=/什么|吗|呢|怎么|后来|记得|聊了|说了|发生|有消息|找到了|那件|那个|说说|讲讲|回顾|总结/u.test(text)
// 弱命中补充：已有命中若真含实质话题词（「昨天胶片」命中胶片）就
// 不补样本；只沾泛词（东西/事情）的弱命中不算答上，补分段样本。
const substantive=historyTokens(stripRecallCues(text)).filter(t=>!GENERIC_TERMS.has(t)&&t.length>=2)
const weakOnly=chosen.length>0&&substantive.length>0&&
!chosen.some(h=>substantive.some(t=>norm(h.content).includes(t)))
if(range&&asksTimeRecall(text)&&(genericAsk||(!chosen.length&&questionish)||(weakOnly&&questionish))){
const sampleExclude=new Set([...(excludeIds||[]),...chosen.map(h=>h.id)])
const sample=index.sampleByTime?index.sampleByTime({from:range.from,to:range.to,segments:6,excludeIds:sampleExclude})
:index.searchByTime({from:range.from,to:range.to,limit:20}).filter(h=>!sampleExclude.has(h.id)).slice(0,6).reverse()
if(sample.length){
chosen=[...chosen,...sample.map(h=>({...h,visibility:'inject',timeFallback:true}))]
.sort((a,b)=>String(a.at||'').localeCompare(String(b.at||''))).slice(0,6)
timeFallback=true
}
}
// 证据线冷却（P1-10 历史路）：强命中是证据，话题问句豁免、提及只挡
// 紧邻一轮；分段样本是 ambient，但泛问本身是明确问旧事已豁免。
// 调用方不传 cooldownMap 时行为不变（向量路自己过滤）。
let cooled=0
if(cooldownMap){
const kept=[]
for(const h of chosen){
if(injectionEvidenceCooling({at:cooldownMap['msg:'+h.id],now,query:text,
evidence:!h.timeFallback,ambientWindowMs:cooldownWindowMs}))cooled++
else kept.push(h)
}
chosen=kept
}
let used=0;const lines=[];const injected=[]
for(const h of chosen){
// 分段样本行截短保全天覆盖：6 段 × 220 字装得进默认预算，
// 不再前几段长行把后面段挤掉。
const line='· ['+(h.role==='user'?'用户':'助手')+(h.at?' '+String(h.at).slice(0,10):'')+'] '+h.content.slice(0,h.timeFallback?220:500)
if(used+line.length>budget)break
used+=line.length;lines.push(line);injected.push(h)
}
return{
context:lines.length?'\n'+lines.join('\n'):'',
hits:injected,
diagnostic:{searched:merged.length,injected:lines.length,chars:used,budget,cooled,
outcome:lines.length?(timeFallback?'time-fallback':'injected'):chosen.length?'budget':merged.length?'below-threshold':'no-hit',
fallbackUsed:extra.length>0,timeFallback,genericAsk,
timeRange:range,anchors:injected.map(h=>h.evidence)},
}
}
export const HISTORY_TOOL_LIMITS={callsPerTurn:12,resultChars:12000}

// 原话账本该不该注入（P1-9 同义问）：整理未追平/缺天时，不只明确
// 问旧事（昨天/记得）才注入——同义问「耳机找到了吗」不带显式词，
// 摘要又还没整理到，账本不注入就只能说没发生。话题问句同样触发；
// 纯闲聊陈述（「今天好累」）不触发，不每轮塞原文。state 可传整理
// 状态对象（missingDates/backlog/bootstrapped/cursor），也可逐项传。
export function shouldInjectOriginalLedger({ query = '', state, missingDates, backlog,
  bootstrapped, organizeCursor, now = Date.now() } = {}) {
  const missing = missingDates ?? state?.missingDates ?? []
  const cursor = organizeCursor ?? state?.cursor ?? 0
  const dayStart = new Date(now); dayStart.setHours(0, 0, 0, 0)
  const stale = (Array.isArray(missing) && missing.length > 0) ||
    (backlog ?? state?.backlog) === true ||
    (bootstrapped ?? state?.bootstrapped) === false ||
    !cursor || cursor < dayStart.getTime() - 86400000
  if (!stale) return false
  if (asksExplicitRecall(query) || isGenericTimeAsk(query)) return true
  const topic = stripRecallCues(query).replace(/[，。！？、；：,.!?;:\s]/gu, '')
  return topic.length >= 2 && /[？?]|吗|呢|怎么样|怎么了|有没有|有消息|找到了|在哪|后来|进展|结果/u.test(query)
}

// 原话层与整理层解耦（Lapis 借鉴2，P1-9 修订）：48 小时按天保底
// 账本 + 缺天补回。整理没追平（游标之后）或摘要缺天时，未整理原文
// 仍可注入；昨天保底份额，今天聊再多也挤不掉昨天。修订点：
// - 分段取样覆盖全天，长消息不再只装中间段（护照在上午也进账本），
//   每段代表行按份额截短而不是整段丢弃；
// - missingDates 缺天即使游标已追平也补那天原文（游标不挡缺天），
//   最多补最近 3 个缺天，超出的在 diagnostic.droppedMissing 明示；
// - excludeIds 之外再并 visibleIds/detailIds（可见历史/详情召回已
//   注入的原文不重复吃预算），同文同日副本去重；
// - 返回 ids（msg:<id>）供记账与调试层，cooldownMap 在非明确问时
//   把刚注入过的原文排除出样本池，连轮轮换取样不原样重复。
export function buildRecentOriginalLedger(index, { now = Date.now(), budget = 2400,
  excludeIds, visibleIds, detailIds, organizeCursor = 0, missingDates = [],
  query = '', cooldownMap = null, cooldownWindowMs, segmentsPerDay } = {}) {
  if (!index?.searchByTime) return { context: '', hits: [], ids: [], days: [], missingDays: [] }
  const dayStart = new Date(now); dayStart.setHours(0, 0, 0, 0)
  const todayFrom = dayStart.getTime()
  const yesterdayFrom = todayFrom - 86400000
  const dayKeyOf = from => {
    const d = new Date(from)
    return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0')
  }
  const todayKey = dayKeyOf(todayFrom), yesterdayKey = dayKeyOf(yesterdayFrom)
  const exclude = new Set([...(excludeIds || []), ...(visibleIds || []), ...(detailIds || [])])
  // 缺天：只补最近 7 天内、至多 3 天（按日期倒序取最近，展示升序）。
  const missingAll = [...new Set((Array.isArray(missingDates) ? missingDates : [])
    .filter(d => typeof d === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(d) && d <= todayKey &&
      d >= dayKeyOf(todayFrom - 6 * 86400000)))].sort()
  const missingDays = missingAll.slice(-3)
  const droppedMissing = missingAll.slice(0, -3)
  const missingSet = new Set(missingDays)
  const daySpecs = []
  for (const date of missingDays) {
    if (date === todayKey || date === yesterdayKey) continue
    const [y, m, d] = date.split('-').map(Number)
    const from = new Date(y, m - 1, d).getTime()
    daySpecs.push({ date, from, to: from + 86400000, weight: 0.3, missing: true })
  }
  daySpecs.push({ date: yesterdayKey, from: yesterdayFrom, to: todayFrom, weight: 0.45, missing: missingSet.has(yesterdayKey) })
  daySpecs.push({ date: todayKey, from: todayFrom, to: now + 1, weight: 0.35, missing: missingSet.has(todayKey) })
  const segments = segmentsPerDay || (budget >= 2400 ? 8 : 6)
  const explicit = asksExplicitRecall(query)
  const sampled = []
  for (const spec of daySpecs) {
    // 缺天不看游标（游标追平不等于那天有摘要）；其余只取未整理部分。
    const from = spec.missing ? spec.from : Math.max(spec.from, organizeCursor || 0)
    if (from >= spec.to) continue
    let rows = index.sampleByTime
      ? index.sampleByTime({ from, to: spec.to, segments: segments * 3, excludeIds: exclude })
      : index.searchByTime({ from, to: spec.to, limit: 20 }).filter(h => !exclude.has(h.id)).reverse()
    // 冷却轮换：非明确问时刚注入过的原文先排除再分段，连轮取到
    // 不同段而不是原样重复；明确问旧事豁免照常给。
    if (cooldownMap && !explicit)
      rows = rows.filter(h => !injectionEvidenceCooling({
        at: cooldownMap['msg:' + h.id], now, query, evidence: false, ambientWindowMs: cooldownWindowMs }))
    rows = segmentedSample(rows, segments, { excludeIds: exclude })
    if (rows.length) sampled.push({ ...spec, rows })
  }
  if (!sampled.length) return { context: '', hits: [], ids: [], days: [], missingDays: [], diagnostic: { droppedMissing } }
  // 份额按权重分，未用满的份额在截短上限内回流给有长行的天：
  // 先按每行份额定截长，再把总剩余按行均摊加长（上限 400）。
  const totalWeight = sampled.reduce((n, s) => n + s.weight, 0)
  const header = '【最近48小时未整理原文（按天保底' +
    (missingDays.length ? '，含缺摘要的 ' + missingDays.join('、') : '') +
    '，整理完成前先依据原文，不要说没发生）】'
  const bodyBudget = Math.max(200, budget - header.length - 1)
  const entries = []
  for (const spec of sampled) {
    const share = bodyBudget * spec.weight / totalWeight
    const perLine = Math.max(60, Math.floor(share / spec.rows.length))
    for (const hit of spec.rows) entries.push({ hit, date: spec.date, clip: Math.min(400, perLine) })
  }
  const lineOf = e => '· [' + (e.hit.role === 'user' ? '用户' : '助手') + ' ' + e.date + '] ' +
    String(e.hit.content || '').slice(0, e.clip)
  let used = entries.reduce((n, e) => n + lineOf(e).length + 1, 0)
  if (used < bodyBudget) {
    const growable = entries.filter(e => String(e.hit.content || '').length > e.clip && e.clip < 400)
    if (growable.length) {
      const extra = Math.floor((bodyBudget - used) / growable.length)
      for (const e of growable) e.clip = Math.min(400, e.clip + extra)
      used = entries.reduce((n, e) => n + lineOf(e).length + 1, 0)
    }
  }
  // 仍超预算（行数多、份额小）：逐行等比截短保每段都在，不丢尾段。
  while (used > bodyBudget && entries.some(e => e.clip > 40)) {
    for (const e of entries) if (e.clip > 40) e.clip = Math.max(40, Math.floor(e.clip * 0.85))
    used = entries.reduce((n, e) => n + lineOf(e).length + 1, 0)
  }
  const hits = entries.map(e => e.hit)
  return {
    context: header + '\n' + entries.map(lineOf).join('\n'),
    hits,
    ids: hits.map(h => 'msg:' + h.id),
    days: [...new Set(entries.map(e => e.date))],
    missingDays: sampled.filter(s => s.missing).map(s => s.date),
    diagnostic: { droppedMissing, chars: header.length + used, budget },
  }
}
