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
['护照','证件','身份证'],['耳机','听歌'],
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

// 时间提及扫描（R6）：一句话可同时提今天+上周、今天+昨天、去年三月，
// 只取首个命中会锁错范围。逐位置左最长匹配收集全部提及并分类：
// past（昨天/上周/上月/去年/前阵子）、present（今天/早上/这周/本月/
// 最近）、month（明确月份，可能是事件期而非聊天期）。parseNatural
// （工具参数）仍按旧优先级取一个；parseRecall 按类决定锁哪些再取并集。
const MONTH_CN={'一':1,'二':2,'三':3,'四':4,'五':5,'六':6,'七':7,'八':8,'九':9,'十':10,'十一':11,'十二':12}
const MONTH_SRC='(?:[一二三四五六七八九十]{1,2}|\\d{1,2})月(?:份)?'
function monthNumber(text){
const m=String(text).match(/([一二三四五六七八九十]{1,2}|\d{1,2})月/)
const month=m?(MONTH_CN[m[1]]||Number(m[1])):0
return month>=1&&month<=12?month:0
}
function timeMentions(text,now=Date.now(),timeZone){
const s=String(text||'')
let formatter
try { if(timeZone)formatter=new Intl.DateTimeFormat('en-CA',{timeZone,year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',second:'2-digit',hourCycle:'h23'}) } catch {}
const parts=ms=>{
if(!formatter){const d=new Date(ms);return [d.getFullYear(),d.getMonth()+1,d.getDate(),d.getHours(),d.getMinutes(),d.getSeconds()]}
const f=Object.fromEntries(formatter.formatToParts(ms).map(p=>[p.type,Number(p.value)]))
return [f.year,f.month,f.day,f.hour,f.minute,f.second]
}
const [year,month,date]=parts(now)
const wall=(y,m,d,h=0)=>{
if(!formatter)return new Date(y,m-1,d,h).getTime()
const target=Date.UTC(y,m-1,d,h)
let guess=target
for(let i=0;i<4;i++){const [yy,mm,dd,hh,mi,ss]=parts(guess);const diff=target-Date.UTC(yy,mm-1,dd,hh,mi,ss);if(!diff)break;guess+=diff}
return guess
}
const day=(offset,h0=0,h1=24)=>({from:wall(year,month,date+offset,h0),to:wall(year,month,date+offset,h1)})
const monthRange=(y,m)=>({from:wall(y,m,1),to:wall(y,m+1,1)})
const bareMonthYear=m=>m>month?year-1:year
const mondayOffset=-((new Date(Date.UTC(year,month-1,date)).getUTCDay()+6)%7)
const patterns=[
[/^(?:昨天上午|昨儿上午|昨天早上|昨儿早上)/u,'past',0,()=>day(-1,5,12)],
[/^昨天下午/u,'past',1,()=>day(-1,12,18)],
[/^(?:昨天晚上|昨晚)/u,'past',1,()=>day(-1,18,24)],
[/^(?:昨天|昨儿)/u,'past',2,()=>day(-1)],
[/^(?:今天上午|今天早上|今早|早上)/u,'present',3,()=>day(0,5,12)],
[/^今天下午/u,'present',4,()=>day(0,12,18)],
[/^(?:今天晚上|今晚)/u,'present',4,()=>day(0,18,24)],
[/^(?:今天|今儿)/u,'present',5,()=>day(0)],
[/^(?:前天上午|前天早上)/u,'past',6,()=>day(-2,5,12)],
[/^前天下午/u,'past',6,()=>day(-2,12,18)],
[/^前天晚上/u,'past',6,()=>day(-2,18,24)],
[/^前天/u,'past',6,()=>day(-2)],
[/^(?:上周|上星期)/u,'past',7,()=>({from:day(mondayOffset-7).from,to:day(mondayOffset).from})],
[/^(?:这周|本周)/u,'present',8,()=>({from:day(mondayOffset).from,to:now})],
[/^(?:上个月|上月)/u,'past',9,()=>monthRange(year,month-1)],
[/^(?:这个月|本月)/u,'present',10,()=>({from:wall(year,month,1),to:now})],
[new RegExp('^(?:去年|今年|明年)'+MONTH_SRC,'u'),'month',11,hit=>{
const month=monthNumber(hit);if(!month)return null
const targetYear=year+(hit.startsWith('去年')?-1:hit.startsWith('明年')?1:0)
return monthRange(targetYear,month)}],
[new RegExp('^(\\d{4})年'+MONTH_SRC,'u'),'month',11,hit=>{
const month=monthNumber(hit);if(!month)return null
return monthRange(Number(hit.slice(0,4)),month)}],
[new RegExp('^'+MONTH_SRC,'u'),'month',11,hit=>{
const month=monthNumber(hit);if(!month)return null
return monthRange(bareMonthYear(month),month)}],
[/^去年/u,'past',12,()=>({from:wall(year-1,1,1),to:wall(year,1,1)})],
[/^(?:前阵子|前些天)/u,'past',13,()=>({from:now-30*86400000,to:now})],
[/^最近/u,'present',14,()=>({from:now-30*86400000,to:now})],
[/^(?:这几天|近几天)/u,'present',15,()=>({from:day(-3).from,to:now})],
[/^前几天/u,'past',16,()=>({from:day(-6).from,to:day(-1).to})],
]
const mentions=[]
for(let pos=0;pos<s.length;){
let best=null
for(const[re,kind,priority,rangeOf]of patterns){
const hit=s.slice(pos).match(re)
if(!hit)continue
const range=rangeOf(hit[0])
if(!range)continue
if(!best||hit[0].length>best.text.length||(hit[0].length===best.text.length&&priority<best.priority))
best={text:hit[0],kind,priority,start:pos,end:pos+hit[0].length,...range}
}
if(!best){pos++;continue}
// 「上周早上/前天早上」里的早上是那天的早上，不是今天早上：
// 紧贴在过去提及之后（或明天/后天之后）的裸「早上」不单独成提及。
const bareMorning=best.text==='早上'&&(
(mentions.length&&mentions[mentions.length-1].end===best.start&&mentions[mentions.length-1].kind!=='present')||
/(?:明天|后天)$/u.test(s.slice(0,best.start)))
if(!bareMorning)mentions.push(best)
pos=best.end
}
return mentions
}

export function parseNaturalTimeRange(text,now=Date.now(),timeZone){
const mentions=timeMentions(text,now,timeZone)
if(!mentions.length)return null
const first=[...mentions].sort((a,b)=>a.priority-b.priority||a.start-b.start)[0]
return{from:first.from,to:first.to}
}

// 召回专用时间锁（P1-12+R6）：parseNaturalTimeRange 是工具参数解析
// （search_by_time 的 when 本来就是范围），召回路不能照单硬过滤——
// 「我今天很难过，耳机找到了吗」里的今天是当下语境，不是范围限定，
// 硬锁今天会把昨天耳机事实全挡掉。按提及逐个判定再取并集：
// - 过去词（昨天/前天/上周/上月/去年/前阵子）硬锁，问昨天不用今天
//   同词替代；「我今天想起上周的耳机」只锁上周，今天只是想起的时点。
// - 当下词（今天/早上/这周/本月/最近）只在它限定「问那段时间说过
//   什么」时锁：「今天我们聊了什么」「早上我说的地址」「最近聊了
//   什么」锁；「今天很难过，耳机呢」「这周的安排是什么」「本月工资
//   发了吗」不锁，靠相关度与时间权重排序。
// - 明确月份多半是事件期不是聊天期：「三月工资发了吗」（12月问）
//   不锁今年三月——聊三月工资完全可能在四月；「三月我们聊了什么」
//   「三月我说的地址」才锁。未来月份（明年三月）永不锁。
// - 多提及并集：「今天和昨天都聊了耳机」锁两天、「前天和昨天都
//   说了什么」锁两天，不再只取一个把另一天材料挡掉。
const RECALL_VERB_RE=/说过|说的|说了|说到|聊过|聊的|聊了|聊到|提过|提的|提到|讲过|讲的|记得|发生|约定|定的|安排过/u
function mentionRecallContext(s,mention){
const after=s.slice(mention.end,mention.end+14).split(/[，。！？；;]/u)[0]
if(RECALL_VERB_RE.test(after.slice(0,11)))return true
const before=s.slice(Math.max(0,mention.start-6),mention.start)
return /(?:说说|讲讲|回顾|总结|记得)[^，。！？；;]{0,3}$/u.test(before)
}
export function parseRecallTimeRange(text,now=Date.now(),timeZone){
const s=String(text||'')
const mentions=timeMentions(s,now,timeZone)
if(!mentions.length)return null
const locked=mentions.filter(mention=>
mention.kind==='past'||
((mention.kind==='present'||mention.kind==='month')&&mention.from<=now&&mentionRecallContext(s,mention)))
if(!locked.length)return null
return{from:Math.min(...locked.map(m=>m.from)),to:Math.max(...locked.map(m=>m.to))}
}

// 分段取样：把一段时间内的原文按时间切成 segments 段，每段取代表，
// 覆盖全天而不是只取尾段/中间段。泛问昨天（61 条耳机在上午）和
// 48h 账本共用。rows 需带 id/content/at（role 可选）；返回按时间
// 升序，excludeIds 里的不取，同文同日重复（私聊/群聊副本）只留一条。
//
// R4：旧打分按长度主导，「护照在抽屉里」这类短实质句（记不住最近
// 的典型材料）输给同段长闲聊，首轮账本/泛问样本里没有它。改法两件：
// ①主代表打分以实质密度为主、长度只作弱项：实词密度（去掉虚词/
// 语气词后占比）+实词丰富度+用户原话（短句加成更高，长篇用户话
// 本身已有长度），长填充/复读唯一字少、密度低，不再靠长取胜；
// ②每段再给短用户实质句留一个座位（≤28 字、非应付话、实词≥3），
// 主代表是长篇时短事实也不被挤掉。行数因此至多翻倍，调用方按
// 预算动态截行（账本份额截短、泛问/向量路放宽段数上限并截行），
// 总预算不变、覆盖优先于单行长度。
const SAMPLE_STOP=new Set([...'的了是我你他她它们这那就都也还很真吗呢吧啊呀哦嗯哈个一不没在有和跟去来说想会能要把被让给对从到里上中下前后时么什怎为以而但或'])
const SAMPLE_FILLER=/^(?:嗯+|哦+|啊+|哈+|好+|对+|行+|是的?|好的?|好呀|行吧|没事的?|随便|知道了?|对呀|对对对?|嗯嗯|哈哈|ok)[。！？.!?~～、，,\s]*$/iu
const SAMPLE_META=/闲聊|随便说说|随便聊聊|没什么事|就这样吧|哈哈|呵呵/u
function sampleFeatures(content){
const text=String(content||'').trim()
const chars=[...text.replace(/\s/gu,'')]
const contentChars=chars.filter(ch=>!SAMPLE_STOP.has(ch)&&!/[\p{P}\p{S}]/u.test(ch))
return{text,chars,contentChars,
density:chars.length?contentChars.length/chars.length:0,
contentUnique:new Set(contentChars).size,
uniqueRatio:chars.length?new Set(chars).size/chars.length:0}
}
function sampleScore(content,role){
const f=sampleFeatures(content)
if(!f.chars.length||SAMPLE_FILLER.test(f.text))return -100+f.chars.length
let score=(role==='user'?(f.text.length<=40?26:10):0)+
Math.min(f.text.length,36)*0.3+f.density*56+
Math.min(f.contentUnique,9)*2+f.uniqueRatio*16
if(/\d{2,}|\d+\s*(?:点|号|元|块|岁|年|月|日|:\d)/u.test(f.text))score+=14
if(/[《》“”「」]/u.test(f.text))score+=8
if(SAMPLE_META.test(f.text))score-=18
return score
}
const isShortSubstantive=(row)=>{
if(row.role!=='user')return false
const f=sampleFeatures(row.content)
return f.text.length>=4&&f.text.length<=28&&!SAMPLE_FILLER.test(f.text)&&
f.contentChars.length>=3&&f.density>=0.35
}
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
let best=null,bestScore=-Infinity,shortBest=null,shortScore=-Infinity
for(const row of chunk){
const score=sampleScore(row.content,row.role)
if(score>bestScore){best=row;bestScore=score}
if(isShortSubstantive(row)&&score>shortScore){shortBest=row;shortScore=score}
}
if(best)picked.push(best)
// 短实质句座位：主代表之外再留一条（段太小不留，避免小样本翻倍）。
if(chunk.length>=3&&shortBest&&shortBest!==best)picked.push(shortBest)
}
return picked.sort((a,b)=>String(a.at||'').localeCompare(String(b.at||'')))
}

// Return the original excerpt at the strongest actual match, not an unrelated prefix.
function matchOffset(raw, terms, query){
const normalized=norm(raw)
const ordered=[norm(query).trim(),...[...terms].sort((a,b)=>Number(isNumericTerm(b))-Number(isNumericTerm(a))||b.length-a.length)].filter(Boolean)
for(const term of ordered){
let pos
if(isNumericTerm(term)){const match=[...normalized.matchAll(/\d+(?:\.\d+)?/g)].find(m=>m[0]===term);pos=match?.index??-1}
else pos=normalized.indexOf(term)
if(pos<0)continue
if(normalized.length===raw.length)return pos
// NFKC can expand characters; map normalized position back to original UTF-16.
let n=0,i=0
for(const char of raw){const width=norm(char).length;if(n+width>pos)return i;n+=width;i+=char.length}
return Math.min(pos,raw.length)
}
return 0
}
export function historyMatchExcerpt(raw,terms,query='',limit=1200){
return excerpt({raw:String(raw||'')},Math.max(0,matchOffset(String(raw||''),terms,query)-100),limit)
}
function excerpt(doc,offset=0,limit=1200){
const contentOffset=Math.min(doc.raw.length,Math.max(0,Math.trunc(Number(offset)||0)))
const content=doc.raw.slice(contentOffset,contentOffset+limit)
return {content,contentOffset,contentLength:doc.raw.length,
nextOffset:contentOffset+content.length<doc.raw.length?contentOffset+content.length:null}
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
const strongTerm=term.length>=2&&!GENERIC_TERMS.has(term)&&set.size<=Math.max(8,Math.min(50,docs.size*0.03))&&(term.length>=3||idf>=0.6||isNumericTerm(term))
for(const key of set){scores.set(key,(scores.get(key)||0)+weight*idf);matched.set(key,(matched.get(key)||0)+1);if(strongTerm)strongKeys.add(key)}
}
// 单强词注入只开放给显式问旧事/带时间范围/短续问，普通长闲聊不因一个词翻旧账。
const singleStrongGate=asksExplicitRecall(query)||from!=null||to!=null||String(query||'').trim().length<=14||(String(query||'').trim().length<=20&&/[？?]|吗|呢|哪|怎么|什么|不见了|找到了/u.test(String(query||'')))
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
const exact=(q.length>=4||isNumericTerm(q))&&exactLiteralHit(norm(doc.raw),q)
if(exact)s+=6
hits.push({sessionId:doc.sessionId,conversationId:doc.sessionId,title:doc.title,id:doc.id,
role:doc.role,at:doc.at,...historyMatchExcerpt(doc.raw,[...terms.keys()].filter(t=>!GENERIC_TERMS.has(t)),q),score:Math.round(s*100)/100,
evidence:{sessionId:doc.sessionId,messageId:doc.id,at:doc.at,role:doc.role},
matchedTerms:matched.get(key)||0,strongTerm:strongKeys.has(key),
visibility:(s>=2&&((matched.get(key)||0)>=2||exact))||(singleStrongGate&&strongKeys.has(key)&&s>=0.6)?'inject':'searchable'})
}
hits.sort((a,b)=>b.score-a.score||String(b.at).localeCompare(String(a.at)))
return hits.slice(0,Math.min(20,Math.max(1,limit)))
}
function readContext(sessionId,messageId,radius=2,{offset}={}){
const rows=[...docs.values()].filter(d=>d.sessionId===sessionId).sort((a,b)=>a.index-b.index)
const at=rows.findIndex(d=>d.id===messageId);if(at<0)return[]
const r=Math.min(10,Math.max(0,Number.isFinite(Number(radius))?Math.trunc(Number(radius)):2))
return rows.slice(Math.max(0,at-r),at+r+1).map(d=>({sessionId:d.sessionId,id:d.id,role:d.role,at:d.at,...excerpt(d,d.id===messageId?offset:0)}))
}
function searchByTime({from,to,query='',limit=8,role}={}){
if(query)return search(query,{limit,role,from,to})
return[...docs.values()].filter(d=>(from==null||d.atMs>=from)&&(to==null||d.atMs<to)&&(!role||d.role===role))
.sort((a,b)=>b.atMs-a.atMs).slice(0,Math.min(20,Math.max(1,limit)))
.map(d=>({sessionId:d.sessionId,conversationId:d.sessionId,title:d.title,id:d.id,role:d.role,at:d.at,...excerpt(d),score:0,evidence:{sessionId:d.sessionId,messageId:d.id,at:d.at,role:d.role},visibility:'searchable'}))
}
function get(sessionId,messageId,query=''){const d=docs.get(keyOf(sessionId,messageId));return d?{sessionId:d.sessionId,id:d.id,title:d.title,role:d.role,at:d.at,...excerpt(d,query?Math.max(0,matchOffset(d.raw,[...expandQuery(query).keys()].filter(t=>!GENERIC_TERMS.has(t)),query)-100):0,query?1200:8000)}:null}
// 全范围分段取样（泛问/账本用）：searchByTime 只取最新 20 条，61 条的
// 昨天上午永远进不了候选；这里扫全范围再分段，每段一条代表。
function sampleByTime({from,to,segments=6,role,excludeIds}={}){
const rows=[...docs.values()].filter(d=>(from==null||d.atMs>=from)&&(to==null||d.atMs<to)&&(!role||d.role===role))
.sort((a,b)=>a.atMs-b.atMs)
return segmentedSample(rows,segments,{excludeIds})
.map(d=>({sessionId:d.sessionId,conversationId:d.sessionId,title:d.title,id:d.id,role:d.role,at:d.at,...excerpt(d),score:0,evidence:{sessionId:d.sessionId,messageId:d.id,at:d.at,role:d.role},visibility:'searchable'}))
}
return{sync,search,readContext,searchByTime,sampleByTime,get,has:(s,i)=>docs.has(keyOf(s,i)),get size(){return docs.size}}
}

