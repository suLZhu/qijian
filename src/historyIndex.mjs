// 本地历史索引：内存倒排（bigram+词）懒构建、增量同步。
// 借鉴 stone_memory 的证据锚点与可见性分级：召回带原文出处
// (sessionId/messageId/at/role)，注入分 inject/searchable 两级；
// 不引入 SQLite/CLI/MCP。隐私过滤由调用方在 sync 时完成，
// 被过滤掉的消息不会进入索引，删除后增量同步即移除。
import {asksExplicitRecall,asksTimeRecall,stripRecallCues} from './explicitRecall.mjs'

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
return{sync,search,readContext,searchByTime,get,has:(s,i)=>docs.has(keyOf(s,i)),get size(){return docs.size}}
}

// 自动预检：当前消息+最近几轮作查询，高相关注入、低相关舍弃。
// 返回 context + diagnostic（组装预览：注入了什么、为什么、预算）。
export function historyPreflight(index,text,recent=[],{now=Date.now(),budget=2400,excludeIds}={}){
const recentText=(Array.isArray(recent)?recent:[]).slice(-6).map(m=>typeof m==='string'?m:m?.content||'').join(' ')
const range=parseNaturalTimeRange(text,now)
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
// 泛问昨天兜底：「昨天我们聊了什么」「昨天丢的那个听歌的东西有消息吗」
// 关键词查不到（原文里没有「昨天」二字/同义零重叠）时，按时间范围取
// 那天的原文注入，让模型自己对上指代；只开放给明确问过去的问句。
let timeFallback=false
if(!chosen.length&&range&&asksTimeRecall(text)&&/什么|吗|呢|怎么|后来|记得|聊了|说了|发生|有消息|找到了|那件|那个/u.test(text)){
const byTime=index.searchByTime({from:range.from,to:range.to,limit:20})
.filter(h=>!excludeIds?.has(h.id)).slice(0,6).reverse()
if(byTime.length){chosen=byTime.map(h=>({...h,visibility:'inject',timeFallback:true}));timeFallback=true}
}
let used=0;const lines=[]
for(const h of chosen){
const line='· ['+(h.role==='user'?'用户':'助手')+(h.at?' '+String(h.at).slice(0,10):'')+'] '+h.content.slice(0,500)
if(used+line.length>budget)break
used+=line.length;lines.push(line)
}
return{
context:lines.length?'\n'+lines.join('\n'):'',
hits:chosen,
diagnostic:{searched:merged.length,injected:lines.length,chars:used,budget,
outcome:lines.length?(timeFallback?'time-fallback':'injected'):chosen.length?'budget':merged.length?'below-threshold':'no-hit',
fallbackUsed:extra.length>0,timeFallback,
timeRange:range,anchors:chosen.slice(0,lines.length).map(h=>h.evidence)},
}
}
export const HISTORY_TOOL_LIMITS={callsPerTurn:12,resultChars:12000}

// 原话层与整理层解耦（Lapis 借鉴2）：48 小时按天保底账本。整理没追平
// （游标之后）或摘要缺天时，未整理原文仍可检索注入；昨天保底份额
// ≥40% 预算，今天聊再多也挤不掉昨天。整理完的区间由摘要/记忆接替，
// 调用方传 organizeCursor 只取未整理部分，同源去重靠 excludeIds。
export function buildRecentOriginalLedger(index, { now = Date.now(), budget = 2400,
  excludeIds, organizeCursor = 0 } = {}) {
  if (!index?.searchByTime) return { context: '', hits: [], days: [] }
  const dayStart = new Date(now); dayStart.setHours(0, 0, 0, 0)
  const todayFrom = dayStart.getTime()
  const yesterdayFrom = todayFrom - 86400000
  const pick = (from, to, share) => {
    const rows = index.searchByTime({ from: Math.max(from, organizeCursor || 0), to, limit: 20 })
      .filter(h => !excludeIds?.has(h.id)).reverse()
    const lines = []; let used = 0
    for (const h of rows) {
      const line = '· [' + (h.role === 'user' ? '用户' : '助手') + ' ' +
        String(h.at || '').slice(0, 10) + '] ' + h.content.slice(0, 400)
      if (used + line.length > share && lines.length) break
      used += line.length; lines.push({ hit: h, line })
    }
    return lines
  }
  const yesterday = pick(yesterdayFrom, todayFrom, Math.floor(budget * 0.45))
  const today = pick(todayFrom, now + 1, budget - yesterday.reduce((n, x) => n + x.line.length, 0))
  const all = [...yesterday, ...today]
  if (!all.length) return { context: '', hits: [], days: [] }
  return {
    context: '【最近48小时未整理原文（按天保底，整理完成前先依据原文，不要说没发生）】\n' +
      all.map(x => x.line).join('\n'),
    hits: all.map(x => x.hit),
    days: [...new Set(all.map(x => String(x.hit.at || '').slice(0, 10)))],
  }
}
