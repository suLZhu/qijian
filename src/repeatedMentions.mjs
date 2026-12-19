// 反复提及只加权、不建记录（顾惟 2026-12-18 拍板，219 清单 12/22）：
// 本地频次检测（不调用模型、不打断聊天）统计同一主题被用户跨窗/跨天
// 提及的次数，只给相关「已有」记忆写 repeatWeight/repeatMentions 召回
// 权重字段，不生成候选记录、不写「反复提及」标签、不进动态上下文。
// 语气词/笑声/情绪词不是事情，检测时直接拦截，不参与加权。
// 存量清理：旧版生成的「反复提及」碎片批量拒绝并留墓碑（rejected 记录
// 本身即墓碑，另写短语哈希拦截标记）——候选与已生效/已归档的纯碎片
// （正文就是短语本身或近乎空白）都清（顾惟 2026-12-19：存量清干净）。
// 标题带「反复提及：」但正文是实质内容的拿不准：不删、只剥标签，
// 单独可列（listRepeatedMentionActiveLegacy）交顾惟处置，不误删正式记忆。
// 隐私：调用方 allow 过滤（私密窗/私密消息不参与），敏感内容不检测。
import { memoryTransaction} from './memoryDatabase.mjs'
import { reviseMemory} from './memorySchema.mjs'
import { isPrivateMemory} from './memoryPrivacy.mjs'

const SENSITIVE=/(?:密码|验证码|身份证|银行卡|密钥|手机号|住址|病历|用药|api[ _-]?key|token|https?:\/\/)/iu
const GENERIC=new Set(['今天','昨天','明天','刚才','最近','现在','时候','事情','东西','真的','感觉','知道','觉得','可以','没有','就是','还是','已经','因为','所以','但是','如果','然后','什么','怎么','这样','那样','一个','我们','你们','他们','自己','不要','想要','喜欢','不喜欢','开心','难过','上班','工作','回家','吃饭','睡觉','哈哈','哈哈哈','嗯嗯','好的','好吧','是的','不是','有点','一下','一起','出去','回来','看到','听说','想起','提到','聊到','说起'])
const norm=s=>String(s||'').normalize('NFKC').toLowerCase()
// 销毁/清理后同主题不再生成：只存短语哈希的拦截标记，不含正文。
export const repeatedBlockedControl=phrase=>{let h=5381;const t=norm(phrase);for(let i=0;i<t.length;i++)h=((h<<5)+h+t.charCodeAt(i))>>>0;return 'repeated-blocked:'+h}

// ── 语气词/笑声/情绪词拦截 ──────────────────────────────────────────
// 只由语气字组成的短语（哈啊哈哈、嘻嘻嘻嘻、啊啊啊啊、嗯嗯嗯嗯…）不是事情。
const INTERJECTION_CHARS=new Set([...'哈呵嘿嘻啊呀哦嗯呃诶哎唉哼啧哇嘛呢吧啦咯喔噢欸哟呜喂哒嘟噜'])
// 能被完整切成「语气/情绪/通用词」的短语（怎么这么、太开心了、好难过啊…）
// 也不是事情；含真实名词的短语（喜欢桂花糯米藕）切不完，保留。
const NOISE_WORDS=[...GENERIC,
  '怎么这么','怎么这样','这么','那么','太好了','太','好','很','超','非常','特别','真','真的太',
  '高兴','快乐','伤心','生气','委屈','焦虑','紧张','害怕','担心','讨厌','爱你','想你','笑死','哭了','么','好笑','好玩','好看','好听','好吃',
  '哈哈哈','嘻嘻嘻','嘿嘿嘿','呵呵呵','哈哈','嘻嘻','嘿嘿','呵呵','笑','哭','了','的','是','我','你','他','她','它',
  '啊','呀','哦','嗯','啦','呢','吧','嘛','哇','哎','唉','哼','啧','呜','诶','喔','噢','欸','哟','哈','呵','嘿','嘻','喂',
  '有点','一下','一起','出去','回来','看到','听说','想起','提到','聊到','说起','上班','工作','回家','吃饭','睡觉',
  '今天','昨天','明天','现在','刚才','最近','时候','事情','东西','感觉','觉得','知道','可以','没有','就是','还是',
  '已经','因为','所以','但是','如果','然后','什么','怎么','这样','那样','一个','我们','你们','他们','自己','不要','想要',
  '喜欢','不喜欢','开心','难过','好的','好吧','是的','不是','嗯嗯']
