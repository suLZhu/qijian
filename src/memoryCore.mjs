// 记忆重做核心（clean-room）：四层 = 身份卡(常驻) / 记录库(按需) / 未解决清单 / 会话线索。
// 判断权在助手：他自己判断、自己记、自己划。后台只兜底。纯函数，状态由调用方持久化。
const str=v=>String(v??'').trim()
const nowIso=t=>new Date(t??Date.now()).toISOString()
let seq=0
export const newMemoryId=(p='mem')=>`${p}_${Date.now().toString(36)}${(++seq).toString(36)}${Math.random().toString(36).slice(2,7)}`

// ---------- 身份卡：用户级唯一源，可逆不锁死 ----------
export const IDENTITY_FIELDS=['name','callName','pronoun','identity','relationship','preferences','notes','principles']
export function blankIdentityCard(){return {fields:Object.fromEntries(IDENTITY_FIELDS.map(f=>[f,''])),bannedCallNames:[],history:[],proposals:[],migrationConflicts:[]}}
export function normalizeIdentityCard(rawInput){
  const c=blankIdentityCard()
  let raw=parseMaybeJson(rawInput)
  // 损坏抢救面：顶层数组（禁用名数组/[卡]）也认，不整份丢禁用称呼
  if(Array.isArray(raw)){
    const banned=raw.filter(x=>typeof x==='string')
    const cards=raw.filter(x=>x&&typeof x==='object'&&!Array.isArray(x))
    raw=cards.length?{...Object.assign({},...cards),bannedCallNames:[...banned,...cards.flatMap(x=>canonicalStringList(x.bannedCallNames))]}:{bannedCallNames:banned}
  }
  if(!raw||typeof raw!=='object')return c
  const fieldsRaw=parseMaybeJson(raw.fields)
  const fields=fieldsRaw&&typeof fieldsRaw==='object'&&!Array.isArray(fieldsRaw)?fieldsRaw:{}
  for(const f of IDENTITY_FIELDS)c.fields[f]=str(fields[f]??raw[f]).slice(0,f==='preferences'||f==='notes'||f==='principles'?800:120)
  // banned 字符串化（'["先生"]'/单名/顿号串）抢救，不当异形丢弃
  c.bannedCallNames=canonicalStringList(raw.bannedCallNames).slice(0,20)
  const arr=v=>{const p=parseMaybeJson(v);return Array.isArray(p)?p:[]}
  c.history=arr(raw.history).filter(h=>h&&IDENTITY_FIELDS.includes(h.field)).slice(-100)
  c.proposals=arr(raw.proposals).filter(p=>p&&p.id&&IDENTITY_FIELDS.includes(p.field)).slice(-20)
  c.migrationConflicts=arr(raw.migrationConflicts).filter(x=>x&&IDENTITY_FIELDS.includes(x.field)).slice(-20)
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
// 等级判定深扫：L3 标记常嵌在 currentState/source/history/state 里，
// 只看顶层会把私密降级成 L1 进群聊。正文类字段不扫（文本里提到
// 「私密」不等于等级），只认等级字段与 tags。旧库/服务器行还常把
// 嵌套对象 JSON 字符串化（current_state/history/source 是字符串、
// tags 是 '["L3_intimate"]' 或逗号串），不 parseMaybeJson 深扫
// 同样降级——字符串值只要像 JSON 就解析后继续扫。
export const LEVEL_RANK={L1:1,L2:2,L3:3}
const LEVEL_FIELDS=['level','privacyLevel','privacy_level','privacy','sensitivity','category','scope','visibility','access','confidentiality','classification','tier']
const L3_NAMES=new Set(['l3','l3_intimate','intimate_boundary','亲密边界','私密边界','亲密偏好','私密偏好','高度私密','成人向','intimate','private','私密','亲密','confidential','sensitive','secret','restricted','仅自己可见','仅本人可见'])
const L2_NAMES=new Set(['l2','l2_personal','personal','个人','私人'])
export const parseMaybeJson=(v,depth=0)=>{
  if(typeof v!=='string'||depth>3)return v
  const t=v.trim()
  if(!t.startsWith('{')&&!t.startsWith('[')&&!t.startsWith('"'))return v
  try{
    const parsed=JSON.parse(t)
    // 双重编码（JSON 串里再包 JSON 串）继续解一层
    return typeof parsed==='string'?parseMaybeJson(parsed,depth+1):parsed
  }catch{return v}
}
// 字符串清单抢救：数组/JSON 字符串化/对象映射键/分隔串统一成数组。
// 禁用称呼与 rejected 共用，损坏形态不整份丢。
export function canonicalStringList(value){
  const parsed=parseMaybeJson(value)
  if(Array.isArray(parsed))return [...new Set(parsed.flatMap(x=>typeof x==='string'?[x.trim()]:[]).filter(Boolean))]
  if(parsed&&typeof parsed==='object')
    return [...new Set(Object.entries(parsed).filter(([,v])=>v!==false&&v!==null&&v!==undefined&&v!==0&&v!=='').map(([k])=>k.trim()).filter(Boolean))]
  if(typeof parsed==='string'){
    const t=parsed.trim();if(!t)return []
    // 分隔串才拆（中文分号/顿号/逗号）；单个名字含空格不拆碎
    if(/[、，,；;]/.test(t))return [...new Set(t.split(/[、，,；;]+/).map(x=>x.trim()).filter(Boolean))]
    return [t]
  }
  return []
}
// 墓碑抢救统一口径：数组/字符串化/对象映射/单串/norm-only 全认。
// 对象映射键可能是 legacyId 也可能是 fingerprint，两边都登记
// scrub（误登记另一边只多拦同名 id，不漏销毁标记）。
export function canonicalTombstones(value){
  const parsed=parseMaybeJson(value)
  const one=(row,key)=>{
    if(typeof row==='string'){
      const t=row.trim();if(!t)return key?[{legacyId:key,fingerprint:key}]:[]
      // 映射值是字符串：键是 id、值是 norm 原文，两边都登记
      return key?[{legacyId:key,fingerprint:key,norm:t}]:[{fingerprint:t,legacyId:t}]
    }
    if(Array.isArray(row)){
      const prints=row.filter(x=>typeof x==='string')
      return key&&prints.length?[{legacyId:key,fingerprint:key,prints}]:row.flatMap(x=>one(x))
    }
    if(row===true||row===1)return key?[{legacyId:key,fingerprint:key}]:[]
    if(!row||typeof row!=='object')return key&&row?[{legacyId:key,fingerprint:key}]:[]
    const printsRaw=parseMaybeJson(row.prints)
    const prints=Array.isArray(printsRaw)?printsRaw.filter(x=>typeof x==='string'):[]
    const legacyId=str(row.legacyId||row.legacy_id||row.id||row.memoryId||row.memory_id||key||'')
    const fingerprintValue=str(row.fingerprint||row.fp||(key&&key.startsWith('fp')?key:''))
    const norm=str(row.norm||row.normalized||'')
    if(!legacyId&&!fingerprintValue&&!norm&&!prints.length)return []
    return [{...row,
      ...(legacyId?{legacyId}:{}),
      ...(fingerprintValue?{fingerprint:fingerprintValue}:{}),
      ...(norm?{norm}:{}),
      ...(prints.length?{prints}:{})}]
  }
  if(Array.isArray(parsed))return parsed.flatMap(x=>one(x))
  if(parsed&&typeof parsed==='object'){
    // 单条墓碑对象 vs 对象映射：带墓碑字段的是单条，否则按映射拆
    if(parsed.fingerprint||parsed.legacyId||parsed.norm||parsed.prints||parsed.id||parsed.memoryId)return one(parsed)
    return Object.entries(parsed).flatMap(([k,v])=>one(v,k))
  }
  if(typeof parsed==='string'&&parsed.trim())
    return parsed.split(/[、，,；;\s]+/).filter(Boolean).flatMap(x=>one(x))
  return []
}
const truthyFlag=v=>v===true||v===1||(typeof v==='string'&&['true','yes','1'].includes(v.trim().toLowerCase()))
export function levelOfLegacy(e={},depth=0){
  if(depth>8)return 'L1'
  let best='L1'
  const consider=v=>{
    if(typeof v==='number')return // 数值只在等级字段认（tag '3' 不是等级）
    const raw=str(v).toLowerCase();if(!raw)return
    if(L3_NAMES.has(raw)||raw.includes('l3_intimate')||/(^|[^a-z0-9])l3([^a-z0-9]|$)/.test(raw)
      ||raw.includes('私密')||raw.includes('亲密边界')||raw.endsWith(':private')||raw.endsWith('=private')||/(level|tier|privacy)[^a-z0-9]?3\b/.test(raw))best='L3'
    else if(best!=='L3'&&(L2_NAMES.has(raw)||raw.includes('l2_personal')||/(^|[^a-z0-9])l2([^a-z0-9]|$)/.test(raw)))best='L2'
  }
  // 等级字段数值形态：level:3 / privacyLevel:'3' / tier:2
  const considerLevelField=v=>{
    const n=typeof v==='number'?v:(typeof v==='string'&&/^\s*[123]\s*$/.test(v)?Number(v):null)
    if(n===3)best='L3'
    else if(n===2&&best!=='L3')best='L2'
    else consider(v)
  }
  const raise=l=>{if(LEVEL_RANK[l]>LEVEL_RANK[best])best=l}
  const scanTags=v=>{
    const parsed=parseMaybeJson(v)
    if(Array.isArray(parsed)){for(const t of parsed){if(t&&typeof t==='object')raise(levelOfLegacy(t,depth+1));else consider(t)}return}
    if(parsed&&typeof parsed==='object'){
      // tags 对象映射 {私密:true} / {name:'L3'} 都认
      for(const [k,val] of Object.entries(parsed)){if(val!==false&&val!==null&&val!==0)consider(k);if(val&&typeof val==='object')raise(levelOfLegacy(val,depth+1));else if(typeof val==='string'&&val.length<=32)consider(val)}
      return
    }
    for(const t of str(v).split(/[,，、；;\s/|]+/))consider(t)
  }
  if(typeof e==='string'){
    const parsed=parseMaybeJson(e)
    if(parsed&&typeof parsed==='object')return levelOfLegacy(parsed,depth+1)
    consider(e);return best
  }
  if(!e||typeof e!=='object')return 'L1'
  if(Array.isArray(e)){for(const v of e)raise(levelOfLegacy(v,depth+1));return best}
  for(const f of LEVEL_FIELDS)considerLevelField(e[f])
  // 布尔私密标记：private/is_private/sensitive 等为真即 L3
  for(const f of ['private','is_private','isPrivate','sensitive','is_sensitive','isSensitive','confidential','is_confidential','intimate','is_intimate'])
    if(truthyFlag(e[f]))best='L3'
  if(e.tags!==undefined)scanTags(e.tags)
  if(e.labels!==undefined)scanTags(e.labels)
  for(const [k,v] of Object.entries(e)){
    if(['text','content','summary','title','statement','quote','coreQuote','tags','labels'].includes(k))continue
    if(v&&typeof v==='object')raise(levelOfLegacy(v,depth+1))
    else if(typeof v==='string'){
      const parsed=parseMaybeJson(v)
      if(parsed&&typeof parsed==='object')raise(levelOfLegacy(parsed,depth+1))
      // current_state/history/source 等整串恰为等级名也认（长文本不误判）
      else if(v.trim().length<=32)consider(v)
    }
  }
  return best
}
const levelOfRow=r=>{const deep=levelOfLegacy(r);return LEVEL_RANK[deep]>LEVEL_RANK[['L1','L2','L3'].includes(r?.level)?r.level:'L1']?deep:(['L1','L2','L3'].includes(r?.level)?r.level:'L1')}
export function blankMemoryState(){return {records:[],unresolved:[],threads:[],notes:[],tombstones:[],surfaced:{},rejected:[],migratedAt:null,migrationReport:null}}
export function normalizeMemoryState(rawInput){
  const s=blankMemoryState()
  let raw=parseMaybeJson(rawInput)
  // 损坏抢救面：顶层数组按条目形态分拣——带正文的是记录、
  // 墓碑形的是墓碑、字符串是 rejected 指纹、整包对象并入，
  // 不因顶层不是对象整份丢销毁标记。
  if(Array.isArray(raw)){
    const merged={records:[],tombstones:[],rejected:[]}
    for(const row of raw){
      if(typeof row==='string'){merged.rejected.push(row);continue}
      if(!row||typeof row!=='object')continue
      if(Array.isArray(row.records)||row.tombstones!==undefined||row.rejected!==undefined){
        if(Array.isArray(row.records))merged.records.push(...row.records)
        merged.tombstones.push(...canonicalTombstones(row.tombstones))
        merged.rejected.push(...canonicalStringList(row.rejected))
      }else if(str(row.text))merged.records.push(row)
      else merged.tombstones.push(...canonicalTombstones([row]))
    }
    raw=merged
  }
  if(!raw||typeof raw!=='object')return s
  const arr=v=>{const p=parseMaybeJson(v);return Array.isArray(p)?p:[]}
  s.records=arr(raw.records).filter(r=>r&&r.id&&str(r.text)).map(r=>({state:'current',hits:0,...r,level:levelOfRow(r),text:str(r.text)}))
  s.unresolved=arr(raw.unresolved).filter(u=>u&&u.id&&str(u.text)).map(u=>({...u,level:levelOfRow(u)}))
  s.threads=arr(raw.threads).filter(t=>t&&t.id).map(t=>({...t,level:levelOfRow(t)}))
  s.notes=arr(raw.notes).filter(n=>n&&n.id).map(n=>({...n,level:levelOfRow(n)}))
  // norm-only 墓碑也是墓碑（口径统一）：canonical 全形态认
  s.tombstones=canonicalTombstones(raw.tombstones)
  const surfaced=parseMaybeJson(raw.surfaced)
  s.surfaced=surfaced&&typeof surfaced==='object'&&!Array.isArray(surfaced)?surfaced:{}
  s.rejected=canonicalStringList(raw.rejected).slice(-5000)
  s.migratedAt=typeof raw.migratedAt==='string'?raw.migratedAt:null
  s.migrationReport=raw.migrationReport&&typeof raw.migrationReport==='object'?raw.migrationReport:null
  return s
}
export const fingerprint=text=>{let h=5381;const t=str(text);for(let i=0;i<t.length;i++)h=((h<<5)+h+t.charCodeAt(i))>>>0;return 'fp'+h.toString(36)+'_'+t.length}
const normText=t=>str(t).replace(/[，。！？、,.!?\s]/g,'')
// 销毁 prints（滑窗哈希，只存哈希不存原文）：改述副本共享 ≥8 字片段
// 也拦截。窗口带长度标记 s<长度>.<哈希>，旧存量无标记哈希（10 字窗
// 或 6–9 字整段）继续认。destroyPropagation 复用此处，不双份逻辑。
const printNormalize=t=>String(t||'').normalize('NFKC').toLowerCase().replace(/\s+/gu,'')
export function destroyedWindowHash(text){
  let a=2166136261,b=2166136261
  for(let i=0;i<text.length;i++){
    a=Math.imul(a^text.charCodeAt(i),16777619)>>>0
    b=Math.imul(b^text.charCodeAt(text.length-1-i),16777619)>>>0
  }
  return a.toString(36)+'.'+b.toString(36)
}
const printLengthsCache=new WeakMap()
function printLengths(prints){
  let cached=printLengthsCache.get(prints)
  if(cached)return cached
  const tagged=new Set();let legacy=false
  for(const p of prints){
    const m=/^s(\d+)\./.exec(p)
    if(m)tagged.add(Number(m[1]))
    else if(!p.startsWith('src.'))legacy=true
  }
  cached={tagged:[...tagged].filter(len=>len>=2&&len<=64),legacy}
  printLengthsCache.set(prints,cached)
  return cached
}
export function textMatchesDestroyedPrints(text,prints){
  if(!prints?.size)return false
  const normalized=printNormalize(text)
  if(normalized.length<2)return false
  const {tagged,legacy}=printLengths(prints)
  for(const len of tagged){
    if(len>normalized.length)continue
    for(let i=0;i+len<=normalized.length;i++)
      if(prints.has('s'+len+'.'+destroyedWindowHash(normalized.slice(i,i+len))))return true
  }
  if(legacy){
    for(let len=6;len<=10&&len<=normalized.length;len++)
      for(let i=0;i+len<=normalized.length;i++)
        if(prints.has(destroyedWindowHash(normalized.slice(i,i+len))))return true
  }
  return false
}
export const tombstonePrints=s=>new Set((s.tombstones||[]).flatMap(t=>Array.isArray(t.prints)?t.prints:[]))
export function destroyedPrintsForTexts(texts){
  const phrases=new Set()
  const sentences=(texts||[]).flatMap(t=>String(t||'').split(/[。！？；;\n]+/u)).map(x=>x.trim()).filter(Boolean)
  for(const sentence of sentences)if(printNormalize(sentence).length>=6)phrases.add(sentence)
  if(!phrases.size)for(const sentence of sentences)if(printNormalize(sentence).length>=2)phrases.add(sentence)
  const prints=new Set()
  for(const phrase of phrases){
    const text=printNormalize(phrase)
    if(text.length<10){prints.add('s'+text.length+'.'+destroyedWindowHash(text));continue}
    for(let i=0;i+8<=text.length;i++)prints.add('s8.'+destroyedWindowHash(text.slice(i,i+8)))
    for(let i=0;i+10<=text.length;i++)prints.add(destroyedWindowHash(text.slice(i,i+10)))
  }
  return [...prints].slice(0,8000)
}
const isDestroyed=(s,text,prints=tombstonePrints(s))=>s.tombstones.some(t=>t.fingerprint===fingerprint(text)||(t.norm&&normText(text).includes(t.norm)))||textMatchesDestroyedPrints(text,prints)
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
  if(destroy){
    const prints=destroyedPrintsForTexts([r.text,r.currentState,r.summary,...(r.chain||[]).map(c=>c.text)])
    s.tombstones.push({fingerprint:fingerprint(r.text),norm:normText(r.text),prints,...(r.legacyId?{legacyId:r.legacyId}:{}),at:nowIso(at),reason:str(reason)})
    s.records=s.records.filter(x=>x.id!==id)
    delete s.surfaced[id]
    // prints scrub：同文/改述/便条/未解决/线索/链一并清，不留副本
    return{state:scrubDestroyed(s),removed:r,destroyed:true}}
  r.state='trashed';r.trashedAt=nowIso(at);return{state:s,removed:r}
}
export function restoreRecord(state,id){
  const s=normalizeMemoryState(state);const r=s.records.find(x=>x.id===id)
  if(!r||r.state!=='trashed')return{state:s,record:null} // 只能恢复回收站，不能翻用户撤回/取代
  r.state='current';delete r.trashedAt;return{state:s,record:r}
}

