// Read only the public Operit Android JSON export models, never a full device
// snapshot. Upstream: OperitChatArchive.kt v2, MemoryExportModel.kt v1.0.
import { memoryTransaction } from './memoryDatabase.mjs'
import { normalizeMemory, reviseMemory } from './memorySchema.mjs'
import { isPrivateMemory } from './memoryPrivacy.mjs'

export const OPERIT_MAX_FILE_BYTES = 24 * 1024 * 1024
const ISO_FALLBACK = '1970-01-01T00:00:00.000Z'
const stableId = value => typeof value === 'string' && /^[A-Za-z0-9_.:-]{1,100}$/.test(value) ? value : ''
const text = value => typeof value === 'string' ? value : ''
const useful = value => text(value).trim().length > 0
const msToIso = value => typeof value === 'number' && Number.isSafeInteger(value) && value > 0 && value <= 253402300799999
  ? new Date(value).toISOString() : undefined

// Operit stores display text alongside serialized tools, model reasoning, and
// device attachments. Only the outer dialogue should enter 栖间's transcripts.
const INTERNAL_TAG = /<(\/?)(think(?:ing)?|reasoning|tool(?:_[\w-]+)?|attachment(?:s)?|proxy_sender)(?=[\s/>])[^>]*>/gi
const PROXY_SPEECH = /<proxy_sender(?=[\s/>])/i

export function operitDialogueText(value) {
  const raw = text(value)
  const open = []
  let output = '', position = 0, removed = false
  for (const match of raw.matchAll(INTERNAL_TAG)) {
    const [token, closing, tag] = match
    const name = tag.toLowerCase()
    if (!open.length) output += raw.slice(position, match.index)
    position = match.index + token.length
    removed = true
    if (!closing && !token.endsWith('/>')) open.push(name)
    else if (closing && open.at(-1) === name) open.pop()
  }
  if (!open.length) output += raw.slice(position)
  // Do not normalize a genuine message without internal markup.
  return removed ? output.trim() : raw
}