export function isNoisePhrase(phrase){
const text=norm(phrase).trim()
if(!text)return true
const chars=[...text]
if(chars.every(ch=>INTERJECTION_CHARS.has(ch)))return true
// 同一字反复（啊啊啊/嘻嘻嘻）或两字交替笑声（哈啊哈啊）
if(new Set(chars).size<=2&&chars.some(ch=>INTERJECTION_CHARS.has(ch))&&
  chars.filter(ch=>INTERJECTION_CHARS.has(ch)).length>=chars.length-1)return true
// DP 切分：整串都能切成语气/情绪/通用词 => 噪声
const reachable=new Array(text.length+1).fill(false);reachable[0]=true
for(let i=0;i<text.length;i++){
if(!reachable[i])continue
for(const word of NOISE_WORDS){
if(word&&text.startsWith(word,i))reachable[i+word.length]=true
}
}
return reachable[text.length]
}

// 从用户消息里抽 4~8 字中文短语，统计跨消息/跨窗/跨天出现频次。
// 只用于给已有记忆加权，噪声短语（语气/笑声/情绪）在此拦截。
function* detectRepeatedMentionsSteps(conversations,{allow=()=>true,minMentions=3,limit=5}={}){
const phrases=new Map() // phrase -> {msgs:Map key->anchor, windows:Set, days:Set}
let scanned=0
for(const conv of Array.isArray(conversations)?conversations:[]){
if(!conv?.id||!Array.isArray(conv.messages)||isPrivateMemory(conv))continue
for(const msg of conv.messages){
if(!msg?.id||msg.role!=='user'||msg.nonFactual||msg.taskRunId||isPrivateMemory(msg))continue
const content=typeof msg.content==='string'?msg.content.trim():''
if(content.length<6||content.length>500||SENSITIVE.test(content)||!allow(conv,msg))continue
if(++scanned%300===0)yield
const seen=new Set()
for(const seg of norm(content).match(/[㐀-鿿]{4,}/g)||[]){
for(let len=Math.min(8,seg.length);len>=4;len--){
for(let i=0;i+len<=seg.length;i++){
const phrase=seg.slice(i,i+len)
if(GENERIC.has(phrase)||seen.has(phrase)||isNoisePhrase(phrase))continue
// 含通用词占大半的短语不算主题
if([...GENERIC].some(g=>g.length>=3&&phrase.includes(g)&&phrase.length-g.length<=2))continue
seen.add(phrase)
let row=phrases.get(phrase)
if(!row)phrases.set(phrase,row={phrase,msgs:new Map(),windows:new Set(),days:new Set()})
const key=conv.id+'\u0000'+msg.id
if(!row.msgs.has(key))row.msgs.set(key,{sessionId:conv.id,messageId:msg.id,at:msg.at||'',role:'user',quote:content.slice(0,160)})
row.windows.add(conv.id)
if(msg.at)row.days.add(String(msg.at).slice(0,10))
}
}
}
}
}
const rows=[...phrases.values()]
.filter(r=>r.msgs.size>=minMentions&&(r.windows.size>=2||r.days.size>=2))
.sort((a,b)=>b.msgs.size-a.msgs.size||b.windows.size-a.windows.size||b.phrase.length-a.phrase.length)
const chosen=[];const chosenRows=[]
for(const row of rows){
// 聚类去重：与已选短语互为子串且证据高度重叠的跳过，保留更长/更频的
const overlap=chosenRows.some(c=>{
if(!(c.phrase.includes(row.phrase)||row.phrase.includes(c.phrase)))return false
const keys=new Set(c.msgs.keys());let shared=0
for(const k of row.msgs.keys())if(keys.has(k))shared++
return shared>=Math.min(c.msgs.size,row.msgs.size)*0.6
})
if(overlap)continue
const anchors=[...row.msgs.values()].sort((a,b)=>String(a.at).localeCompare(String(b.at)))
chosenRows.push(row)
    chosen.push({phrase:row.phrase,mentions:row.msgs.size,windows:row.windows.size,days:row.days.size,
anchors:anchors.slice(0,8),firstAt:anchors[0]?.at||'',lastAt:anchors.at(-1)?.at||'',
quote:anchors.at(-1)?.quote||''})
if(chosen.length>=limit)break
}
return chosen
}
export function detectRepeatedMentions(conversations,options={}){
const steps=detectRepeatedMentionsSteps(conversations,options)
let step=steps.next()
while(!step.done)step=steps.next()
return step.value
}
// 225：分片版，每 300 条用户消息让行一次，idle 里跑不冻连点。
export async function detectRepeatedMentionsChunked(conversations,options={}){
const {yieldToMain}=await import('./perfYield.mjs')
const steps=detectRepeatedMentionsSteps(conversations,options)
let step=steps.next()
while(!step.done){await yieldToMain();step=steps.next()}
return step.value
}