// ---------- 未解决清单：他自己记、自己划 ----------
export function unresolvedOp(state,{action,text='',id='',by='',at,level='L1'}={}){
  const s=normalizeMemoryState(state)
  if(action==='add'){const body=str(text);if(!body)throw new Error('未解决事项不能为空')
    const dup=s.unresolved.find(u=>u.status==='open'&&u.text===body);if(dup)return{state:s,item:dup,deduped:true}
    const item={id:newMemoryId('open'),text:body,status:'open',by:str(by),level:levelOfLegacy({level}),createdAt:nowIso(at)};s.unresolved.push(item);return{state:s,item}}
  if(action==='close'){const u=s.unresolved.find(x=>x.id===id||x.text===str(text));if(!u)return{state:s,item:null}
    u.status='closed';u.closedAt=nowIso(at);return{state:s,item:u}}
  return{state:s,items:s.unresolved.filter(u=>u.status==='open')}
}

// ---------- 会话线索 ----------
export function threadClose(state,{text,at,level='L1'}={}){
  const s=normalizeMemoryState(state);const body=str(text);if(!body)throw new Error('线索不能为空')
  const thread={id:newMemoryId('thread'),text:body,level:levelOfLegacy({level}),at:nowIso(at)};s.threads.push(thread);s.threads=s.threads.slice(-400)
  return{state:s,thread}
}