// A transcript can include copied provider credentials even outside hidden
// tool blocks. Match recognizable tokens or values with an explicit credential
// label, not ordinary prose containing “token” or “Key”.
const REDACTED = '[凭据已隐藏]'
const SECRET_PATTERNS = [
  [/(\b(?:sk-(?:ant-|proj-)?|xai-|AIza|gh[pousr]_|github_pat_|xox[baprs]-|hf_)[A-Za-z0-9_-]{16,}\b|\beyJ[A-Za-z0-9_-]{7,}\.[A-Za-z0-9_-]{6,}\.[A-Za-z0-9_-]{10,}\b)/g, ''],
  [/(\bBearer[ \t]+)[A-Za-z0-9_.~+/=-]{8,}/gi, '$1'],
  [/((?:\b(?:api[_ -]?key|access[_ -]?token|refresh[_ -]?token|id[_ -]?token|auth[_ -]?token|token|password|passwd|secret|authorization)|API密钥|密钥|访问令牌|密码)["'`]?[ \t]*[=:：][ \t]*["'`]?)[A-Za-z0-9_.~+/=%-]{8,}/giu, '$1'],
  [/([?&](?:key|api[_-]?key|access[_-]?token|refresh[_-]?token|auth[_-]?token|token|password|signature|sig)=)[^&#\s"'<>)`]+/gi, '$1'],
  [/(https?:\/\/)[^:/@\s]+:[^/@\s]+@/gi, '$1'],
]

export function redactOperitSecrets(value) {
  let content = text(value), redactions = 0
  // Process URL/label expressions first. Otherwise a prefix inside a URL may
  // match partially and leave the rest of a percent-encoded password behind.
  for (const [pattern, prefix] of [...SECRET_PATTERNS].reverse()) {
    content = content.replace(pattern, (_matched, captured) => {
      redactions++
      return (prefix ? captured : '') + REDACTED
    })
  }
  return {content, redactions}
}

export function parseOperitExport(raw) {
  if (typeof raw !== 'string' || raw.length > OPERIT_MAX_FILE_BYTES) throw new Error('文件太大，请在 Operit 分批导出（单个文件最多 24 MB）。')
  let value
  try { value = JSON.parse(raw.replace(/^\uFEFF/, '')) }
  catch { throw new Error('无法读取 JSON，请选择 Operit 导出的原始 JSON 文件。') }
  if (value?.archiveType === 'operit_chat_archive') {
    if (value.formatVersion !== 2 || !Array.isArray(value.chats)) throw new Error('不支持此版本的 Operit 聊天备份，请重新导出 Operit JSON 格式。')
    return parseChats(value.chats)
  }
  if (Array.isArray(value?.memories) && Array.isArray(value.links) && typeof value.exportDate === 'number') {
    if (value.version !== undefined && value.version !== '1.0') throw new Error('不支持此版本的 Operit 记忆备份。')
    return parseMemories(value.memories, value.links.length)
  }
  throw new Error('请在 Operit 的备份页分别导出聊天（JSON）和记忆库（JSON）。不支持整机、数据库或 Markdown 备份。')
}

function parseChats(rows) {
  const chats = [], seen = new Set()
  let skip = 0, messages = 0, omitted = 0, redactions = 0
  for (const row of rows) {
    const sourceId = stableId(row?.id)
    if (!sourceId || !Array.isArray(row?.messages) || seen.has(sourceId)) { skip++; continue }
    const id = 'operit:chat:' + sourceId
    const next = []
    let updatedAt = ISO_FALLBACK
    const protect = row.locked === true || isPrivateMemory(row)
    let automatedTurn = false
    for (const [index, item] of row.messages.entries()) {
      const msg = item?.baseMessage
      const role = msg?.sender === 'user' ? 'user' : msg?.sender === 'ai' ? 'assistant' : null
      if (!role) { omitted++; continue }
      const variants = Array.isArray(item.variants) ? item.variants : []
      const selected = msg.selectedVariantIndex > 0 ? variants.find(v => v?.variantIndex === msg.selectedVariantIndex) : null
      const original = typeof selected?.content === 'string' ? selected.content : text(msg.content)
      const hidden = msg.displayMode === 'HIDDEN_PLACEHOLDER' || PROXY_SPEECH.test(original)
      if (role === 'user') automatedTurn = hidden
      if (hidden || (role === 'assistant' && automatedTurn)) { omitted++; continue }
      const visible = operitDialogueText(original)
      const clean = redactOperitSecrets(visible)
      const content = clean.content
      redactions += clean.redactions
      if (!useful(content)) { omitted++; continue }
      const at = msToIso(msg.timestamp)
      if (at && at > updatedAt) updatedAt = at
      next.push({id: id + ':' + index, role, content, ...(at ? {at} : {}), ...(protect || isPrivateMemory(msg) ? {privacyLevel:'L3_intimate'} : {})})
    }
    if (!next.length) { skip++; continue }
    seen.add(sourceId)
    messages += next.length
    // Use the last timed message: Operit stores chat-level updatedAt as a
    // LocalDateTime without offset, but message timestamps are absolute millis.
    const title = redactOperitSecrets(text(row.title).trim())
    redactions += title.redactions
    chats.push({id, title:title.content || 'Operit 对话', messages:next, updatedAt,
      ...(protect ? {privacyLevel:'L3_intimate'} : {})})
  }
  return {kind:'chats', chats, messages, omitted, skip, redactions}
}

function parseMemories(rows, links) {
  const memories = [], seen = new Set()
  let skip = 0, redactions = 0
  const scrub = input => {
    const cleaned = redactOperitSecrets(input)
    redactions += cleaned.redactions
    return cleaned.content
  }
  for (const row of rows) {
    const sourceId = stableId(row?.uuid)
    if (!sourceId || !useful(row?.title) || !useful(row?.content) || seen.has(sourceId)
      || !['text/plain', 'text/markdown', 'text'].includes(row.contentType)) { skip++; continue }
    seen.add(sourceId)
    const tags = Array.isArray(row.tagNames) ? row.tagNames.filter(useful) : []
    const createdAt = msToIso(row.createdAt) || ISO_FALLBACK
    const updatedAt = msToIso(row.updatedAt) || createdAt
    const privacyLevel = isPrivateMemory(row) || tags.some(category => isPrivateMemory({category})) ? 'L3_intimate' : undefined
    memories.push({
      id:'operit:memory:' + sourceId, title:scrub(row.title), content:scrub(row.content), category:scrub(text(row.folderPath).trim()) || 'Operit',
      keywords:tags.map(scrub).join('，'), occurredAt:createdAt, createdAt, updatedAt,
      ...(privacyLevel ? {privacyLevel} : {}),
    })
  }
  return {kind:'memories', memories, links, skip, redactions}
}

export function protectOperitChats(chats, enabled) {
  if (!enabled) return chats
  return chats.map(chat => ({
    ...chat,
    privacyLevel: 'L3_intimate',
    messages: chat.messages.map(message => ({...message, privacyLevel:'L3_intimate'})),
  }))
}

export function appendOperitChats(current, person, imported) {
  const old = Object.hasOwn(current, person) ? current[person] : []
  const ids = new Set(old.map(row => row.id))
  const add = imported.filter(row => {
    if (ids.has(row.id)) return false
    ids.add(row.id)
    return true
  })
  return {conversations:add.length ? {...current, [person]:[...old,...add]} : current, added:add.length, skipped:imported.length-add.length}
}

const operitMemoryId = /^operit:memory:[A-Za-z0-9_.:-]{1,100}$/
const unavailableImport = row => row.deletedAt || row.supersededBy || row.nonFactual || row.manualArchive ||
  row.tier==='archived' || ['rejected','archived'].includes(row.lifecycle) || ['retracted','superseded'].includes(row.factState)
const knownOperitCandidate = row => row.lifecycle==='candidate' && !unavailableImport(row) && row.scope!=='ops' &&
  (row.importSource==='operit'||operitMemoryId.test(row.id)) && row.title?.trim() && row.content?.trim()
const sameImport = row => JSON.stringify([String(row.title).trim(),String(row.content).trim(),isPrivateMemory(row)])
const activateImport = (row,now) => reviseMemory(row,{...row,lifecycle:'active',importSource:'operit'},'activate-reviewed-import',now)

export function importOperitMemories(person, imported, db) {
  if (!person) throw new Error('请选择要导入的助手。')
  return memoryTransaction(person, (rows, store, controls) => {
    const ids = new Map(rows.map(row => [row.id,row]))
    const duplicates = new Set(rows.map(row => JSON.stringify([row.title,row.content])))
    const live = new Set(rows.filter(row=>row.lifecycle==='active'&&!unavailableImport(row)).map(sameImport))
    const blocked = new Set(rows.filter(unavailableImport).map(sameImport))
    let added = 0, activated = 0
    const now = new Date().toISOString()
    for (const row of imported) {
      const fingerprint = JSON.stringify([row.title,row.content])
      const key = sameImport(row)
      if (controls?.has('destroyed:'+row.id)) continue // 已销毁的导入记忆不因重导入复活
      const existing = ids.get(row.id)
      if(existing){
        // A previously imported copy can still be pending, e.g. after restoring
        // an older backup. Re-import only activates an exact attributable match.
        if(knownOperitCandidate(existing)&&sameImport(existing)===key&&!live.has(key)&&!blocked.has(key)){
          const active = activateImport(existing,now)
          store.put(active);ids.set(row.id,active);live.add(key);activated++
        }
        continue
      }
      if (duplicates.has(fingerprint)||blocked.has(key)) continue
      // Picked assistant and explicit import confirmation authorize recall.
      // Do not invent source chat references, nor remove existing privacy labels.
      store.put(normalizeMemory({
        ...row, person, scope:'private', lifecycle:'active', activityTier:'hot', importSource:'operit',
        createdBy:'user', recallCount:0, sourceConversationId:'', sourceMessageIds:[],
      }))
      ids.set(row.id,row)
      live.add(key)
      duplicates.add(fingerprint)
      added++
    }
    return {added,skipped:imported.length-added-activated,...(activated?{activated}:{})}
  }, db, undefined, imported.map(row=>'destroyed:'+row.id))
}


// One migration per assistant after upgrade. Only known imports, never all candidates.
export function activatePreviouslyImportedMemories(person,db,stillCurrent=()=>true){
  if(!person)return Promise.reject(new Error('缺少助手'))
  const migration='migration:operit-active:v1'
  return memoryTransaction(person,(rows,store,controls,saveControl)=>{
    if(!stillCurrent())return {activated:0,complete:false}
    if(controls.has(migration))return {activated:0,complete:true}
    const live=new Set(rows.filter(row=>row.lifecycle==='active'&&!unavailableImport(row)).map(sameImport))
    const blocked=new Set(rows.filter(unavailableImport).map(sameImport))
    let activated=0
    const now=new Date().toISOString()
    for(const row of rows){
      if(!knownOperitCandidate(row))continue
      const key=sameImport(row)
      if(live.has(key)||blocked.has(key))continue
      store.put(activateImport(row,now))
      live.add(key);activated++
    }
    saveControl(migration,{completedAt:now,activated})
    return {activated,complete:true}
  },db,undefined,[migration])
}