const keywordList=row=>String(row?.keywords||'').split(/[,，、\s]+/u).map(s=>s.trim()).filter(Boolean)
// 旧版系统生成的碎片记录：标题「反复提及：x」或关键词带「反复提及」标签。
export const isRepeatedMentionLegacy=row=>!!row&&row.createdBy==='system'&&
  (String(row.title||'').startsWith('反复提及：')||keywordList(row).includes('反复提及'))
const stripLabel=row=>keywordList(row).filter(word=>word!=='反复提及').join(',')

const legacyPhrase=row=>keywordList(row).find(word=>word!=='反复提及')||
  String(row.title||'').replace(/^反复提及：/u,'').trim()
// 纯碎片特征：系统生成 + 标题「反复提及：短语」（或关键词带标签），且正文
// 就是短语本身/为空/只比短语多几个字——没有独立事实内容，清掉不丢记忆。
// 正文明显更长（实质内容）则拿不准，保留。
export function isRepeatedMentionFragment(row){
// createdBy 在旧版本/迁移后未必还是 system：标题特征+正文纯碎片即认定，
// 正文有实质内容的一律不算（见下），不会误删正式记忆。
if(!row||!(String(row.title||'').startsWith('反复提及：')||keywordList(row).includes('反复提及')))return false
const phrase=legacyPhrase(row)
const content=String(row.content||'').trim()
const summary=String(row.summary||'').trim()
const body=summary&&summary!==content?content+'\n'+summary:content
if(!body)return true
if(body===phrase)return true
return body.length<=Math.max(phrase.length+6,12)&&body.includes(phrase)
}

// 存量清理（装上即清）：候选与已生效/已归档的纯碎片批量拒绝+墓碑；
// 拿不准的实质内容只剥「反复提及」标签、保留并单独列出。幂等。
function cleanupRows(rows,store,saveControl,stamp){
let rejected=0,labelsStripped=0;const activeLegacy=[]
for(const row of rows){
if(row.deletedAt||row.lifecycle==='rejected'||!(isRepeatedMentionLegacy(row)||isRepeatedMentionFragment(row)))continue
const keywords=stripLabel(row)
if((row.lifecycle==='candidate'&&isRepeatedMentionLegacy(row))||isRepeatedMentionFragment(row)){
const phrase=legacyPhrase(row)
store.put(reviseMemory(row,{...row,lifecycle:'rejected',keywords,updatedAt:stamp},
  'repeated-mention-cleanup',stamp))
if(phrase&&saveControl)saveControl(repeatedBlockedControl(phrase),{destroyedAt:stamp})
rejected++
}else{
if(row.lifecycle==='active')activeLegacy.push({id:row.id,title:row.title})
if(keywords!==String(row.keywords||'')){
store.put(reviseMemory(row,{...row,keywords},'repeated-mention-label-strip',stamp))
labelsStripped++
}
}
}
return{rejected,labelsStripped,activeLegacy}
}