// 自动预检：当前消息+最近几轮作查询，高相关注入、低相关舍弃。
// 返回 context + diagnostic（组装预览：注入了什么、为什么、预算）。
export function historyPreflight(index,text,recent=[],{now=Date.now(),budget=2400,excludeIds,cooldownMap=null,cooldownWindowMs,timeZone}={}){
const recentText=(Array.isArray(recent)?recent:[]).slice(-6).map(m=>typeof m==='string'?m:m?.content||'').join(' ')
// 泛问最近/这几天：present 提及不锁范围，但分段取样需要范围，
// 合成近 7 天（不影响关键词 search 的范围锁定语义）。
const range=parseRecallTimeRange(text,now,timeZone)||(isGenericTimeAsk(text)?{from:now-7*86400000,to:now+1}:null)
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
const questionish=/什么|吗|呢|怎么|后来|记得|聊了|说了|发生|有消息|找到了|那件|那个|说说|讲讲|回顾|总结|干嘛|怎么样|新鲜事/u.test(text)
// 弱命中补充：已有命中若真含实质话题词（「昨天胶片」命中胶片）就
// 不补样本；只沾泛词（东西/事情）的弱命中不算答上，补分段样本。
const substantive=historyTokens(stripRecallCues(text)).filter(t=>!GENERIC_TERMS.has(t)&&t.length>=2)
const weakOnly=chosen.length>0&&substantive.length>0&&
!chosen.some(h=>substantive.some(t=>norm(h.content).includes(t)))
// 泛问最近/这几天/前几天同样走分段取样兜底（旧版只认昨天类时间词，
// 「最近聊了什么」range 有了却不补样本，预检直接 no-hit）。
if(range&&(asksTimeRecall(text)||genericAsk)&&(genericAsk||(!chosen.length&&questionish)||(weakOnly&&questionish))){
const sampleExclude=new Set([...(excludeIds||[]),...chosen.map(h=>h.id)])
// 泛问最近样本聚焦近 7 天：30 天均匀分段会把昨天挤出样本。
const sampleFrom=genericAsk?Math.max(range.from,range.to-7*86400000):range.from
const sample=index.sampleByTime?index.sampleByTime({from:sampleFrom,to:range.to,segments:6,excludeIds:sampleExclude})
:index.searchByTime({from:sampleFrom,to:range.to,limit:20}).filter(h=>!sampleExclude.has(h.id)).slice(0,6).reverse()
if(sample.length){
// R4：每段主代表+短实质句座位至多 12 条，上限随之放宽，
// 否则短句座位在尾段被 slice 砍掉。
chosen=[...chosen,...sample.map(h=>({...h,visibility:'inject',timeFallback:true}))]
.sort((a,b)=>String(a.at||'').localeCompare(String(b.at||''))).slice(0,12)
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
// 分段样本行按条数动态截短保全天覆盖（R4 短句座位后至多 12 条）：
// 总预算不变、单行变短，不再前几段长行把后面段挤掉。
const fallbackClip=Math.min(220,Math.max(60,Math.floor(budget/Math.max(1,chosen.length))-24))
for(const h of chosen){
const line='· ['+(h.role==='user'?'用户':'助手')+(h.at?' '+String(h.at).slice(0,10):'')+'] '+h.content.slice(0,h.timeFallback?fallbackClip:500)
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
