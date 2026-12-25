// 记忆重做核心（clean-room）：四层 = 身份卡(常驻) / 记录库(按需) / 未解决清单 / 会话线索。
// 判断权在助手：他自己判断、自己记、自己划。后台只兜底。纯函数，状态由调用方持久化。
const str=v=>String(v??'').trim()
const nowIso=t=>new Date(t??Date.now()).toISOString()
let seq=0
export const newMemoryId=(p='mem')=>`${p}_${Date.now().toString(36)}${(++seq).toString(36)}${Math.random().toString(36).slice(2,7)}`

// ---------- 身份卡：用户级唯一源，可逆不锁死 ----------
export const IDENTITY_FIELDS=['name','callName','pronoun','identity','relationship','preferences','notes','principles']
export function blankIdentityCard(){return {fields:Object.fromEntries(IDENTITY_FIELDS.map(f=>[f,''])),bannedCallNames:[],history:[],proposals:[],migrationConflicts:[]}}
export function normalizeIdentityCard(raw){
  const c=blankIdentityCard(); if(!raw||typeof raw!=='object')return c
  for(const f of IDENTITY_FIELDS)c.fields[f]=str(raw.fields?.[f]??raw[f]).slice(0,f==='preferences'||f==='notes'||f==='principles'?800:120)
  c.bannedCallNames=Array.isArray(raw.bannedCallNames)?[...new Set(raw.bannedCallNames.map(str).filter(Boolean))].slice(0,20):[]
  c.history=Array.isArray(raw.history)?raw.history.filter(h=>h&&IDENTITY_FIELDS.includes(h.field)).slice(-100):[]
  c.proposals=Array.isArray(raw.proposals)?raw.proposals.filter(p=>p&&p.id&&IDENTITY_FIELDS.includes(p.field)).slice(-20):[]
  c.migrationConflicts=Array.isArray(raw.migrationConflicts)?raw.migrationConflicts.filter(x=>x&&IDENTITY_FIELDS.includes(x.field)).slice(-20):[]
  return c
}
// 从旧 per-assistant userSettings 迁移：非空优先、冲突保留首个并报告
export function migrateIdentityFromUserSettings(perAssistant,roomName=''){
  const card=blankIdentityCard();const conflicts=[]
  const map={name:'userName',callName:'callName',pronoun:'pronoun',identity:'identity',relationship:'relationship',preferences:'preferences',notes:'notes'}
  for(const [field,old] of Object.entries(map)){
    const vals=[...new Set(Object.values(perAssistant||{}).map(s=>str(s?.[old])).filter(Boolean))]
    if(vals.length){card.fields[field]=vals[0];if(vals.length>1)conflicts.push({field,kept:vals[0],others:vals.slice(1)})}
  }
  if(!card.fields.name&&str(roomName)&&str(roomName)!=='用户')card.fields.name=str(roomName)
  card.migrationConflicts=conflicts
  return {card,conflicts}
}
// 改任一字段：留版本可回滚，永不锁死
export function setIdentityField(card,field,value,{by='user',reason='',at}={}){
  if(!IDENTITY_FIELDS.includes(field))throw new Error('未知身份字段')
  const c=normalizeIdentityCard(card);const v=str(value).slice(0,800);const old=c.fields[field]
  if(old===v)return {card:c,changed:false}
  c.fields[field]=v
  c.history.push({field,from:old,to:v,by,reason:str(reason),at:nowIso(at)})
  if(field==='callName'&&v)c.bannedCallNames=c.bannedCallNames.filter(b=>b!==v)
  return {card:c,changed:true,from:old,to:v}
}
export function banCallName(card,name,{by='user',at}={}){
  const c=normalizeIdentityCard(card);const n=str(name);if(!n)return{card:c,changed:false}
  if(!c.bannedCallNames.includes(n))c.bannedCallNames.push(n)
  let changed=true
  if(c.fields.callName===n){const r=setIdentityField(c,'callName','',{by,reason:'禁用称呼',at});return{card:r.card,changed}}
  return{card:c,changed}
}
export function revertIdentityField(card,field){
  const c=normalizeIdentityCard(card)
  const last=[...c.history].reverse().find(h=>h.field===field)
  if(!last)return{card:c,changed:false}
  return setIdentityField(c,field,last.from,{by:'user',reason:'回滚'})
}
// 助手只能提议，用户确认才落卡
export function proposeIdentity(card,field,value,{by,at}={}){
  const c=normalizeIdentityCard(card);const v=str(value);if(!v||!IDENTITY_FIELDS.includes(field))throw new Error('提议无效')
  if(c.fields[field]===v)return{card:c,proposal:null}
  const proposal={id:newMemoryId('prop'),field,value:v,by:str(by),at:nowIso(at),status:'pending'}
  c.proposals.push(proposal);return{card:c,proposal}
}
export function decideProposal(card,id,accept){
  const c=normalizeIdentityCard(card);const p=c.proposals.find(x=>x.id===id)
  if(!p||p.status!=='pending')return{card:c,changed:false}
  p.status=accept?'accepted':'rejected'
  if(!accept)return{card:c,changed:true}
  const r=setIdentityField(c,p.field,p.value,{by:'user',reason:'确认助手提议'});r.card.proposals=c.proposals;return{card:r.card,changed:true}
}
export function identityContext(card){
  const c=normalizeIdentityCard(card);const f=c.fields;const lines=[]
  if(f.callName)lines.push(`称呼用户为「${f.callName}」。`)
  if(c.bannedCallNames.length)lines.push(`不要称呼用户为：${c.bannedCallNames.map(b=>`「${b}」`).join('、')}。`)
  if(f.name)lines.push(`用户的名字是「${f.name}」。`)
  if(f.pronoun)lines.push(`用户确认的代词是「${f.pronoun}」，提及用户时用这个代词或名字。`)
  else lines.push('用户代词未确认：提及用户用人名或「用户」，不要用他/她猜。')
  if(f.identity)lines.push(`用户身份：${f.identity}。`)
  if(f.relationship)lines.push(`你与用户的关系：${f.relationship}。`)
  if(f.preferences)lines.push(`用户偏好与忌讳：${f.preferences}。`)
  if(f.principles)lines.push(`相处原则：${f.principles}。`)
  if(f.notes)lines.push(`其他：${f.notes}。`)
  lines.push('称呼与名字可变：用户纠正时立即改并回执，不要坚持旧称呼。')
  return '【身份卡（唯一源，始终遵守）】\n'+lines.join('\n')
}
// 日常纠正句式 → 身份卡更新（可逆）
export function parseIdentityCorrection(text){
  const t=str(text);if(!t)return null
  let m=t.match(/(?:不要|别|不许|禁止)(?:再)?叫我[「"']?([^，。！？\s」"']{1,20}?)(?:了|啦)?[」"']?(?:[，。！？]|$)/)
  if(m)return{kind:'banCallName',value:m[1]}
  m=t.match(/(?:以后)?(?:就)?叫我[「"']?([^，。！？\s」"']{1,20}?)(?:吧|啦|就好|就行)?[」"']?[。！？]?$/)
  if(m&&!/什么|怎么/.test(m[1]))return{kind:'set',field:'callName',value:m[1]}
  m=t.match(/(?:不要|别)用(他|她|它)(?:来)?(?:称呼|形容|指)我/)
  if(m)return{kind:'banPronoun',value:m[1]}
  m=t.match(/(?:称呼|形容)我(?:时)?用(她|他|ta|TA)|用(她|他)称呼我/i);if(m)m=[m[0],m[1]||m[2]]
  if(m)return{kind:'set',field:'pronoun',value:m[1]}
  m=t.match(/(?:我的名字(?:是|叫)|我叫)[「"']?([^，。！？\s」"']{1,20})/)
  if(m)return{kind:'set',field:'name',value:m[1]}
  return null
}
export function applyIdentityCorrection(card,text,{at}={}){
  const combo=String(text||'').match(/(?:不要|别)叫我([^，。！？\s]{1,20}?)(?:了)?[，,].*?叫我([^，。！？\s]{1,20}?)(?:吧)?[。！？]?$/)
  if(combo){let r=banCallName(card,combo[1],{at});r=setIdentityField(r.card,'callName',combo[2],{reason:'用户纠正',at});return{card:r.card,applied:{kind:'combo',receipt:`已禁用「${combo[1]}」，改叫「${combo[2]}」。`}}}
  const p=parseIdentityCorrection(text);if(!p)return{card:normalizeIdentityCard(card),applied:null}
  if(p.kind==='banCallName'){const r=banCallName(card,p.value,{at});return{card:r.card,applied:{...p,receipt:`已禁用称呼「${p.value}」，之后不再这样叫。`}}}
  if(p.kind==='banPronoun'){const c=normalizeIdentityCard(card);const cleared=c.fields.pronoun===p.value;const r=cleared?setIdentityField(c,'pronoun','',{reason:'用户纠正代词',at}):{card:c};return{card:r.card,applied:{...p,receipt:`已记下不用「${p.value}」称呼你。`}}}
  const r=setIdentityField(card,p.field,p.value,{reason:'用户纠正',at})
  return{card:r.card,applied:{...p,receipt:`已更新${p.field==='callName'?'称呼':p.field==='pronoun'?'代词':'名字'}为「${p.value}」。`}}
}
// 纠正重复 → 追源：扫注入源找仍含旧值/禁用称呼的现行文本
export function scanCorrectionSources({card,records=[],extraTexts=[]}={}){
  const c=normalizeIdentityCard(card);const hits=[]
  const banned=[...c.bannedCallNames]
  for(const r of records){if(r.state!=='current')continue;for(const b of banned)if(r.text?.includes(b))hits.push({source:'record',id:r.id,term:b,text:r.text})}
  for(const x of extraTexts)for(const b of banned)if(str(x.text).includes(b))hits.push({source:x.source||'extra',id:x.id||'',term:b,text:str(x.text)})
  return hits
}

// ---------- 记录库 ----------
export function blankMemoryState(){return {records:[],unresolved:[],threads:[],notes:[],tombstones:[],surfaced:{},rejected:[],migratedAt:null,migrationReport:null}}
export function normalizeMemoryState(raw){
  const s=blankMemoryState();if(!raw||typeof raw!=='object')return s
  s.records=Array.isArray(raw.records)?raw.records.filter(r=>r&&r.id&&str(r.text)).map(r=>({state:'current',level:'L1',hits:0,...r,text:str(r.text)})):[]
  s.unresolved=Array.isArray(raw.unresolved)?raw.unresolved.filter(u=>u&&u.id&&str(u.text)):[]
  s.threads=Array.isArray(raw.threads)?raw.threads.filter(t=>t&&t.id):[]
  s.notes=Array.isArray(raw.notes)?raw.notes.filter(n=>n&&n.id):[]
  s.tombstones=Array.isArray(raw.tombstones)?raw.tombstones.filter(t=>t&&(t.fingerprint||t.legacyId||t.prints)):[]
  s.surfaced=raw.surfaced&&typeof raw.surfaced==='object'&&!Array.isArray(raw.surfaced)?raw.surfaced:{}
  s.rejected=Array.isArray(raw.rejected)?[...new Set(raw.rejected.filter(x=>typeof x==='string'))].slice(-5000):[]
  s.migratedAt=typeof raw.migratedAt==='string'?raw.migratedAt:null
  s.migrationReport=raw.migrationReport&&typeof raw.migrationReport==='object'?raw.migrationReport:null
  return s
}
export const fingerprint=text=>{let h=5381;const t=str(text);for(let i=0;i<t.length;i++)h=((h<<5)+h+t.charCodeAt(i))>>>0;return 'fp'+h.toString(36)+'_'+t.length}
const normText=t=>str(t).replace(/[，。！？、,.!?\s]/g,'')
const isDestroyed=(s,text)=>s.tombstones.some(t=>t.fingerprint===fingerprint(text)||(t.norm&&normText(text).includes(t.norm)))
// 助手判断后写回：正文+当下状态；销毁过的永不复活；10分钟内同文去重
export function appendRecord(state,opts={}){
  return appendRecordRaw(normalizeMemoryState(state),opts)
}
// 批量迁移快路：s 已归一化时原地追加，避免每条整包 normalize 的 O(n²)
function appendRecordRaw(s,{text,currentState='',summary='',level='L1',anchor=null,by='',at,id,legacyId,recordState='current',hits=0,chain,supersededBy}={}){
  const body=str(text);if(!body)throw new Error('记忆正文不能为空')
  if(isDestroyed(s,body)||(legacyId&&s.tombstones.some(t=>t.legacyId===legacyId)))return{state:s,record:null,rejected:'destroyed'}
  const t=at??Date.now()
  const dup=legacyId?s.records.find(r=>r.legacyId===legacyId):s.records.find(r=>r.state==='current'&&r.text===body&&recordState==='current'&&t-(r.createdAtMs||0)<600000)
  if(dup)return{state:s,record:dup,deduped:true}
  const record={id:id||newMemoryId(),text:body.slice(0,8000),currentState:str(currentState).slice(0,2000),summary:str(summary).slice(0,1000)||body.slice(0,80),level:['L1','L2','L3'].includes(level)?level:'L1',anchor:anchor||null,by:str(by),state:recordState,hits:hits||0,createdAt:nowIso(t),createdAtMs:t,updatedAtMs:t,chain:Array.isArray(chain)?chain:[],...(legacyId?{legacyId}:{}),...(supersededBy?{supersededBy}:{})}
  s.records.push(record)
  s.rejected=s.rejected.filter(f=>f!==fingerprint(body))
  return{state:s,record}
}
// 变迁：新替旧留链，问现在只返 current
export function supersedeRecord(state,id,{text,currentState='',reason='',at}={}){
  const s=normalizeMemoryState(state);const old=s.records.find(r=>r.id===id)
  if(!old||old.state!=='current')return{state:s,record:null}
  if(str(text)===old.text)return{state:s,record:old,unchanged:true}
  const r=appendRecord(s,{text,currentState,level:old.level,anchor:old.anchor,at})
  if(!r.record)return{state:r.state,record:null,rejected:r.rejected}
  const ns=r.state;const o=ns.records.find(x=>x.id===id);o.state='superseded';o.supersededBy=r.record.id
  const rec=ns.records.find(x=>x.id===r.record.id);rec.chain=[...(old.chain||[]),{id:old.id,text:old.text,reason:str(reason),at:nowIso(at)}]
  return{state:ns,record:rec}
}
// 撤回/更正账本
export function correctRecord(state,id,{text='',reason='',at}={}){
  if(str(text))return supersedeRecord(state,id,{text,reason:reason||'更正',at})
  const s=normalizeMemoryState(state);const r=s.records.find(x=>x.id===id)
  if(!r)return{state:s,record:null}
  r.state='retracted';r.retractReason=str(reason);r.retractedAt=nowIso(at);return{state:s,record:r}
}
// 清理：软删进回收站；destroy 永久+墓碑指纹防复活
export function cleanupRecord(state,id,{destroy=false,reason='',at}={}){
  const s=normalizeMemoryState(state);const r=s.records.find(x=>x.id===id)
  if(!r)return{state:s,removed:null}
  if(destroy){s.tombstones.push({fingerprint:fingerprint(r.text),norm:normText(r.text),...(r.legacyId?{legacyId:r.legacyId}:{}),at:nowIso(at),reason:str(reason)})
    const norm=normText(r.text)
    s.records=s.records.filter(x=>x.id!==id&&!(norm&&normText(x.text).includes(norm)))
    for(const x of s.records){x.chain=(x.chain||[]).filter(c=>!(norm&&normText(c.text).includes(norm)));if(norm&&normText(x.currentState).includes(norm))x.currentState='';if(norm&&normText(x.summary).includes(norm))x.summary=x.text.slice(0,80)}
    s.notes=s.notes.filter(n=>!(norm&&normText(n.text).includes(norm)))
    s.unresolved=s.unresolved.filter(u=>!(norm&&normText(u.text).includes(norm)))
    s.threads=s.threads.filter(t=>!(norm&&normText(t.text).includes(norm)))
    delete s.surfaced[id]
    return{state:s,removed:r,destroyed:true}}
  r.state='trashed';r.trashedAt=nowIso(at);return{state:s,removed:r}
}
export function restoreRecord(state,id){
  const s=normalizeMemoryState(state);const r=s.records.find(x=>x.id===id)
  if(!r||r.state!=='trashed')return{state:s,record:null} // 只能恢复回收站，不能翻用户撤回/取代
  r.state='current';delete r.trashedAt;return{state:s,record:r}
}

// ---------- 未解决清单：他自己记、自己划 ----------
export function unresolvedOp(state,{action,text='',id='',by='',at}={}){
  const s=normalizeMemoryState(state)
  if(action==='add'){const body=str(text);if(!body)throw new Error('未解决事项不能为空')
    const dup=s.unresolved.find(u=>u.status==='open'&&u.text===body);if(dup)return{state:s,item:dup,deduped:true}
    const item={id:newMemoryId('open'),text:body,status:'open',by:str(by),createdAt:nowIso(at)};s.unresolved.push(item);return{state:s,item}}
  if(action==='close'){const u=s.unresolved.find(x=>x.id===id||x.text===str(text));if(!u)return{state:s,item:null}
    u.status='closed';u.closedAt=nowIso(at);return{state:s,item:u}}
  return{state:s,items:s.unresolved.filter(u=>u.status==='open')}
}

// ---------- 会话线索 ----------
export function threadClose(state,{text,at}={}){
  const s=normalizeMemoryState(state);const body=str(text);if(!body)throw new Error('线索不能为空')
  const thread={id:newMemoryId('thread'),text:body,at:nowIso(at)};s.threads.push(thread);s.threads=s.threads.slice(-400)
  return{state:s,thread}
}

// ---------- 便条：人写，助手判断回话 ----------
export function addNote(state,{text,at}={}){
  const s=normalizeMemoryState(state);const body=str(text);if(!body)throw new Error('便条不能为空')
  const note={id:newMemoryId('note'),text:body,status:'pending',at:nowIso(at)};s.notes.push(note);return{state:s,note}
}
export function replyNote(state,id,{reply,applied=false,at}={}){
  const s=normalizeMemoryState(state);const n=s.notes.find(x=>x.id===id)
  if(!n)return{state:s,note:null}
  n.status='replied';n.reply=str(reply);n.applied=!!applied;n.repliedAt=nowIso(at);return{state:s,note:n}
}

// ---------- 检索：字面+bigram，向量只作辅助且有下限 ----------
const bigrams=t=>{const s=str(t).replace(/\s+/g,'');const out=new Set();for(let i=0;i<s.length-1;i++)out.add(s.slice(i,i+2));return out}
export function lexicalScore(query,text){
  const q=str(query),t=str(text);if(!q||!t)return 0
  if(t.includes(q))return 1
  const qb=bigrams(q),tb=bigrams(t);if(!qb.size)return 0
  let hit=0;for(const b of qb)if(tb.has(b))hit++
  return hit/qb.size
}
export function searchRecords(state,{query='',limit=8,includeHistory=false,allowL3=true,vectorScores=null,vectorFloor=0.55}={}){
  const s=normalizeMemoryState(state)
  const pool=s.records.filter(r=>(includeHistory?['current','superseded','archived'].includes(r.state):r.state==='current')&&(allowL3||r.level!=='L3'))
  const scored=pool.map(r=>{
    const lex=lexicalScore(query,r.text+' '+r.summary+' '+r.currentState)
    const vec=vectorScores?.[r.id]
    // 向量不沾边不递：低于下限的向量分不计入
    const vecOk=typeof vec==='number'&&vec>=vectorFloor?vec:0
    const score=Math.max(lex,vecOk)*(1+Math.min(r.hits||0,10)*0.02) // 用进不废退，无时间衰减
    return{record:r,score,lex,vec:vecOk}
  }).filter(x=>x.score>=0.18).sort((a,b)=>((b.record.state==='current')-(a.record.state==='current'))||b.score-a.score).slice(0,Math.max(1,Math.min(limit,20)))
  return scored.map(x=>({id:x.record.id,text:x.record.text,currentState:x.record.currentState,level:x.record.level,anchor:x.record.anchor,score:+x.score.toFixed(3),
    ...(includeHistory&&x.record.chain?.length?{history:x.record.chain}:{})}))
}
// 自动浮现：够格才递，留空优先；当天新事静默；一本冷却账
export function surfaceRecords(state,{query='',at,allowL3=true,vectorScores=null,floor=0.35,silenceMinutes=120,cooldownHours=24}={}){
  const s=normalizeMemoryState(state);const t=at??Date.now()
  const hits=searchRecords(s,{query,limit:6,allowL3,vectorScores})
  const out=[]
  for(const h of hits){
    if(h.score<floor)continue
    const r=s.records.find(x=>x.id===h.id)
    if(r?.createdAtMs&&t-r.createdAtMs<silenceMinutes*60000)continue
    const last=s.surfaced[h.id]||0
    if(t-last<cooldownHours*3600000)continue
    out.push(h);if(out.length>=2)break
  }
  if(out.length){for(const h of out){s.surfaced[h.id]=t;const r=s.records.find(x=>x.id===h.id);if(r)r.hits=(r.hits||0)+1}}
  return{state:s,surfaced:out}
}
// 换窗召回：未回便条+未解决+上次线索+新近记录
export function sessionStart(state,{allowL3=true,limit=5}={}){
  const s=normalizeMemoryState(state)
  return{
    notes:s.notes.filter(n=>n.status==='pending'),
    unresolved:s.unresolved.filter(u=>u.status==='open'),
    thread:s.threads[s.threads.length-1]||null,
    recent:s.records.filter(r=>r.state==='current'&&(allowL3||r.level!=='L3')).slice(-limit).reverse()
      .map(r=>({id:r.id,text:r.text,currentState:r.currentState,level:r.level})),
  }
}
export function sessionStartContext(state,opts={}){
  const x=sessionStart(state,opts);const lines=[];const lean=opts.lean
  if(x.notes.length)lines.push('【未回便条（先判断改不改并回话）】\n'+x.notes.map(n=>`- (${n.id}) ${n.text}`).join('\n'))
  if(x.unresolved.length)lines.push('【未解决清单（你自己记的，完了就划掉）】\n'+x.unresolved.map(u=>`- (${u.id}) ${u.text}`).join('\n'))
  if(x.thread&&!lean)lines.push('【上次聊到】\n'+x.thread.text)
  if(x.recent.length&&!lean)lines.push('【最近记下的】\n'+x.recent.map(r=>`- ${r.text}${r.currentState?'（当下：'+r.currentState+'）':''}`).join('\n'))
  return lines.join('\n\n')
}
// ---------- 全量迁移映射（旧管线 → core 唯一源） ----------
// lifecycle: active→current, archived→archived, candidate→candidate(待确认),
// rejected→指纹清单不复活, retracted/superseded→留链状态, 未完→未解决,
// 中期摘要→线索, 画像→便条(助手判断), 墓碑指纹并入, L3 不降级, 锚点/时间保留。
const LEVEL_RANK={L1:1,L2:2,L3:3}
export const levelOfLegacy=(e={})=>{
  const raw=str(e.level||e.privacyLevel||e.privacy_level||e.privacy||e.sensitivity||e.category||e.scope).toLowerCase()
  if(raw==='l3'||raw.includes('l3_intimate')||['亲密边界','私密边界','亲密偏好','私密偏好','高度私密','成人向','intimate_boundary'].includes(raw))return 'L3'
  if(raw==='l2'||raw.includes('l2_personal'))return 'L2'
  return 'L1'
}
const timeMs=v=>{const t=typeof v==='number'?v:Date.parse(v||'');return Number.isFinite(t)&&t>0?t:undefined}
export const anchorOfLegacy=(e={})=>{
  if(e.anchor&&typeof e.anchor==='object')return e.anchor
  const src=e.source&&typeof e.source==='object'?e.source:{}
  const conversationId=e.conversationId||e.sourceConversationId||src.sessionId||src.conversationId||''
  const messageId=e.messageId||src.startMessageId||src.messageId||(Array.isArray(e.sourceMessageIds)?e.sourceMessageIds[0]:'')||''
  const at=e.occurredAt||src.occurredAt||e.createdAt||''
  if(!conversationId&&!messageId&&!at)return null
  return {conversationId:String(conversationId||''),messageId:String(messageId||''),...(at?{at:String(at)}:{}),...(src.coreQuote?{quote:String(src.coreQuote).slice(0,300)}:{})}
}
const legacyText=e=>str(e?.text||e?.content||e?.summary||e?.statement||e?.title)
export function migrateLegacyToCore({entries=[],summaries=[],traits=[],events=[],latentRecords=[],tombstones=[],destroyedIds=[],destroyedPrints=[],existing=null,at}={}){
  let s=existing?normalizeMemoryState(existing):blankMemoryState()
  const conflicts=[];const report={records:0,archived:0,candidate:0,superseded:0,retracted:0,rejected:0,unresolved:0,threads:0,notes:0,tombstones:0,skippedDestroyed:0,skippedDuplicate:0,latent:0}
  // 墓碑先行：销毁过的永不因迁移复活
  const deadIds=new Set(destroyedIds.map(String))
  for(const t of tombstones||[]){
    const row=typeof t==='string'?{fingerprint:t}:t
    if(!row||(!row.fingerprint&&!row.legacyId&&!row.id))continue
    const legacyId=row.legacyId||row.id||row.memoryId
    if(legacyId)deadIds.add(String(legacyId))
    if(!s.tombstones.some(x=>(row.fingerprint&&x.fingerprint===row.fingerprint)||(legacyId&&x.legacyId===legacyId))){
      s.tombstones.push({...(row.fingerprint?{fingerprint:row.fingerprint}:{}),...(row.norm?{norm:row.norm}:{}),...(legacyId?{legacyId:String(legacyId)}:{}),at:row.at||row.destroyedAt||nowIso(at)});report.tombstones++
    }
  }
  for(const id of deadIds)
    if(!s.tombstones.some(x=>x.legacyId===id)){s.tombstones.push({legacyId:id,at:nowIso(at)});report.tombstones++}
  if(Array.isArray(destroyedPrints)&&destroyedPrints.length){
    const prints=[...new Set(destroyedPrints.filter(x=>typeof x==='string'))].slice(0,20000)
    const old=s.tombstones.find(t=>Array.isArray(t.prints))
    if(old)old.prints=[...new Set([...old.prints,...prints])].slice(0,20000)
    else s.tombstones.push({prints,at:nowIso(at)})
  }
  // 已有 core 先按墓碑 scrub
  s=scrubDestroyed(s)
  const byLegacy=new Map(s.records.filter(r=>r.legacyId).map(r=>[r.legacyId,r]))
  const byText=new Map()
  for(const r of s.records){const k=normText(r.text);if(k&&!byText.has(k))byText.set(k,r)}
  const addRecord=(e,source)=>{
    const body=legacyText(e);if(!body)return null
    const legacyId=e.id?String(e.id):''
    if(legacyId&&deadIds.has(legacyId)){report.skippedDestroyed++;return null}
    if(isDestroyed(s,body)){report.skippedDestroyed++;return null}
    const lifecycle=str(e.lifecycle||e.state||'active').toLowerCase()
    const factState=str(e.factState||'').toLowerCase()
    if(lifecycle==='rejected'||factState==='rejected'){
      const fp=fingerprint(body);if(!s.rejected.includes(fp))s.rejected.push(fp);report.rejected++;return null
    }
    if(s.rejected.includes(fingerprint(body))&&source!=='latent'){report.rejected++;return null}
    let recordState='current'
    if(factState==='retracted'||lifecycle==='retracted')recordState='retracted'
    else if(factState==='superseded'||lifecycle==='superseded')recordState='superseded'
    else if(lifecycle==='archived'||e.manualArchive)recordState='archived'
    else if(lifecycle==='candidate'||lifecycle==='pending')recordState='candidate'
    else if(lifecycle==='trashed'||e.deletedAt)recordState='trashed'
    const level=levelOfLegacy(e)
    const existingRec=(legacyId&&byLegacy.get(legacyId))||byText.get(normText(body))
    if(existingRec){
      // 同文合并：等级只升不降，锚点补齐，状态以更「终局」为准
      if(LEVEL_RANK[level]>LEVEL_RANK[existingRec.level||'L1'])existingRec.level=level
      if(!existingRec.anchor)existingRec.anchor=anchorOfLegacy(e)
      const rank={current:0,candidate:1,archived:2,superseded:3,retracted:4,trashed:5}
      if((rank[recordState]??0)>(rank[existingRec.state]??0))existingRec.state=recordState
      if(existingRec.text!==body||(existingRec.by&&existingRec.by!==source))conflicts.push({text:body,kept:existingRec.id,dropped:source})
      report.skippedDuplicate++;return existingRec
    }
    const created=timeMs(e.occurredAt||e.createdAt||e.at)||at||Date.now()
    const title=str(e.title);const text=title&&body!==title&&!body.startsWith(title)?title+'：'+body:body
    const r=appendRecordRaw(s,{text,currentState:str(e.currentState?.summary||e.currentState||''),summary:str(e.summary||''),level,
      anchor:anchorOfLegacy(e),by:str(e.by||e.createdBy||source),at:created,legacyId:legacyId||undefined,recordState,
      hits:Number(e.wakeCount||e.recallCount||e.hits)||0,
      chain:Array.isArray(e.history)?e.history.slice(-20).map(h=>({id:String(h.id||''),text:str(h.state?.summary||h.text||''),reason:str(h.reason||''),at:h.changedAt||h.at||''})).filter(h=>h.text):[],
      supersededBy:e.nextFactId||e.supersededBy||undefined})
    s=r.state
    if(!r.record){if(r.rejected==='destroyed')report.skippedDestroyed++;return null}
    if(e.updatedAt)r.record.updatedAtMs=timeMs(e.updatedAt)||r.record.updatedAtMs
    byText.set(normText(r.record.text),r.record);if(legacyId)byLegacy.set(legacyId,r.record)
    report.records++;if(recordState==='archived')report.archived++;if(recordState==='candidate')report.candidate++
    if(recordState==='superseded')report.superseded++;if(recordState==='retracted')report.retracted++
    // 未完线头 → 未解决清单（记录本身保留）
    const work=str(e.ledgerWorkState||e.workState||'')
    const lifeOpen=e.life?.v===1&&!e.life.endedAt
    if((work==='open'||lifeOpen)&&recordState==='current'){
      const u=unresolvedOp(s,{action:'add',text:(title||body).slice(0,300),by:source,at:created});s=u.state;if(!u.deduped)report.unresolved++
    }
    return r.record
  }
  for(const e of entries||[])addRecord(e,'entry')
  for(const l of latentRecords||[]){const before=report.records;addRecord(l,'latent');if(report.records>before)report.latent++}
  for(const ev of events||[]){
    const body=legacyText(ev);if(!body)continue
    if(ev.closed||ev.status==='closed'||ev.status==='done')addRecord(ev,'event-closed')
    else{const u=unresolvedOp(s,{action:'add',text:body.slice(0,300),by:'event',at:timeMs(ev.createdAt||ev.at)||at});s=u.state;if(!u.deduped)report.unresolved++}
  }
  for(const sm of summaries||[]){
    const body=str(sm.text||sm.summary||sm.detail);if(!body)continue
    const label=sm.date?`[历史摘要 ${sm.date}] `:'[历史摘要] '
    if(s.threads.some(t=>t.text===label+body))continue
    const r=threadClose(s,{text:(label+body).slice(0,4000),at:timeMs(sm.at||sm.date)||at});s=r.state;report.threads++
  }
  const traitCandidates=[]
  for(const t of traits||[]){
    const body=str(t.statement||t.text);if(!body)continue
    traitCandidates.push(body)
    if(t.deletedAt||t.status==='rejected')continue
    const noteText='[画像候选·请判断] '+body
    if(s.notes.some(n=>n.text===noteText))continue
    const r=addNote(s,{text:noteText,at:timeMs(t.updatedAt||t.createdAt)||at});s=r.state;report.notes++
  }
  s=enforceCoreCaps(s)
  s.migratedAt=nowIso(at);s.migrationReport={...report,conflicts:conflicts.length,at:s.migratedAt}
  return{state:s,conflicts,traitCandidates,report}
}
// 墓碑 scrub：记录/便条/未解决/线索/链里含销毁原文的一律清
export function scrubDestroyed(state){
  const s=normalizeMemoryState(state)
  const norms=s.tombstones.map(t=>t.norm).filter(Boolean)
  const fps=new Set(s.tombstones.map(t=>t.fingerprint).filter(Boolean))
  const legacyIds=new Set(s.tombstones.map(t=>t.legacyId).filter(Boolean))
  const hit=text=>{const n=normText(text);return fps.has(fingerprint(text))||norms.some(x=>x&&n.includes(x))}
  s.records=s.records.filter(r=>!(r.legacyId&&legacyIds.has(r.legacyId))&&!hit(r.text))
  for(const r of s.records){r.chain=(r.chain||[]).filter(c=>!hit(c.text));if(hit(r.currentState))r.currentState='';if(hit(r.summary))r.summary=r.text.slice(0,80)}
  s.notes=s.notes.filter(n=>!hit(n.text)&&!hit(n.reply||''))
  s.unresolved=s.unresolved.filter(u=>!hit(u.text))
  s.threads=s.threads.filter(t=>!hit(t.text))
  const alive=new Set(s.records.map(r=>r.id))
  for(const id of Object.keys(s.surfaced))if(!alive.has(id))delete s.surfaced[id]
  return s
}
// 容量上限/归档：整包 localStorage 不无限涨。超限最旧 current(L1优先)→archived，
// 仍可 history 检索；回收站/已闭未解决/已回便条/线索/冷却账各有上限。
export const CORE_CAPS={records:6000,current:4000,unresolvedOpen:300,unresolvedClosed:200,notesPending:200,notesReplied:100,threads:400,surfaced:2000,textChars:8000}
export function enforceCoreCaps(state){
  const s=normalizeMemoryState(state)
  const current=s.records.filter(r=>r.state==='current')
  if(current.length>CORE_CAPS.current){
    const sorted=[...current].sort((a,b)=>(LEVEL_RANK[a.level||'L1']-LEVEL_RANK[b.level||'L1'])||((a.createdAtMs||0)-(b.createdAtMs||0)))
    for(const r of sorted.slice(0,current.length-CORE_CAPS.current))r.state='archived'
  }
  if(s.records.length>CORE_CAPS.records){
    const dropRank={trashed:0,rejected:0,candidate:1,archived:2,superseded:3,retracted:4,current:5}
    const sorted=[...s.records].sort((a,b)=>((dropRank[a.state]??5)-(dropRank[b.state]??5))||((a.createdAtMs||0)-(b.createdAtMs||0)))
    const drop=new Set(sorted.slice(0,s.records.length-CORE_CAPS.records).map(r=>r.id))
    s.records=s.records.filter(r=>!drop.has(r.id))
  }
  const open=s.unresolved.filter(u=>u.status==='open'),closed=s.unresolved.filter(u=>u.status!=='open')
  s.unresolved=[...open.slice(-CORE_CAPS.unresolvedOpen),...closed.slice(-CORE_CAPS.unresolvedClosed)]
  const pending=s.notes.filter(n=>n.status==='pending'),replied=s.notes.filter(n=>n.status!=='pending')
  s.notes=[...pending.slice(-CORE_CAPS.notesPending),...replied.slice(-CORE_CAPS.notesReplied)]
  s.threads=s.threads.slice(-CORE_CAPS.threads)
  const surfaced=Object.entries(s.surfaced).sort((a,b)=>b[1]-a[1]).slice(0,CORE_CAPS.surfaced)
  s.surfaced=Object.fromEntries(surfaced)
  return s
}
// 两份 core 合并（备份恢复/云快照/跨模式）：并集+墓碑优先+L3不降级+终局状态优先
export function mergeCoreStates(a,b){
  const left=normalizeMemoryState(a),right=normalizeMemoryState(b)
  let s={...blankMemoryState(),
    tombstones:[...left.tombstones,...right.tombstones.filter(t=>!left.tombstones.some(x=>x.fingerprint===t.fingerprint&&x.legacyId===t.legacyId))],
    rejected:[...new Set([...left.rejected,...right.rejected])],
    migratedAt:right.migratedAt||left.migratedAt,migrationReport:right.migrationReport||left.migrationReport}
  const rank={current:0,candidate:1,archived:2,superseded:3,retracted:4,trashed:5}
  const byKey=new Map()
  for(const r of [...left.records,...right.records]){
    const key=r.legacyId?'legacy:'+r.legacyId:'text:'+normText(r.text)
    const old=byKey.get(key)
    if(!old){byKey.set(key,{...r});continue}
    const newer=(r.updatedAtMs||r.createdAtMs||0)>=(old.updatedAtMs||old.createdAtMs||0)?r:old
    const merged={...old,...newer}
    merged.level=LEVEL_RANK[r.level||'L1']>LEVEL_RANK[old.level||'L1']?r.level:old.level
    merged.state=(rank[r.state]??0)>(rank[old.state]??0)?r.state:old.state
    merged.anchor=merged.anchor||old.anchor||r.anchor
    merged.hits=Math.max(old.hits||0,r.hits||0)
    merged.chain=[...(old.chain||[]),...(r.chain||[])].filter((c,i,arr)=>arr.findIndex(x=>x.text===c.text)===i).slice(-20)
    byKey.set(key,merged)
  }
  s.records=[...byKey.values()]
  const unresolved=new Map()
  for(const u of [...left.unresolved,...right.unresolved]){
    const key=normText(u.text);const old=unresolved.get(key)
    if(!old||(u.status==='closed'&&old.status!=='closed'))unresolved.set(key,u)
  }
  s.unresolved=[...unresolved.values()]
  const notes=new Map()
  for(const n of [...left.notes,...right.notes]){const old=notes.get(n.id);if(!old||(n.status==='replied'&&old.status!=='replied'))notes.set(n.id,n)}
  s.notes=[...notes.values()]
  const threads=new Map()
  for(const t of [...left.threads,...right.threads])threads.set(t.text,t)
  s.threads=[...threads.values()].sort((x,y)=>String(x.at).localeCompare(String(y.at)))
  s.surfaced={...left.surfaced}
  for(const [id,at] of Object.entries(right.surfaced))s.surfaced[id]=Math.max(s.surfaced[id]||0,at||0)
  return enforceCoreCaps(scrubDestroyed(s))
}
export function mergeIdentityCards(existing,incoming){
  const a=normalizeIdentityCard(existing),b=normalizeIdentityCard(incoming);const conflicts=[]
  for(const f of IDENTITY_FIELDS){
    if(!a.fields[f]&&b.fields[f])a.fields[f]=b.fields[f]
    else if(a.fields[f]&&b.fields[f]&&a.fields[f]!==b.fields[f])conflicts.push({field:f,kept:a.fields[f],others:[b.fields[f]]})
  }
  a.bannedCallNames=[...new Set([...a.bannedCallNames,...b.bannedCallNames])].slice(0,20)
  if(a.bannedCallNames.includes(a.fields.callName))a.fields.callName=''
  const seen=new Set(a.history.map(h=>JSON.stringify(h)))
  a.history=[...a.history,...b.history.filter(h=>!seen.has(JSON.stringify(h)))].slice(-100)
  const pseen=new Set(a.proposals.map(p=>p.id))
  a.proposals=[...a.proposals,...b.proposals.filter(p=>!pseen.has(p.id))].slice(-20)
  a.migrationConflicts=[...(a.migrationConflicts||[]),...(b.migrationConflicts||[]),...conflicts].slice(-20)
  return{card:a,conflicts}
}
// 历史原文召回抑制（改读 core）：撤回/销毁锚点消息不进历史，取代只在明确回顾时放行
export function coreHistoryAllowed(state,message,{historyQuery=false}={}){
  if(!message)return true
  const s=normalizeMemoryState(state)
  const id=String(message.id||'')
  for(const r of s.records){
    if(r.state==='retracted'&&id&&r.anchor?.messageId===id)return false
    if(r.state==='superseded'&&!historyQuery&&id&&r.anchor?.messageId===id&&r.chain?.length)return false
  }
  const content=str(message.content||message.text)
  if(content&&s.tombstones.some(t=>t.norm&&normText(content).includes(t.norm)))return false
  return true
}
export const coreHistoryEpoch=state=>{const s=normalizeMemoryState(state);return s.records.filter(r=>['retracted','superseded'].includes(r.state)).length+':'+s.tombstones.length}
// Latent harvest 结果解析：工具返回可能是 JSON 文本/结构化，尽量保 L3/锚点/时间
export function parseLatentHarvest(results){
  const records=[];const seen=new Set()
  const push=row=>{
    if(!row||typeof row!=='object')return
    const text=str(row.text||row.content||row.fact||row.summary||row.statement)
    if(!text||seen.has(normText(text)))return
    seen.add(normText(text))
    records.push({id:row.id?String(row.id):undefined,text,level:levelOfLegacy(row),
      anchor:anchorOfLegacy(row),createdAt:row.createdAt||row.occurredAt||row.at,
      lifecycle:row.lifecycle||row.state||'active',factState:row.factState,summary:str(row.summary||'')})
  }
  const walk=value=>{
    if(!value)return
    if(typeof value==='string'){
      const trimmed=value.trim()
      if(trimmed.startsWith('{')||trimmed.startsWith('[')){try{walk(JSON.parse(trimmed));return}catch{}}
      for(const line of trimmed.split(/\n+/)){const t=line.replace(/^[-•*\d.、\s]+/,'').trim();if(t.length>=4)push({text:t})}
      return
    }
    if(Array.isArray(value)){for(const v of value)walk(v);return}
    if(typeof value==='object'){
      if(value.text||value.content||value.fact||value.summary||value.statement)push(value)
      for(const key of ['records','items','results','memories','facts','unresolved','notes','threads','recent','content','structuredContent','result','data'])if(value[key]!==undefined)walk(value[key])
    }
  }
  for(const r of results||[])walk(r)
  return records
}
// 8 工具定义（判断权在助手）
export const MEMORY_TOOLS=[
 {name:'memory_session_start',description:'换窗召回：未回便条、未解决清单、上次线索、最近记录。开场先看。',parameters:{type:'object',properties:{},additionalProperties:false}},
 {name:'memory_search',description:'检索自己的记忆（含翻原话锚点）。问现在只返当前，问以前带 history=true。',parameters:{type:'object',properties:{query:{type:'string'},history:{type:'boolean'}},required:['query'],additionalProperties:false}},
 {name:'memory_append',description:'你判断值得记时自己写回：正文+当下状态。不要记评语。回便条时带 noteId，text 写回话。',parameters:{type:'object',properties:{text:{type:'string'},currentState:{type:'string'},level:{type:'string',enum:['L1','L3']},noteId:{type:'string'}},required:['text'],additionalProperties:false}},
 {name:'memory_supersede',description:'事实变了：新记录取代旧的，留变迁链。',parameters:{type:'object',properties:{id:{type:'string'},text:{type:'string'},currentState:{type:'string'},reason:{type:'string'}},required:['id','text'],additionalProperties:false}},
 {name:'memory_correct',description:'记错了：给 text 更正，只给 reason 撤回。',parameters:{type:'object',properties:{id:{type:'string'},text:{type:'string'},reason:{type:'string'}},required:['id'],additionalProperties:false}},
 {name:'memory_cleanup',description:'清理：默认进回收站；destroy=true 永久销毁且永不复活（需用户确认）。',parameters:{type:'object',properties:{id:{type:'string'},destroy:{type:'boolean'}},required:['id'],additionalProperties:false}},
 {name:'memory_unresolved',description:'未解决清单你自己记自己划：action=add/close/list。悬着没完的事记，完了划。',parameters:{type:'object',properties:{action:{type:'string',enum:['add','close','list']},text:{type:'string'},id:{type:'string'}},required:['action'],additionalProperties:false}},
 {name:'memory_thread_close',description:'会话收尾：记下聊到哪、什么状态，下次开场带回。',parameters:{type:'object',properties:{text:{type:'string'}},required:['text'],additionalProperties:false}},
]
export function runMemoryTool(state,name,args={},ctx={}){
  const allowL3=ctx.allowL3!==false
  switch(name){
    case 'memory_session_start':return{state:normalizeMemoryState(state),result:sessionStartContext(state,{allowL3})}
    case 'memory_search':return{state:normalizeMemoryState(state),result:searchRecords(state,{query:args.query,includeHistory:!!args.history,allowL3,vectorScores:ctx.vectorScores})}
    case 'memory_append':{let st=state;if(args.noteId){st=replyNote(st,args.noteId,{reply:args.text,applied:true}).state;return{state:st,result:{saved:true,noteReplied:true}}}const r=appendRecord(st,{...args,by:ctx.by});return{state:r.state,result:r.record?{id:r.record.id,saved:true,deduped:!!r.deduped}:{saved:false,rejected:r.rejected}}}
    case 'memory_supersede':{const r=supersedeRecord(state,args.id,args);return{state:r.state,result:r.record?{id:r.record.id,saved:true}:{saved:false}}}
    case 'memory_correct':{const r=correctRecord(state,args.id,args);return{state:r.state,result:{saved:!!r.record}}}
    case 'memory_cleanup':{if(args.destroy&&!ctx.destroyConfirmed)return{state:normalizeMemoryState(state),result:{saved:false,needsConfirmation:true}}
      const r=cleanupRecord(state,args.id,{destroy:!!args.destroy});return{state:r.state,result:{saved:!!r.removed,destroyed:!!r.destroyed}}}
    case 'memory_unresolved':{const r=unresolvedOp(state,{...args,by:ctx.by});return{state:r.state,result:r.items||r.item}}
    case 'memory_thread_close':{const r=threadClose(state,args);return{state:r.state,result:{id:r.thread.id,saved:true,proposeCallName:args.proposeCallName||null}}}
    default:throw new Error('未知记忆工具 '+name)
  }
}