export async function cleanupRepeatedMentions(person,{db,now=Date.now()}={}){
if(!person)return{rejected:0,labelsStripped:0,activeLegacy:[]}
const stamp=new Date(now).toISOString()
return memoryTransaction(person,(rows,store,controls,saveControl)=>
  cleanupRows(rows,store,saveControl,stamp),db)
}

// 拿不准的已生效旧记录单独可列（正文实质、未自动删，顾惟自己处置）。
export async function listRepeatedMentionActiveLegacy(person,db){
if(!person)return[]
const rows=await memoryTransaction(person,undefined,db)
return rows.filter(row=>row.person===person&&row.lifecycle==='active'&&!row.deletedAt&&
  isRepeatedMentionLegacy(row)&&!isRepeatedMentionFragment(row))
.sort((a,b)=>String(b.createdAt).localeCompare(String(a.createdAt)))
.map(row=>({id:row.id,title:row.title,content:row.content,createdAt:row.createdAt}))
}

// 频次加权：给含该主题的已有已生效记忆写权重字段，不生成任何记录。
// 权重 0.12 起、封顶 0.6，只在召回已相关时加分（见 memoryRecall）。
export const repeatWeightFor=mentions=>Math.min(0.6,Math.max(0,0.12*((Number(mentions)||0)-2)))

export async function applyRepeatedMentionWeights(person,conversations,{allow,db,now=Date.now(),minMentions=3,limit=20}={}){
if(!person)return{created:0,topics:[],weighted:0,rejected:0,activeLegacy:[]}
const topics=await detectRepeatedMentionsChunked(conversations,{allow,minMentions,limit})
const stamp=new Date(now).toISOString()
return memoryTransaction(person,(rows,store,controls,saveControl)=>{
const cleaned=cleanupRows(rows,store,saveControl,stamp)
let weighted=0
for(const topic of topics){
const weight=repeatWeightFor(topic.mentions)
for(const row of rows){
if(row.deletedAt||row.lifecycle!=='active'||isRepeatedMentionLegacy(row))continue
const haystack=norm([row.title,row.summary??row.content,row.keywords].filter(Boolean).join('\n'))
if(!haystack.includes(topic.phrase))continue
// 同一条被多个主题命中取最高权重；次数没变就不写，避免日志刷屏。
const mentions=Math.max(Number(row.repeatMentions)||0,topic.mentions)
const nextWeight=Math.max(Number(row.repeatWeight)||0,weight)
if(row.repeatMentions===mentions&&row.repeatWeight===nextWeight)continue
store.put({...row,repeatMentions:mentions,repeatWeight:nextWeight,repeatWeightAt:stamp})
Object.assign(row,{repeatMentions:mentions,repeatWeight:nextWeight,repeatWeightAt:stamp})
weighted++
}
}
return{created:0,topics:topics.map(t=>t.phrase),weighted,
  rejected:cleaned.rejected,labelsStripped:cleaned.labelsStripped,activeLegacy:cleaned.activeLegacy}
},db)
}

// 兼容旧调用名：不再生成候选，只做清理+加权。
export const proposeRepeatedMentionCandidates=applyRepeatedMentionWeights
// 候选不再进动态上下文：恒为空（存量候选由清理批量拒绝）。
export async function listRepeatedMentionCandidates(){return[]}
export function formatRepeatedMentionPush(){return''}
// 旧工具若被调用，只墓碑拒绝，绝不把碎片候选转成已生效记忆。
export async function decideRepeatedMentionCandidate(person,id,accept,{db,now=Date.now()}={}){
if(!person||!id)return{status:'missing'}
const stamp=new Date(now).toISOString()
return memoryTransaction(person,(rows,store)=>{
const row=rows.find(r=>r.id===id&&r.person===person)
if(!row||row.deletedAt)return{status:'missing'}
if(row.lifecycle!=='candidate')return{status:'already',lifecycle:row.lifecycle}
store.put(reviseMemory(row,{...row,lifecycle:'rejected',keywords:stripLabel(row),updatedAt:stamp},
  'repeated-mention-rejected',stamp))
return{status:'rejected',id}
},db)
}