// ---------- 便条：人写，助手判断回话 ----------
export function addNote(state,{text,at,level='L1'}={}){
  const s=normalizeMemoryState(state);const body=str(text);if(!body)throw new Error('便条不能为空')
  const note={id:newMemoryId('note'),text:body,status:'pending',level:levelOfLegacy({level}),at:nowIso(at)};s.notes.push(note);return{state:s,note}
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
export function searchRecords(state,{query='',limit=8,includeHistory=false,allowL3=false,vectorScores=null,vectorFloor=0.55}={}){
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
export function surfaceRecords(state,{query='',at,allowL3=false,vectorScores=null,floor=0.35,silenceMinutes=120,cooldownHours=24}={}){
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
export function sessionStart(state,{allowL3=false,limit=5}={}){
  const s=normalizeMemoryState(state)
  const allowed=x=>allowL3||x.level!=='L3'
  return{
    notes:s.notes.filter(n=>n.status==='pending'&&allowed(n)),
    unresolved:s.unresolved.filter(u=>u.status==='open'&&allowed(u)),
    thread:[...s.threads].reverse().find(allowed)||null,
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
// 旧中期/画像真实形状：midTerm 是 {days:{date:{detail,highlights,events}}}
// 或数组；profileTraits 是 {traits:[...]} 或数组。备份/迁移共用一处解析。
export function summariesFromLegacyMidTerm(value){
  if(Array.isArray(value))return value.filter(x=>x&&typeof x==='object')
  if(value?.days&&typeof value.days==='object'){
    const out=[]
    for(const [date,day] of Object.entries(value.days)){
      const text=[day?.detail,...(Array.isArray(day?.highlights)?day.highlights:[])].filter(Boolean).join('；')
      if(text)out.push({date,text,level:day?.level,privacyLevel:day?.privacyLevel||day?.privacy_level})
      for(const ev of Array.isArray(day?.events)?day.events:[])
        if(ev?.text)out.push({date,text:ev.text,level:ev.level,privacyLevel:ev.privacyLevel||ev.privacy_level})
    }
    return out
  }
  if(Array.isArray(value?.summaries))return value.summaries
  return []
}
export function traitsFromLegacyProfile(value){
  if(Array.isArray(value))return value
  if(Array.isArray(value?.traits))return value.traits
  return []
}
// ---------- 全量迁移映射（旧管线 → core 唯一源） ----------
// lifecycle: active→current, archived→archived, candidate→candidate(待确认),
// rejected→指纹清单不复活, retracted/superseded→留链状态, 未完→未解决,
// 中期摘要→线索, 画像→便条(助手判断), 墓碑指纹并入, L3 不降级, 锚点/时间保留。
const timeMs=v=>{const t=typeof v==='number'?v:Date.parse(v||'');return Number.isFinite(t)&&t>0?t:undefined}
// 状态合并：时间优先（新状态不被旧秩覆盖），但终局墓碑优先——
// retracted/superseded 是「记错/已被取代」，旧副本再新也不复活。
const STATE_RANK={current:0,candidate:1,archived:2,superseded:3,retracted:4,trashed:5}
const TERMINAL_STATES=new Set(['retracted','superseded'])
export function pickRecordState(aState,aTime,bState,bTime){
  const a=aState||'current',b=bState||'current'
  if(a===b)return a
  const aTerm=TERMINAL_STATES.has(a),bTerm=TERMINAL_STATES.has(b)
  if(aTerm!==bTerm)return aTerm?a:b
  const at=Number(aTime)||0,bt=Number(bTime)||0
  if(at&&bt&&at!==bt)return at>bt?a:b
  if(at&&!bt)return a
  if(bt&&!at)return b
  return (STATE_RANK[a]??0)>=(STATE_RANK[b]??0)?a:b
}
// 墓碑去重合并：同 legacyId/fingerprint/norm 并成一条，prints/norm
// 取并集不丢；纯 prints 墓碑并成一条。
export function mergeTombstones(list){
  const byKey=new Map();const printsOnly=[]
  for(const t of canonicalTombstones(list)){
    const key=t.legacyId?'legacy:'+t.legacyId:t.fingerprint?'fp:'+t.fingerprint:''
    if(!key){printsOnly.push(t);continue}
    const old=byKey.get(key)
    if(!old){byKey.set(key,{...t,prints:Array.isArray(t.prints)?[...t.prints]:undefined});continue}
    const merged={...old,...t}
    merged.prints=[...new Set([...(old.prints||[]),...(t.prints||[])])].slice(0,20000)
    if(!merged.prints.length)delete merged.prints
    merged.norm=old.norm&&t.norm?(old.norm.length>=t.norm.length?old.norm:t.norm):old.norm||t.norm
    if(!merged.norm)delete merged.norm
    merged.fingerprint=old.fingerprint||t.fingerprint
    if(!merged.fingerprint)delete merged.fingerprint
    merged.legacyId=old.legacyId||t.legacyId
    if(!merged.legacyId)delete merged.legacyId
    byKey.set(key,merged)
  }
  const out=[...byKey.values()]
  if(printsOnly.length){
    // 无 id 墓碑：prints 并成一条，但每个 norm 都保留——
    // norm-only 多条不塌成最长一条丢其余销毁标记。
    const prints=[...new Set(printsOnly.flatMap(t=>Array.isArray(t.prints)?t.prints:[]))].slice(0,20000)
    const norms=[...new Set(printsOnly.map(t=>t.norm).filter(Boolean))].sort((x,y)=>y.length-x.length)
    const at=printsOnly.map(t=>t.at).filter(Boolean).sort().at(-1)||nowIso()
    out.push({...(prints.length?{prints}:{}),...(norms.length?{norm:norms[0]}:{}),at})
    for(const norm of norms.slice(1))out.push({norm,at})
  }
  return out
}
export const anchorOfLegacy=(e={})=>{
  const anchor=parseMaybeJson(e.anchor)
  if(anchor&&typeof anchor==='object')return anchor
  const srcRaw=parseMaybeJson(e.source)
  const src=srcRaw&&typeof srcRaw==='object'?srcRaw:{}
  const conversationId=e.conversationId||e.conversation_id||e.sourceConversationId||e.source_conversation_id||src.sessionId||src.session_id||src.conversationId||src.conversation_id||''
  const sourceIds=parseMaybeJson(e.sourceMessageIds||e.source_message_ids)
  const messageId=e.messageId||e.message_id||src.startMessageId||src.start_message_id||src.messageId||src.message_id||(Array.isArray(sourceIds)?sourceIds[0]:'')||''
  const at=e.occurredAt||e.occurred_at||src.occurredAt||src.occurred_at||e.createdAt||e.created_at||''
  const quote=src.coreQuote||src.core_quote||e.coreQuote||e.core_quote
  if(!conversationId&&!messageId&&!at)return null
  return {conversationId:String(conversationId||''),messageId:String(messageId||''),...(at?{at:String(at)}:{}),...(quote?{quote:String(quote).slice(0,300)}:{})}
}
const legacyText=e=>str(e?.text||e?.content||e?.summary||e?.statement||e?.title)
export function migrateLegacyToCore({entries=[],summaries=[],traits=[],events=[],relations=[],latentRecords=[],tombstones=[],destroyedIds=[],destroyedPrints=[],existing=null,at}={}){
  let s=existing?normalizeMemoryState(existing):blankMemoryState()
  const conflicts=[];const report={records:0,archived:0,candidate:0,superseded:0,retracted:0,rejected:0,unresolved:0,threads:0,notes:0,relations:0,tombstones:0,skippedDestroyed:0,skippedDuplicate:0,latent:0}
  // 墓碑先行：销毁过的永不因迁移复活
  const deadIds=new Set(destroyedIds.map(String))
  for(const row of canonicalTombstones(tombstones)){
    const legacyId=row.legacyId||row.id||row.memoryId
    if(legacyId)deadIds.add(String(legacyId))
    s.tombstones.push({...(row.fingerprint?{fingerprint:row.fingerprint}:{}),...(row.norm?{norm:row.norm}:{}),
      ...(Array.isArray(row.prints)&&row.prints.length?{prints:row.prints.filter(x=>typeof x==='string')}:{}),
      ...(legacyId?{legacyId:String(legacyId)}:{}),at:row.at||row.destroyedAt||nowIso(at)})
    report.tombstones++
  }
  s.tombstones=mergeTombstones(s.tombstones)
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
    const factState=str(e.factState||e.fact_state||'').toLowerCase()
    const title0=str(e.title);const fullText=title0&&body!==title0&&!body.startsWith(title0)?title0+'：'+body:body
    if(lifecycle==='rejected'||factState==='rejected'){
      for(const fp of [fingerprint(body),fingerprint(fullText)])if(!s.rejected.includes(fp))s.rejected.push(fp)
      report.rejected++;return null
    }
    // rejected 不分来源：Latent/旧备份/文件导入一律不复活
    if(s.rejected.includes(fingerprint(body))||s.rejected.includes(fingerprint(fullText))){report.rejected++;return null}
    let recordState='current'
    if(factState==='retracted'||lifecycle==='retracted')recordState='retracted'
    else if(factState==='superseded'||lifecycle==='superseded')recordState='superseded'
    else if(lifecycle==='archived'||e.manualArchive||e.manual_archive)recordState='archived'
    else if(lifecycle==='candidate'||lifecycle==='pending')recordState='candidate'
    else if(lifecycle==='trashed'||e.deletedAt||e.deleted_at)recordState='trashed'
    const level=levelOfLegacy(e)
    const existingRec=(legacyId&&byLegacy.get(legacyId))||byText.get(normText(body))||byText.get(normText(fullText))
    if(existingRec){
      // 同文合并：等级只升不降，锚点补齐；状态时间优先、终局墓碑优先
      if(LEVEL_RANK[level]>LEVEL_RANK[existingRec.level||'L1'])existingRec.level=level
      if(!existingRec.anchor)existingRec.anchor=anchorOfLegacy(e)
      const incomingTime=timeMs(e.updatedAt||e.updated_at||e.occurredAt||e.occurred_at||e.createdAt||e.created_at)
      existingRec.state=pickRecordState(existingRec.state,existingRec.updatedAtMs||existingRec.createdAtMs,recordState,incomingTime)
      if(incomingTime&&(incomingTime>(existingRec.updatedAtMs||0))){
        existingRec.updatedAtMs=incomingTime
        const csRaw=parseMaybeJson(e.currentState??e.current_state);const cs=str(csRaw?.summary||csRaw||'');if(cs)existingRec.currentState=cs
        if(str(e.summary))existingRec.summary=str(e.summary)
      }
      if((existingRec.text!==body&&existingRec.text!==fullText)||(existingRec.by&&existingRec.by!==source))conflicts.push({text:body,kept:existingRec.id,dropped:source})
      report.skippedDuplicate++;return existingRec
    }
    const created=timeMs(e.occurredAt||e.occurred_at||e.createdAt||e.created_at||e.at)||at||Date.now()
    const title=title0;const text=fullText
    const csRaw=parseMaybeJson(e.currentState??e.current_state)
    const historyRaw=parseMaybeJson(e.history)
    const r=appendRecordRaw(s,{text,currentState:str(csRaw?.summary||csRaw||''),summary:str(e.summary||''),level,
      anchor:anchorOfLegacy(e),by:str(e.by||e.createdBy||e.created_by||source),at:created,legacyId:legacyId||undefined,recordState,
      hits:Number(e.wakeCount||e.wake_count||e.recallCount||e.recall_count||e.hits)||0,
      chain:Array.isArray(historyRaw)?historyRaw.slice(-20).map(h=>({id:String(h.id||''),text:str(h.state?.summary||h.text||''),reason:str(h.reason||''),at:h.changedAt||h.changed_at||h.at||''})).filter(h=>h.text):[],
      supersededBy:e.nextFactId||e.next_fact_id||e.supersededBy||undefined})
    s=r.state
    if(!r.record){if(r.rejected==='destroyed')report.skippedDestroyed++;return null}
    if(e.updatedAt||e.updated_at)r.record.updatedAtMs=timeMs(e.updatedAt||e.updated_at)||r.record.updatedAtMs
    byText.set(normText(r.record.text),r.record);if(legacyId)byLegacy.set(legacyId,r.record)
    report.records++;if(recordState==='archived')report.archived++;if(recordState==='candidate')report.candidate++
    if(recordState==='superseded')report.superseded++;if(recordState==='retracted')report.retracted++
    // 未完线头 → 未解决清单（记录本身保留）
    const work=str(e.ledgerWorkState||e.ledger_work_state||e.workState||e.work_state||'')
    const lifeOpen=e.life?.v===1&&!e.life.endedAt
    if((work==='open'||lifeOpen)&&recordState==='current'){
      const u=unresolvedOp(s,{action:'add',text:(title||body).slice(0,300),by:source,at:created,level});s=u.state;if(!u.deduped)report.unresolved++
    }
    return r.record
  }
  for(const e of entries||[])addRecord(e,'entry')
  for(const l of latentRecords||[]){const before=report.records;addRecord(l,'latent');if(report.records>before)report.latent++}
  for(const ev of events||[]){
    const body=legacyText(ev);if(!body)continue
    if(ev.closed||ev.status==='closed'||ev.status==='done')addRecord(ev,'event-closed')
    else if(!isDestroyed(s,body)&&!s.rejected.includes(fingerprint(body))){const u=unresolvedOp(s,{action:'add',text:body.slice(0,300),by:'event',at:timeMs(ev.createdAt||ev.created_at||ev.at)||at,level:levelOfLegacy(ev)});s=u.state;if(!u.deduped)report.unresolved++}
  }
  for(const sm of summaries||[]){
    const body=str(sm.text||sm.summary||sm.detail);if(!body)continue
    if(isDestroyed(s,body)||s.rejected.includes(fingerprint(body)))continue
    const label=sm.date?`[历史摘要 ${sm.date}] `:'[历史摘要] '
    const level=levelOfLegacy(sm)
    const dupThread=s.threads.find(t=>t.text===label+body)
    if(dupThread){if(LEVEL_RANK[level]>LEVEL_RANK[dupThread.level||'L1'])dupThread.level=level;continue}
    const r=threadClose(s,{text:(label+body).slice(0,4000),at:timeMs(sm.at||sm.date)||at,level});s=r.state;report.threads++
  }
  // 记忆关系 → 线索（保两端 id/类型/等级，不静默丢表）
  for(const rel of relations||[]){
    if(!rel||typeof rel!=='object')continue
    const from=str(rel.fromId||rel.from_id||rel.sourceId||rel.source_id||rel.from||rel.memoryId||rel.memory_id)
    const to=str(rel.toId||rel.to_id||rel.targetId||rel.target_id||rel.to||rel.relatedId||rel.related_id)
    const kind=str(rel.type||rel.kind||rel.relation||rel.label||'关联')
    const body=str(rel.text||rel.content||rel.summary)||(from||to?`[记忆关系] ${from||'?'} —${kind}→ ${to||'?'}`:'')
    if(!body||isDestroyed(s,body)||s.rejected.includes(fingerprint(body)))continue
    if(s.threads.some(t=>t.text===body))continue
    const r=threadClose(s,{text:body.slice(0,1000),at:timeMs(rel.createdAt||rel.created_at||rel.at)||at,level:levelOfLegacy(rel)});s=r.state;report.relations++;report.threads++
  }
  const traitCandidates=[]
  for(const t of traits||[]){
    const body=str(t.statement||t.text);if(!body)continue
    traitCandidates.push(body)
    const noteText='[画像候选·请判断] '+body
    if(t.deletedAt||t.deleted_at||t.status==='rejected'){
      for(const fp of [fingerprint(body),fingerprint(noteText)])if(!s.rejected.includes(fp))s.rejected.push(fp)
      report.rejected++;continue
    }
    if(isDestroyed(s,body)||s.rejected.includes(fingerprint(body))||s.rejected.includes(fingerprint(noteText)))continue
    const level=levelOfLegacy(t)
    const dupNote=s.notes.find(n=>n.text===noteText)
    if(dupNote){if(LEVEL_RANK[level]>LEVEL_RANK[dupNote.level||'L1'])dupNote.level=level;continue}
    const r=addNote(s,{text:noteText,at:timeMs(t.updatedAt||t.updated_at||t.createdAt||t.created_at)||at,level});s=r.state;report.notes++
  }
  // 终局 scrub：本轮新登记的 rejected/墓碑把已有副本一并清掉
  s=enforceCoreCaps(scrubDestroyed(s))
  s.migratedAt=nowIso(at);s.migrationReport={...report,conflicts:conflicts.length,at:s.migratedAt}
  return{state:s,conflicts,traitCandidates,report}
}
// 墓碑 scrub：记录/便条/未解决/线索/链里含销毁原文的一律清
export function scrubDestroyed(state){
  const s=normalizeMemoryState(state)
  const norms=s.tombstones.map(t=>t.norm).filter(Boolean)
  const fps=new Set(s.tombstones.map(t=>t.fingerprint).filter(Boolean))
  const legacyIds=new Set(s.tombstones.map(t=>t.legacyId).filter(Boolean))
  const prints=tombstonePrints(s)
  const rejected=new Set(s.rejected)
  // 墓碑（指纹/norm/prints 改述）+ rejected 指纹一律 scrub：
  // 合并/迁移/落盘都走这里，被拒与已销毁不经任何一路复活。
  const hit=text=>{if(!str(text))return false;const n=normText(text);return fps.has(fingerprint(text))||rejected.has(fingerprint(text))||norms.some(x=>x&&n.includes(x))||textMatchesDestroyedPrints(text,prints)}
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
    tombstones:mergeTombstones([...left.tombstones,...right.tombstones]),
    rejected:[...new Set([...left.rejected,...right.rejected])].slice(-5000),
    migratedAt:right.migratedAt||left.migratedAt,migrationReport:right.migrationReport||left.migrationReport}
  const byKey=new Map()
  for(const r of [...left.records,...right.records]){
    const key=r.legacyId?'legacy:'+r.legacyId:'text:'+normText(r.text)
    const old=byKey.get(key)
    if(!old){byKey.set(key,{...r});continue}
    const oldTime=old.updatedAtMs||old.createdAtMs||0,rTime=r.updatedAtMs||r.createdAtMs||0
    const newer=rTime>=oldTime?r:old
    const merged={...old,...newer,id:old.id}
    merged.level=LEVEL_RANK[r.level||'L1']>LEVEL_RANK[old.level||'L1']?r.level:old.level
    // 状态时间优先、终局墓碑优先：旧 archived/trashed 秩不再覆盖新 current
    merged.state=pickRecordState(old.state,oldTime,r.state,rTime)
    merged.anchor=newer.anchor||old.anchor||r.anchor
    merged.hits=Math.max(old.hits||0,r.hits||0)
    merged.createdAtMs=Math.min(old.createdAtMs||Infinity,r.createdAtMs||Infinity)
    if(!Number.isFinite(merged.createdAtMs))delete merged.createdAtMs
    merged.updatedAtMs=Math.max(oldTime,rTime)||undefined
    merged.chain=[...(old.chain||[]),...(r.chain||[])].filter((c,i,arr)=>arr.findIndex(x=>x.text===c.text)===i).slice(-20)
    byKey.set(key,merged)
  }
  s.records=[...byKey.values()]
  const unresolved=new Map()
  for(const u of [...left.unresolved,...right.unresolved]){
    const key=normText(u.text);const old=unresolved.get(key)
    if(!old){unresolved.set(key,{...u});continue}
    const oldTime=timeMs(old.closedAt||old.createdAt)||0,uTime=timeMs(u.closedAt||u.createdAt)||0
    const winner=uTime>oldTime?u:uTime<oldTime?old:(u.status==='closed'&&old.status!=='closed'?u:old)
    unresolved.set(key,{...winner,level:LEVEL_RANK[u.level||'L1']>LEVEL_RANK[old.level||'L1']?u.level:old.level})
  }
  s.unresolved=[...unresolved.values()]
  const notes=new Map()
  for(const n of [...left.notes,...right.notes]){
    const old=notes.get(n.id)
    if(!old){notes.set(n.id,{...n});continue}
    const oldTime=timeMs(old.repliedAt||old.at)||0,nTime=timeMs(n.repliedAt||n.at)||0
    const winner=nTime>oldTime?n:nTime<oldTime?old:(n.status==='replied'&&old.status!=='replied'?n:old)
    notes.set(n.id,{...winner,level:LEVEL_RANK[n.level||'L1']>LEVEL_RANK[old.level||'L1']?n.level:old.level})
  }
  s.notes=[...notes.values()]
  const threads=new Map()
  for(const t of [...left.threads,...right.threads]){
    const old=threads.get(t.text)
    if(!old||LEVEL_RANK[t.level||'L1']>LEVEL_RANK[old.level||'L1'])threads.set(t.text,{...t,level:old&&LEVEL_RANK[old.level||'L1']>LEVEL_RANK[t.level||'L1']?old.level:t.level})
  }
  s.threads=[...threads.values()].sort((x,y)=>String(x.at).localeCompare(String(y.at)))
  s.surfaced={...left.surfaced}
  for(const [id,at] of Object.entries(right.surfaced))s.surfaced[id]=Math.max(s.surfaced[id]||0,at||0)
  return enforceCoreCaps(scrubDestroyed(s))
}
export function mergeIdentityCards(existing,incoming){
  const a=normalizeIdentityCard(existing),b=normalizeIdentityCard(incoming);const conflicts=[]
  // 时间优先：history 里该字段最近一次变更所在的一侧胜（包括改空/禁用），
  // 旧值不再因「已有值」压过新纠正；两侧都无 history 才保留 existing 并报冲突。
  const lastChange=(card,f)=>[...card.history].reverse().find(h=>h.field===f)
  for(const f of IDENTITY_FIELDS){
    if(a.fields[f]===b.fields[f])continue
    const ha=lastChange(a,f),hb=lastChange(b,f)
    const ta=ha?timeMs(ha.at)||0:0,tb=hb?timeMs(hb.at)||0:0
    if(hb&&(!ha||tb>ta)){a.fields[f]=b.fields[f];continue}
    if(ha&&(!hb||ta>tb))continue
    if(!a.fields[f]&&b.fields[f]){a.fields[f]=b.fields[f];continue}
    if(a.fields[f]&&b.fields[f])conflicts.push({field:f,kept:a.fields[f],others:[b.fields[f]]})
  }
  a.bannedCallNames=[...new Set([...a.bannedCallNames,...b.bannedCallNames])].slice(0,20)
  if(a.bannedCallNames.includes(a.fields.callName))a.fields.callName=''
  const seen=new Set(a.history.map(h=>JSON.stringify(h)))
  a.history=[...a.history,...b.history.filter(h=>!seen.has(JSON.stringify(h)))]
    .sort((x,y)=>(timeMs(x.at)||0)-(timeMs(y.at)||0)).slice(-100)
  const proposals=new Map(a.proposals.map(p=>[p.id,p]))
  for(const p of b.proposals){
    const old=proposals.get(p.id)
    if(!old||(old.status==='pending'&&p.status!=='pending'))proposals.set(p.id,p)
  }
  a.proposals=[...proposals.values()].slice(-20)
  const conflictSeen=new Set()
  a.migrationConflicts=[...(a.migrationConflicts||[]),...(b.migrationConflicts||[]),...conflicts]
    .filter(c=>{const k=JSON.stringify(c);if(conflictSeen.has(k))return false;conflictSeen.add(k);return true}).slice(-20)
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
// Latent harvest 结果解析：工具返回可能是 JSON 文本/结构化，尽量保 L3/锚点/时间。
// 纯文本行没有等级字段：靠 harvest 来源标记（后端把「私密 亲密」查询的
// 结果标 _qijianHarvest.level='L3'）继承等级，绝不默认 L1 漏进群聊。
// 空文本/空结果解析出 0 条，调用方必须据此拒绝删连接（见 MemoryPanel）。
// MCP 文本块是整块 blob（{type:'text',text:'- 甲\n- 乙'}）：必须拆行，
// 整块当一条会把多条糊成一条、等级也只剩来源标记；文本里嵌 JSON
// （整块或逐行 NDJSON）必须解析，里面带的 level=L3 不解析就降级
// 成 L1 原文进群聊。噪声行（No memories found/标题/空结果提示）
// 不是记忆，算进去会绕过 0 条守卫假装导入成功。
const LATENT_NOISE=[
  /^no (relevant |matching |more )?(memories|memory|results?|records?|facts?|matches)( were| was)?( found| matched| available| returned)?[。.!]?$/i,
  /^nothing (found|relevant|returned|matched)\.?$/i,
  /^(search|query|retrieval).{0,24}(no (results?|matches|memories)|returned nothing|found nothing)/i,
  /^(found|returned|retrieved|showing|displaying)?\s*0\s+(memories|memory|results?|records?|facts?|matches)\b/i,
  /^(found|returned|retrieved)\s+\d+\s+(memories|memory|results?|records?|facts?|matches)\b/i,
  /^(没有|未|无|暂无|找不到|查无|搜不到).{0,16}(记忆|结果|记录|内容|相关)/,
  /^(暂无|无)(相关)?(记忆|结果|记录|内容)[。！.]?$/,
  /^记忆(库)?(为空|是空的|暂无)[。！.]?$/,
  /^(共|总计|合计|找到|检索到|搜到|返回)\s*\d+\s*条(记忆|记录|结果)?[。！.:：]?$/,
  /^0\s*条(记忆|记录|结果)?[。！.]?$/,
  /^(total|count|returned|results? count|memories count)\s*[:：=]?\s*\d+\s*(条|memories|records?|results?)?[。.]?$/i,
  /^(memories|memory|results?|records?|facts?|search results?|recent memories|session start|unresolved|notes?|threads?|output|response)\s*(\(\d+\)|（\d+）)?\s*[:：]?$/i,
  /^(记忆|记忆列表|搜索结果|检索结果|最近(的)?记忆|未解决(清单|事项)?|便条|线索|会话线索|相关记忆|结果|输出|如下|记忆如下|结果如下|以下是.{0,8}记忆)\s*(\(\d+\)|（\d+）)?\s*[:：]?$/,
  /^(showing|displaying)\s+\d+\s*(of|\/|-)\s*\d+/i,
  /^显示\s*\d+\s*(\/|of|共|，|-)/,
  /^\[?(truncated|已截断|内容截断|结果截断)\]?[。.]?$/i,
  /^第\s*\d+\s*页\s*[/／共]/,
  /^(page|页码)\s*\d+\s*(\/|of|共)\s*\d+/i,
  /^(has[_ ]?more|next[_ ]?cursor|total[_ ]?count|omitted|remaining|complete|completed|is_complete|truncated|partial|success|count|returned)\s*[:：=]/i,
  /^(error|failed|failure|exception|warning)\b\s*[:：-]/i,
  /^(错误|失败|异常|警告)\s*[:：]/,
  /(工具|调用|加载|检索|查询|导出).{0,6}(失败|出错|异常)[。！.]?$/,
  /^(end of (results?|memories|records?)|that'?s all|that is all|以上(是)?(全部|所有)(记忆|记录|结果)?|全部(记忆|记录)如上)[。.!]?$/i,
  /^[-=*_~·•—–\s]{2,}$/,
  /^(memory search|search|query|retrieval)\b.{0,30}\bno (results?|matches|memories)\b/i,
  /^(暂无|无)(相关)?(记忆|结果|记录|内容|数据)[。！.]?$/,
  /^(未找到|没有找到|查无此项|无结果|暂无)[。.]?$/,
  /^\d+\s+(memories|memory|results?|records?) (found|returned|total)\b/i,
  /^\d+\s*条(记忆|记录|结果)[。.]?$/,
  /^[—–\-\s]*end[—–\-\s.]*$/i,
  /^(done|finished|complete|以上)[。.!]?$/i,
  /^\[已销毁内容拦截/,
]
export function isLatentNoiseLine(text){
  const t=str(text).replace(/^#{1,6}\s*/,'').replace(/^[-•*]\s*/,'').replace(/^\d+[.、)]\s*/,'')
    .replace(/^[（(\[【]\s*/,'').replace(/\s*[）)\]】][。.]?$/,'').trim()
  if(!t)return true
  if(/^#{1,6}\s/.test(str(text).trim()))return true // markdown 标题行
  if(/^【[^】]{1,30}】\s*[:：]?$/.test(t))return true // 【记忆】式小节标题
  return LATENT_NOISE.some(re=>re.test(t))
}
// 前缀+pretty JSON/NDJSON：文本里嵌的 JSON 对象/数组整段提取解析，
// 绝不按行拆成 L1 碎片泄漏内嵌等级。括号配平尊重字符串/转义，
// 解析不出的花括号（正文里随手写的）跳过不当 JSON。
function balancedJsonAt(text,start){
  const open=text[start],close=open==='{'?'}':']'
  const stack=[close];let inString=false,escaped=false
  for(let i=start+1;i<text.length;i++){
    const ch=text[i]
    if(inString){
      if(escaped)escaped=false
      else if(ch==='\\')escaped=true
      else if(ch==='"')inString=false
      continue
    }
    if(ch==='"')inString=true
    else if(ch==='{'||ch==='[')stack.push(ch==='{'?'}':']')
    else if(ch==='}'||ch===']'){
      if(stack.pop()!==ch)return null
      if(!stack.length){
        try{return{value:JSON.parse(text.slice(start,i+1)),end:i+1}}catch{return null}
      }
    }
  }
  return null
}
function extractEmbeddedJson(text){
  const segments=[];let i=0
  while(i<text.length){
    const brace=text.indexOf('{',i),bracket=text.indexOf('[',i)
    const start=brace<0?bracket:bracket<0?brace:Math.min(brace,bracket)
    if(start<0)break
    const found=balancedJsonAt(text,start)
    if(found&&found.value&&typeof found.value==='object'){
      segments.push({start,end:found.end,value:found.value});i=found.end
    }else i=start+1
  }
  return segments
}
const jsonHasRecordShape=value=>{
  if(Array.isArray(value))return value.some(jsonHasRecordShape)
  if(!value||typeof value!=='object')return false
  if(['records','items','results','memories','facts','unresolved','notes','threads','recent','structuredContent','data','content','result'].some(k=>value[k]!==undefined))return true
  return ['text','content','fact','statement','summary'].some(k=>typeof value[k]==='string'&&value[k].trim())
}
const stripBullet=line=>line.replace(/^\s*(?:[-•*]|\d+[.、)])\s*/,'').trim()
export function parseLatentHarvest(results){
  const records=[];const seen=new Map()
  const pushOne=(row,text,level)=>{
    if(!text||isLatentNoiseLine(text))return
    const key=normText(text);const dup=seen.get(key)
    if(dup){if(LEVEL_RANK[level]>LEVEL_RANK[dup.level])dup.level=level;if(!dup.anchor)dup.anchor=anchorOfLegacy(row);return}
    const record={id:row.id?String(row.id):undefined,text,title:str(row.title||'')||undefined,level,
      anchor:anchorOfLegacy(row),createdAt:row.createdAt||row.created_at||row.occurredAt||row.occurred_at||row.at,
      updatedAt:row.updatedAt||row.updated_at,
      lifecycle:row.lifecycle||row.state||'active',factState:row.factState||row.fact_state,
      summary:row.summary&&row.summary!==text?str(row.summary):''}
    seen.set(key,record);records.push(record)
  }
  const walkText=(raw,inheritedLevel,row={})=>{
    const trimmed=str(raw)
    if(!trimmed)return
    // ```json 围栏（可带前缀/后缀）：围栏内按结构走，围栏外逐行
    const fenced=trimmed.match(/```(?:json)?\s*\n([\s\S]*?)\n?```/i)
    if(fenced){
      walkText(trimmed.slice(0,fenced.index),inheritedLevel,row)
      walkText(fenced[1],inheritedLevel,row)
      walkText(trimmed.slice(fenced.index+fenced[0].length),inheritedLevel,row)
      return
    }
    // 整块 JSON-in-text：解析后按结构走，内嵌 level 与来源等级取高
    const parsed=parseMaybeJson(trimmed)
    if(parsed&&typeof parsed==='object'){walk(parsed,inheritedLevel);return}
    // 前缀+pretty JSON/NDJSON：嵌入 JSON 整段提取，段外文本逐行；
    // 拆行碎片（"level": "L3" 之类）绝不当 L1 正文。
    const segments=extractEmbeddedJson(trimmed).filter(s=>jsonHasRecordShape(s.value))
    if(segments.length){
      // JSON 段前后的单行标签（Memories:/Here:/结果如下：）是前缀
      // 不是记忆；多行/成句文本照常逐行。
      const walkEdge=chunk=>{
        const c=str(chunk)
        if(c&&!c.includes('\n')&&c.length<=60&&/[:：]$/.test(c))return
        walkText(chunk,inheritedLevel,row)
      }
      let cursor=0
      for(const segment of segments){
        walkEdge(trimmed.slice(cursor,segment.start))
        walk(segment.value,inheritedLevel)
        cursor=segment.end
      }
      walkEdge(trimmed.slice(cursor))
      return
    }
    for(const line of trimmed.split(/\n+/)){
      if(isLatentNoiseLine(line))continue
      const t=stripBullet(line)
      if(t.length<2||/^```/.test(t)||isLatentNoiseLine(t))continue
      // JSON 碎片行（pretty 残段/键值行）不当记忆
      if(/^["}\]{[]/.test(t)||/^"[^"]+"\s*:/.test(t))continue
      const lineJson=parseMaybeJson(t)
      if(lineJson&&typeof lineJson==='object'){walk(lineJson,inheritedLevel);continue}
      pushOne(row,t,inheritedLevel)
    }
  }
  const push=(row,inheritedLevel)=>{
    if(!row||typeof row!=='object')return
    const raw=[row.text,row.content,row.fact,row.statement,row.summary].find(v=>typeof v==='string')
    if(raw===undefined)return
    const own=levelOfLegacy(row)
    const level=LEVEL_RANK[own]>=LEVEL_RANK[inheritedLevel||'L1']?own:(inheritedLevel||'L1')
    const text=str(raw)
    if(!text)return
    // JSON-in-text（结构化行 text 里嵌整条 JSON）：解析保内嵌 level，
    // 外层行等级作继承下限，不把 JSON 原文当 L1 正文。
    const fenced=text.match(/^```(?:json)?\s*\n([\s\S]*?)\n?```$/i)
    const parsed=parseMaybeJson(fenced?fenced[1].trim():text)
    if(parsed&&typeof parsed==='object'){walk(parsed,level);return}
    // 纯文本 blob（无 id 的文本块/内容串）拆行；带 id 的结构化记录
    // 多行正文是它自己的一条，不拆碎丢 id/锚点。前缀+JSON 单行
    // 同样走 walkText 提取，不把 JSON 原文当正文。
    if(!row.id&&(text.includes('\n')||extractEmbeddedJson(text).some(s=>jsonHasRecordShape(s.value)))){walkText(text,level,row);return}
    pushOne(row,stripBullet(text),level)
  }
  const walk=(value,inheritedLevel='L1')=>{
    if(!value)return
    if(typeof value==='string'){walkText(value,inheritedLevel);return}
    if(Array.isArray(value)){for(const v of value)walk(v,inheritedLevel);return}
    if(typeof value==='object'){
      // 非文本块/错误块不是记忆：image/resource/tool_result/error
      // 等块的 text/说明文字绝不当正文导入。
      const blockType=str(value.type).toLowerCase()
      if(['image','audio','video','file','document','resource','resource_link','tool_result','tool_use','error','thinking','redacted_thinking','blob','base64','input_image','input_audio'].includes(blockType))return
      if(truthyFlag(value.isError)||truthyFlag(value.is_error))return
      // 后端 harvest 包装：{_qijianHarvest:{level,query},result}
      const mark=value._qijianHarvest
      if(mark&&typeof mark==='object'){
        const level=levelOfLegacy({level:mark.level})==='L3'||/私密|亲密/.test(str(mark.query))?'L3':inheritedLevel
        walk(value.result,level);return
      }
      const hasText=[value.text,value.content,value.fact,value.statement,value.summary].some(v=>typeof v==='string'&&v.trim())
      // 信封（带集合/嵌套结果）自带的 text/summary 是说明不是记录，
      // 不与集合内记录重复导入；错误信封的说明更不是记忆。
      const hasCollection=['records','items','results','memories','facts','unresolved','notes','threads','recent','structuredContent','data'].some(k=>value[k]!==undefined)
        ||(value.content&&typeof value.content==='object')||(value.result&&typeof value.result==='object')
      // 信封等级只看信封自身字段，不深扫集合条目——一条 L3 记录
      // 不把同批普通记录全染成 L3；信封自报 L3 才整批继承。
      const own=hasCollection
        ? levelOfLegacy(Object.fromEntries(Object.entries(value).filter(([k])=>
            !['records','items','results','memories','facts','unresolved','notes','threads','recent','structuredContent','data','content','result'].includes(k))))
        : levelOfLegacy(value)
      const level=LEVEL_RANK[own]>LEVEL_RANK[inheritedLevel]?own:inheritedLevel
      if(hasText&&!hasCollection)push(value,level)
      for(const key of ['records','items','results','memories','facts','unresolved','notes','threads','recent','structuredContent','data'])
        if(value[key]!==undefined)walk(value[key],level)
      // content/result 是 MCP 块数组或嵌套结果才继续走；字符串已被
      // push 拆行消费，再走会整块+逐行双份。
      for(const key of ['content','result'])
        if(value[key]&&typeof value[key]==='object')walk(value[key],level)
        else if((!hasText||hasCollection)&&typeof value[key]==='string')walk(value[key],level)
    }
  }
  for(const r of results||[])walk(r)
  return records
}
// 导入计数按实际落 core 条数：解析出但被墓碑/rejected 拦截、或
// 落盘 scrub 掉的不算导入；噪声行解析阶段已剔。已在 core 里的
// 同条（重试导入）算落了——内容确实在库里，不因去重假报 0 条。
export function countLatentLanded(parsedRecords,coreState){
  const s=normalizeMemoryState(coreState)
  const byLegacy=new Set(s.records.map(r=>r.legacyId).filter(Boolean))
  const byId=new Set(s.records.map(r=>r.id))
  const texts=new Set(s.records.map(r=>normText(r.text)))
  let landed=0
  for(const row of parsedRecords||[]){
    const body=str(row?.text);if(!body)continue
    const titled=row.title?row.title+'：'+body:body
    if((row.id&&(byLegacy.has(String(row.id))||byId.has(String(row.id))))||
       texts.has(normText(body))||texts.has(normText(titled)))landed++
  }
  return landed
}
// Latent 全量导出完整性判据（fail-closed）：只有强肯定证据
// （信封 complete 为真/has_more 为假/总数与解析吻合/总页数=1）
// 且无任何反证才 complete。truncated:false、partial:false、
// next_cursor:null、count 吻合都是弱证据，单独不证明全量；
// count 是本批条数不是总数。字符串/数值形态的反证
// （has_more:'true'/1、omitted:'2'、error/warnings 非空等）与
// 原生形态同权。记录行里的 completed/error 不冒充信封字段。
export function assessLatentExport(raw){
  const reasons=[];let proof=false
  const extracted=parseLatentHarvest([raw]).length
  if(!extracted)reasons.push('导出返回 0 条有效内容')
  const totals=[];const counts=[]
  // 布尔/数值字符串形态与原生形态同权：has_more:'true'/1 是反证，
  // complete:'false'/0 是自报不完整，认不出的非空形态判不准。
  const boolOf=v=>{
    if(v===true||v===1)return true
    if(v===false||v===0)return false
    if(typeof v==='number')return v!==0
    if(typeof v==='string'){
      const t=v.trim().toLowerCase()
      if(['true','yes','1'].includes(t))return true
      if(['false','no','0',''].includes(t))return false
    }
    return null
  }
  const numOf=v=>{
    if(typeof v==='number')return Number.isFinite(v)?v:null
    if(typeof v==='string'){const m=v.match(/^\s*(-?\d+(?:\.\d+)?)\s*(条|items?|records?|memories|results?)?\s*$/i);if(m)return Number(m[1])}
    return null
  }
  const emptySignal=v=>{
    if(v===null||v===undefined||v===false||v===0)return true
    if(typeof v==='string')return ['','false','no','0','none','null','无','没有'].includes(v.trim().toLowerCase())
    if(Array.isArray(v))return v.length===0||v.every(emptySignal)
    if(typeof v==='object')return Object.keys(v).length===0
    return false
  }
  const scanText=text=>{
    const t=str(text);if(!t)return
    const parsed=parseMaybeJson(t)
    if(parsed&&typeof parsed==='object'){scan(parsed,0,'envelope');return}
    // 前缀+JSON 文本：嵌入信封整段扫，段外只扫反证/总数提示
    const segments=extractEmbeddedJson(t).filter(sg=>jsonHasRecordShape(sg.value))
    if(segments.length){
      let cursor=0
      for(const sg of segments){scanText(t.slice(cursor,sg.start));scan(sg.value,0,'envelope');cursor=sg.end}
      scanText(t.slice(cursor));return
    }
    if(/truncat|已截断|内容截断|结果截断|被截断|partial results?|部分结果/i.test(t))reasons.push('导出文本带截断标记')
    if(/(omitted|remaining|skipped|excluded|missing)\s*[:：=]?\s*[1-9]\d*/i.test(t)
      ||/(省略|遗漏|剩余|未包含|未显示)\s*[1-9]\d*\s*条/.test(t))reasons.push('导出文本提示有省略/剩余条目')
    if(/^(error|failed|failure|exception)\b/im.test(t)||/(工具|调用|导出|检索).{0,6}(失败|出错)/.test(t))reasons.push('导出文本带错误提示')
    if(/^(warning|警告)\b\s*[:：]/im.test(t))reasons.push('导出文本带警告提示')
    const showing=t.match(/(?:showing|显示|展示)\s*(\d+)\s*(?:of|\/\s*共?|共|，共)\s*(\d+)/i)
    if(showing&&Number(showing[1])<Number(showing[2]))reasons.push('导出只显示 '+showing[1]+'/'+showing[2]+' 条')
    if(showing&&Number(showing[1])>=Number(showing[2])&&Number(showing[2])>0)proof=true
    const page=t.match(/第\s*(\d+)\s*页\s*[/／共]\s*(?:共\s*)?(\d+)\s*页/)
      ||t.match(/page\s*(\d+)\s*(?:of|\/)\s*(\d+)/i)
    if(page&&Number(page[2])>1)reasons.push('导出是分页结果（第 '+page[1]+'/'+page[2]+' 页）')
    if(page&&Number(page[2])===1&&Number(page[1])===1)proof=true
    if(/has[_ ]?more\s*[:：=]\s*(true|1|yes)|还有更多|更多结果未|next[_ ]?cursor\s*[:：=]\s*(?!null|false|none\b)\S+/i.test(t))
      reasons.push('导出文本提示还有更多内容')
    if(/^(complete|is_complete|completed)\s*[:：=]\s*(false|0|no)\s*$/im.test(t))reasons.push('导出文本自报不完整')
    if(/^(complete|is_complete|completed)\s*[:：=]\s*(true|1|yes)\s*$/im.test(t))proof=true
    if(/^has[_ ]?more\s*[:：=]\s*(false|0|no)\s*$/im.test(t))proof=true
    for(const m of t.matchAll(/(?:共|total(?: count| of)?\s*[:：=]?)\s*(\d+)\s*(?:条|memories|records?|results?)/gi))
      totals.push(Number(m[1]))
  }
  const COLLECTION_KEYS=['records','items','results','memories','facts','unresolved','notes','threads','recent']
  const WRAPPER_KEYS=['content','result','structuredcontent','data']
  const META_KEYS=['pagination','meta','metadata','page_info','pageinfo','export','status_info']
  const isRecordLike=value=>{
    const keys=Object.keys(value).map(k=>k.toLowerCase())
    if(keys.some(k=>COLLECTION_KEYS.includes(k)||WRAPPER_KEYS.includes(k)||META_KEYS.includes(k)))return false
    return ['text','content','fact','statement','summary','title'].some(k=>typeof value[k]==='string'&&value[k].trim())
      ||(value.id!==undefined&&keys.some(k=>['level','privacy','category','scope','lifecycle','state'].includes(k)))
  }
  // context: envelope 信封层（元数据算数）/ collection 集合（条目是记录）
  // / record 记录行（同名字段不冒充信封证据，也不算反证）
  const scan=(value,depth,context)=>{
    if(value===null||value===undefined||depth>10)return
    if(typeof value==='string'){if(context!=='record')scanText(value);return}
    if(Array.isArray(value)){
      for(const v of value)scan(v,depth+1,context==='envelope'?'collection':context)
      return
    }
    if(typeof value!=='object')return
    const keys=Object.keys(value).map(k=>k.toLowerCase())
    const hasCollection=keys.some(k=>COLLECTION_KEYS.includes(k)||WRAPPER_KEYS.includes(k))
    const blockType=str(value.type).toLowerCase()
    // 记录行判定优先于深度：顶层单条/数组条目里的 completed/error
    // 都是记录字段，绝不冒充信封完整证据。MCP 文本块除外——
    // 它的 text 可能是 JSON 信封，必须扫。
    if(['image','audio','video','file','document','resource','resource_link','tool_result','tool_use','thinking','redacted_thinking','blob','base64','input_image','input_audio'].includes(blockType)){
      reasons.push('导出含非文本块（'+blockType+'），其中内容未解析，判不准是否全量');return
    }
    if(blockType==='error'||truthyFlag(value.isError)||truthyFlag(value.is_error)){
      reasons.push('导出工具返回错误');return
    }
    if(blockType!=='text'&&(context==='record'||(!hasCollection&&isRecordLike(value))))return
    for(const [k,v] of Object.entries(value)){
      const key=k.toLowerCase().replace(/-/g,'_')
      const ambiguous=()=>{if(!emptySignal(v))reasons.push('导出完整性字段 '+k+' 形态无法确认，判不准')}
      if(['has_more','hasmore','more','has_next','hasnext'].includes(key)){
        const b=boolOf(v)
        if(b===true)reasons.push('导出分页未取完（'+k+' 为真）')
        else if(b===false)proof=true
        else ambiguous()
      }
      else if(['next_cursor','nextcursor','next_page','nextpage','cursor','continuation_token'].includes(key)){
        // next_cursor=null 只是弱证据，单独不构成完整证明；
        // 游标 '0'/0 也可能是真游标，按未取处理不放行。
        const cursorEmpty=v===null||v===undefined||v===false
          ||(typeof v==='string'&&['','null','none','false'].includes(v.trim().toLowerCase()))
          ||(Array.isArray(v)&&!v.length)||(v&&typeof v==='object'&&!Object.keys(v).length)
        if(!cursorEmpty)reasons.push('导出带下一页游标（'+k+'）未取')
      }
      else if(['truncated','is_truncated','partial','is_partial'].includes(key)){
        // truncated:false/partial:false 是弱证据，单独不证明全量
        const b=boolOf(v)
        if(b===true)reasons.push('导出被截断（'+k+' 为真）')
        else if(b===null)ambiguous()
      }
      else if(['complete','is_complete','completed','full','full_export','is_full'].includes(key)){
        const b=boolOf(v)
        if(b===true)proof=true
        else if(b===false)reasons.push('导出自报不完整（'+k+' 为假）')
        else ambiguous()
      }
      else if(['success','ok'].includes(key)){
        const b=boolOf(v)
        if(b===false)reasons.push('导出自报失败（'+k+' 为假）')
        else if(b===null)ambiguous()
        // success:true 弱证据，不单独证明全量
      }
      else if(['total','total_count','totalcount','total_records','totalrecords','total_items','totalitems','grand_total'].includes(key)){
        const n=numOf(v)
        if(n!==null)totals.push(n);else ambiguous()
      }
      else if(['count','returned','returned_count','result_count','record_count','shown'].includes(key)){
        // count 是本批条数不是总数：不作完整证据、不遮蔽 total_count；
        // 与实际解析对不上说明有条目没解析出来，判不准。
        const n=numOf(v)
        if(n!==null)counts.push(n);else ambiguous()
      }
      else if(['omitted','omitted_count','remaining','remaining_count','skipped','skipped_count','excluded','excluded_count','missing','missing_count','hidden','hidden_count','filtered','filtered_count','not_included'].includes(key)){
        if(!emptySignal(v))reasons.push('导出有省略/剩余条目（'+k+'），未取全')
      }
      else if(['error','errors','warning','warnings'].includes(key)){
        if(!emptySignal(v))reasons.push('导出带'+(key.startsWith('error')?'错误':'警告')+'信息（'+k+'），判不准是否全量')
      }
      else if(['total_pages','totalpages','pages','page_count'].includes(key)){
        const n=numOf(v)
        if(n!==null&&n>1)reasons.push('导出共 '+n+' 页，只取了第一页')
        else if(n===1)proof=true
        else if(n===null)ambiguous()
      }
      else if(['page','page_number','current_page'].includes(key)){
        const n=numOf(v)
        if(n!==null&&n>1)reasons.push('导出返回的是第 '+n+' 页而非全量')
        else if(n===null)ambiguous()
      }
      else if(['status','state'].includes(key)&&typeof v==='string'){
        if(/partial|incomplete|truncated|error|failed|pending|running|部分|不完整|截断|失败/i.test(v))
          reasons.push('导出状态为 '+v+'，不完整')
      }
      // 嵌套扫描：集合条目按记录、包装/元数据按信封、文本块扫文本；
      // 记录正文不扫（正文提到截断不等于导出截断）。
      if(key==='text'&&typeof v==='string'&&blockType==='text')scanText(v)
      else if(COLLECTION_KEYS.includes(key))scan(v,depth+1,'collection')
      else if(WRAPPER_KEYS.includes(key)||META_KEYS.includes(key)){
        if(typeof v==='string')scanText(v);else scan(v,depth+1,'envelope')
      }
      else if(v&&typeof v==='object')scan(v,depth+1,'envelope')
    }
  }
  scan(raw,0,'envelope')
  const total=totals.length?totals[0]:null
  if(totals.length){
    if(new Set(totals).size>1)reasons.push('导出多个总数互相矛盾（'+[...new Set(totals)].join('/')+'），判不准')
    else if(total>extracted)reasons.push('导出总数 '+total+' 条，实际解析 '+extracted+' 条，未取全')
    else if(total===extracted&&extracted>0)proof=true
    else if(total<extracted)reasons.push('导出总数 '+total+' 与解析条数 '+extracted+' 对不上，判不准')
  }
  for(const n of counts)
    if(n!==extracted)reasons.push('导出本批条数 count='+n+' 与实际解析 '+extracted+' 条对不上，判不准')
  if(!proof&&!reasons.length)reasons.push('导出无强完整性证据（complete/has_more=false/总数吻合），判不准是否全量')
  return{complete:proof&&!reasons.length&&extracted>0,reasons:[...new Set(reasons)],extracted,total}
}
// 8 工具定义（判断权在助手）
export const MEMORY_TOOLS=[
 {name:'memory_session_start',description:'换窗召回：未回便条、未解决清单、上次线索、最近记录。开场先看。',parameters:{type:'object',properties:{},additionalProperties:false}},
 {name:'memory_search',description:'检索自己的记忆（含翻原话锚点）。问现在只返当前，问以前带 history=true。',parameters:{type:'object',properties:{query:{type:'string'},history:{type:'boolean'}},required:['query'],additionalProperties:false}},
 {name:'memory_append',description:'你判断值得记时自己写回：正文+当下状态。不要记评语。回便条时带 noteId，text 写回话。',parameters:{type:'object',properties:{text:{type:'string'},currentState:{type:'string'},level:{type:'string',enum:['L1','L2','L3']},noteId:{type:'string'}},required:['text'],additionalProperties:false}},
 {name:'memory_supersede',description:'事实变了：新记录取代旧的，留变迁链。',parameters:{type:'object',properties:{id:{type:'string'},text:{type:'string'},currentState:{type:'string'},reason:{type:'string'}},required:['id','text'],additionalProperties:false}},
 {name:'memory_correct',description:'记错了：给 text 更正，只给 reason 撤回。',parameters:{type:'object',properties:{id:{type:'string'},text:{type:'string'},reason:{type:'string'}},required:['id'],additionalProperties:false}},
 {name:'memory_cleanup',description:'清理：默认进回收站；destroy=true 永久销毁且永不复活（需用户确认）。',parameters:{type:'object',properties:{id:{type:'string'},destroy:{type:'boolean'}},required:['id'],additionalProperties:false}},
 {name:'memory_unresolved',description:'未解决清单你自己记自己划：action=add/close/list。悬着没完的事记，完了划。私密事项带 level=L3。',parameters:{type:'object',properties:{action:{type:'string',enum:['add','close','list']},text:{type:'string'},id:{type:'string'},level:{type:'string',enum:['L1','L2','L3']}},required:['action'],additionalProperties:false}},
 {name:'memory_thread_close',description:'会话收尾：记下聊到哪、什么状态，下次开场带回。私密线索带 level=L3。',parameters:{type:'object',properties:{text:{type:'string'},level:{type:'string',enum:['L1','L2','L3']}},required:['text'],additionalProperties:false}},
]
export function runMemoryTool(state,name,args={},ctx={}){
  const allowL3=ctx.allowL3===true // 默认不带 L3，只有明确私密回合才传 true
  switch(name){
    case 'memory_session_start':return{state:normalizeMemoryState(state),result:sessionStartContext(state,{allowL3})}
    case 'memory_search':return{state:normalizeMemoryState(state),result:searchRecords(state,{query:args.query,includeHistory:!!args.history,allowL3,vectorScores:ctx.vectorScores})}
    case 'memory_append':{let st=state;if(args.noteId){st=replyNote(st,args.noteId,{reply:args.text,applied:true}).state;return{state:st,result:{saved:true,noteReplied:true}}}const r=appendRecord(st,{...args,by:ctx.by});return{state:r.state,result:r.record?{id:r.record.id,saved:true,deduped:!!r.deduped}:{saved:false,rejected:r.rejected}}}
    case 'memory_supersede':{const r=supersedeRecord(state,args.id,args);return{state:r.state,result:r.record?{id:r.record.id,saved:true}:{saved:false}}}
    case 'memory_correct':{const r=correctRecord(state,args.id,args);return{state:r.state,result:{saved:!!r.record}}}
    case 'memory_cleanup':{if(args.destroy&&!ctx.destroyConfirmed)return{state:normalizeMemoryState(state),result:{saved:false,needsConfirmation:true}}
      const r=cleanupRecord(state,args.id,{destroy:!!args.destroy});return{state:r.state,result:{saved:!!r.removed,destroyed:!!r.destroyed}}}
    case 'memory_unresolved':{const r=unresolvedOp(state,{...args,by:ctx.by});const items=r.items?r.items.filter(u=>allowL3||u.level!=='L3'):null;return{state:r.state,result:items||r.item}}
    case 'memory_thread_close':{const r=threadClose(state,args);return{state:r.state,result:{id:r.thread.id,saved:true,proposeCallName:args.proposeCallName||null}}}
    default:throw new Error('未知记忆工具 '+name)
  }
}
