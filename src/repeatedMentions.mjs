// 重复提及 → 长期记忆候选：本地频次检测（不调用模型、不打断聊天）。
// 同一主题被用户在多个窗口/多天反复提及，说明它对用户重要；后台生成
// 候选推给助手判断（memory_store_candidate 工具），也可由用户在记忆
// 治理面板确认/拒绝。拒绝后同主题不再提议（rejected 记录即墓碑）。
// 隐私：调用方 allow 过滤（私密窗/私密消息不参与），敏感内容不提议。
import { memoryTransaction} from './memoryDatabase.mjs'
import { normalizeMemory, reviseMemory} from './memorySchema.mjs'
import { isPrivateMemory} from './memoryPrivacy.mjs'

const SENSITIVE=/(?:密码|验证码|身份证|银行卡|密钥|手机号|住址|病历|用药|api[ _-]?key|token|https?:\/\/)/iu
const GENERIC=new Set(['今天','昨天','明天','刚才','最近','现在','时候','事情','东西','真的','感觉','知道','觉得','可以','没有','就是','还是','已经','因为','所以','但是','如果','然后','什么','怎么','这样','那样','一个','我们','你们','他们','自己','不要','想要','喜欢','不喜欢','开心','难过','上班','工作','回家','吃饭','睡觉','哈哈','哈哈哈','嗯嗯','好的','好吧','是的','不是','有点','一下','一起','出去','回来','看到','听说','想起','提到','聊到','说起'])
const norm=s=>String(s||'').normalize('NFKC').toLowerCase()
// 销毁后同主题不再提议：只存短语哈希的拦截标记，不含正文。
export const repeatedBlockedControl=phrase=>{let h=5381;const t=norm(phrase);for(let i=0;i<t.length;i++)h=((h<<5)+h+t.charCodeAt(i))>>>0;return 'repeated-blocked:'+h}

// 从用户消息里抽 4~8 字中文短语，统计跨消息/跨窗/跨天出现频次。
export function detectRepeatedMentions(conversations,{allow=()=>true,minMentions=3,limit=5}={}){
const phrases=new Map() // phrase -> {msgs:Map key->anchor, windows:Set, days:Set}
for(const conv of Array.isArray(conversations)?conversations:[]){
if(!conv?.id||!Array.isArray(conv.messages)||isPrivateMemory(conv))continue
for(const msg of conv.messages){
if(!msg?.id||msg.role!=='user'||msg.nonFactual||msg.taskRunId||isPrivateMemory(msg))continue
const content=typeof msg.content==='string'?msg.content.trim():''
if(content.length<6||content.length>500||SENSITIVE.test(content)||!allow(conv,msg))continue
const seen=new Set()
for(const seg of norm(content).match(/[㐀-鿿]{4,}/g)||[]){
for(let len=Math.min(8,seg.length);len>=4;len--){
for(let i=0;i+len<=seg.length;i++){
const phrase=seg.slice(i,i+len)
if(GENERIC.has(phrase)||seen.has(phrase))continue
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

const phraseOf=row=>norm(row?.keywords||'').split(/[,，、\s]+/u).filter(Boolean)

// 后台生成候选：已存在同主题记录（任何状态，含已拒绝）则不再提议。
export async function proposeRepeatedMentionCandidates(person,conversations,{allow,db,now=Date.now(),minMentions=3,limit=3}={}){
if(!person)return{created:0,topics:[]}
const topics=detectRepeatedMentions(conversations,{allow,minMentions,limit:limit*3})
if(!topics.length)return{created:0,topics:[]}
const stamp=new Date(now).toISOString()
return memoryTransaction(person,(rows,store,controls)=>{
let created=0;const made=[]
for(const topic of topics){
if(created>=limit)break
const blocked=rows.some(row=>!row.deletedAt&&(
phraseOf(row).includes(topic.phrase)||
norm(row.title).includes(topic.phrase)&&row.createdBy==='system'&&String(row.keywords||'').includes('反复提及')))
if(blocked||controls?.has(repeatedBlockedControl(topic.phrase)))continue
const first=topic.anchors[0]
const record=normalizeMemory({id:crypto.randomUUID(),person,scope:'private',lifecycle:'candidate',
createdBy:'system',category:'其他',title:('反复提及：'+topic.phrase).slice(0,90),
content:topic.quote,keywords:topic.phrase+',反复提及',
sourceConversationId:first?.sessionId||'',sourceMessageIds:topic.anchors.map(a=>a.messageId),
evidenceRefs:topic.anchors.map(a=>({sessionId:a.sessionId,id:a.messageId})),
evidenceMessageIds:topic.anchors.map(a=>a.messageId),
source:{sessionId:first?.sessionId||'',startMessageId:first?.messageId||'',endMessageId:topic.anchors.at(-1)?.messageId||'',
occurredAt:topic.lastAt||stamp,coreQuote:topic.quote.slice(0,220)},
occurredAt:topic.lastAt||stamp,createdAt:stamp,updatedAt:stamp,recallCount:0})
store.add(record);rows.push(record);created++;made.push(topic.phrase)
}
return{created,topics:made}
},db,undefined,topics.map(t=>repeatedBlockedControl(t.phrase)))
}

export async function listRepeatedMentionCandidates(person,db){
if(!person)return[]
const rows=await memoryTransaction(person,undefined,db)
return rows.filter(row=>row.person===person&&row.lifecycle==='candidate'&&!row.deletedAt&&
String(row.keywords||'').includes('反复提及'))
.sort((a,b)=>String(b.createdAt).localeCompare(String(a.createdAt))).slice(0,3)
.map(row=>({id:row.id,title:row.title,content:row.content,keywords:row.keywords,
evidence:(row.evidenceRefs||[]).map(ref=>({sessionId:ref.sessionId,messageId:ref.id}))}))
}

// 助手判断：accept 存入长期记忆（active），reject 拒绝且不再提议同主题。
export async function decideRepeatedMentionCandidate(person,id,accept,{db,now=Date.now(),content}={}){
if(!person||!id)return{status:'missing'}
const stamp=new Date(now).toISOString()
return memoryTransaction(person,(rows,store)=>{
const row=rows.find(r=>r.id===id&&r.person===person)
if(!row||row.deletedAt)return{status:'missing'}
if(row.lifecycle!=='candidate')return{status:'already',lifecycle:row.lifecycle}
const next=reviseMemory(row,{...row,lifecycle:accept?'active':'rejected',
...(accept&&typeof content==='string'&&content.trim()?{content:content.trim().slice(0,1000)}:{}),
tier:accept?'hot':row.tier,activityTier:accept?'hot':row.activityTier,updatedAt:stamp},
accept?'repeated-mention-accepted':'repeated-mention-rejected',stamp)
store.put(next)
return{status:accept?'stored':'rejected',id}
},db)
}

export function formatRepeatedMentionPush(candidates){
if(!candidates?.length)return''
return '以下主题被用户在不同窗口/多天反复提及，后台已生成长期记忆候选（带证据锚点）。'+
'请你判断是否值得存入长期记忆库：值得就调用 memory_store_candidate(accept=true，可改写 content 为一句准确事实)；'+
'不值得/只是闲聊就 accept=false，拒绝后不再提议。不要在回复里提这件事，除非与当前话题自然相关。\n'+
JSON.stringify(candidates)
}
