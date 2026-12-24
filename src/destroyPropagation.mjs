// 销毁传播：销毁一条记忆不只删 items 行。同一事实的副本散在向量
// snippet、中期摘要、画像、梦记、旧 memory/memoryEntries 死状态里，
// 都要清；Latent 私池是活副本且无删除工具——本地存内容哈希指纹，
// Latent 读结果回来时拦截命中片段，明示用户那份还在服务器上。
import { readMidTermState, writeMidTermState} from './midTermMemory.mjs'
import { readHeavyLocal, writeHeavyLocal, readLocalStateSync, warmupIdbState, idbStateWarmed} from './idbStateStore.mjs'
import { vectorStore} from './vectorRecall.mjs'
import { warmupLocalMemory} from './memoryDatabase.mjs'
import { MEMORY_SCOPE, memoryScope} from './memorySchema.mjs'
import { assertNoLeftoverRestoreJournal} from './restoreWriteGate.mjs'

export const DESTROYED_INTERCEPT_KEY = 'ai-home.destroyedIntercept.v1.'

const normalize = text => String(text || '').normalize('NFKC').toLowerCase().replace(/\s+/gu, '')
// 特征短语：标题 + 正文/摘要逐句（≥6 字）+ 关键词。太短的短语不单独
// 匹配，免得销毁一条顺手删掉无关内容里常见的词。但标题正文全是短句
// 的短事实（「猫毛过敏 / 他怕猫」）长短语一条都没有，旧实现零清理零
// 拦截、确认框承诺落空：此时短语兜底放行标题/正文短句（≥2 字）与
// 关键词（≥3 字），只在没有长短语可依时才用短的，不扩大长事实的误伤面。
export function destroyedPhrases(record) {
const phrases = new Set()
const add = (text, min = 6) => {
const value = String(text || '').trim()
if (normalize(value).length >= min) phrases.add(value)
}
const bodySentences = [record?.content, record?.summary]
.flatMap(text => String(text || '').split(/[。！？；;\n]+/u))
add(record?.title)
for (const sentence of bodySentences) add(sentence)
const hasLongBodyPhrase = phrases.size > 0
for (const keyword of String(record?.keywords || '').split(/[,，、\s]+/u)) add(keyword)
if (!hasLongBodyPhrase) {
add(record?.title, 2)
for (const sentence of bodySentences) add(sentence, 2)
for (const keyword of String(record?.keywords || '').split(/[,，、\s]+/u)) add(keyword, 3)
if (!phrases.size)
for (const keyword of String(record?.keywords || '').split(/[,，、\s]+/u)) add(keyword, 2)
}
return [...phrases]
}
export function textMatchesDestroyed(text, phrases) {
const haystack = normalize(text)
if (!haystack) return false
return (phrases || []).some(phrase => {
const needle = normalize(phrase)
if (needle.length < 2) return false
// 短事实兜底短语（<6 字）只认整段子串，不做共享片段模糊匹配。
if (needle.length < 6) return haystack.includes(needle)
if (haystack.includes(needle)) return true
// 改写副本常只保留半句：共享 ≥8 字连续片段也算命中（整句精确匹配
// 会漏掉中期摘要/画像里的转述）。8 字足够具体，误伤面小。
for (let i = 0; i + 8 <= needle.length; i++)
if (haystack.includes(needle.slice(i, i + 8))) return true
return false
})
}
// 按句剔除含特征短语的句子，其余保留（中期摘要同日其他事不连带删）。
export function scrubDestroyedSentences(text, phrases) {
const sentences = String(text || '').match(/[^。！？；;\n]+[。！？；;]?/gu) || []
return sentences.filter(sentence =>!textMatchesDestroyed(sentence, phrases)).join('').trim()
}

// ── Latent 拦截指纹：只存哈希，不存原文 ──────────────────────────────
// 归一化文本的滑窗哈希；Latent 结果同样滑窗，命中任一即拦截该片段。
// 哈希用 FNV-1a 32 位双路（正/反序）降低误撞。窗口带长度标记
// （s<长度>.<哈希>）：旧实现短语 <10 字只存整段哈希、长文本只滑
// 10 字窗，6–9 字标题/关键词在长句里永远对不上，改述副本共享
// 8 字也漏。现在短语整段、长语 8 字窗（与本地共享片段口径一致）
// + 10 字窗都登记，匹配按登记过的长度滑窗；旧存量无标记哈希
// （10 字窗或 6–9 字整段）继续认，不因升级失效。
function hashWindow(text) {
let a = 2166136261, b = 2166136261
for (let i = 0; i < text.length; i++) {
a = Math.imul(a ^ text.charCodeAt(i), 16777619) >>> 0
b = Math.imul(b ^ text.charCodeAt(text.length - 1 - i), 16777619) >>> 0
}
return a.toString(36) + '.' + b.toString(36)
}
const taggedPrint = text => 's' + text.length + '.' + hashWindow(text)
export function destroyedFingerprints(record) {
const prints = new Set()
for (const phrase of destroyedPhrases(record)) {
const text = normalize(phrase)
if (text.length < 10) { prints.add(taggedPrint(text)); continue}
for (let i = 0; i + 8 <= text.length; i++) prints.add(taggedPrint(text.slice(i, i + 8)))
for (let i = 0; i + 10 <= text.length; i++) prints.add(hashWindow(text.slice(i, i + 10)))
}
return [...prints].slice(0, 8000)
}
// 指纹集里登记过的窗口长度（按 Set 缓存，逐片段匹配不反复扫全集）。
const printLengthsCache = new WeakMap()
function printLengths(fingerprints) {
let cached = printLengthsCache.get(fingerprints)
if (cached) return cached
const tagged = new Set()
let legacy = false
for (const print of fingerprints) {
const match = /^s(\d+)\./.exec(print)
if (match) tagged.add(Number(match[1]))
else if(!print.startsWith('src.')) legacy = true
}
cached = { tagged: [...tagged].filter(len => len >= 2 && len <= 64), legacy }
printLengthsCache.set(fingerprints, cached)
return cached
}
export function textMatchesFingerprints(text, fingerprints) {
if (!fingerprints?.size) return false
const normalized = normalize(text)
if (normalized.length < 2) return false
const { tagged, legacy } = printLengths(fingerprints)
for (const len of tagged) {
if (len > normalized.length) continue
for (let i = 0; i + len <= normalized.length; i++)
if (fingerprints.has('s' + len + '.' + hashWindow(normalized.slice(i, i + len)))) return true
}
// 旧存量无标记：10 字滑窗，或 6–9 字整段短语在长句里作子串。
if (legacy) {
for (let len = 6; len <= 10 && len <= normalized.length; len++)
for (let i = 0; i + len <= normalized.length; i++)
if (fingerprints.has(hashWindow(normalized.slice(i, i + len)))) return true
}
return false
}
function defaultStorage() { try { return globalThis.localStorage} catch { return null}}
export function readDestroyedIntercept(person, storage = defaultStorage()) {
try {
const rows = JSON.parse(storage?.getItem(DESTROYED_INTERCEPT_KEY + encodeURIComponent(person || '')) || '[]')
return new Set(Array.isArray(rows)? rows.filter(row => typeof row === 'string'): [])
} catch { return new Set()}
}
const sourceFingerprint=(sessionId,messageId)=>'src.'+hashWindow(JSON.stringify([String(sessionId),String(messageId)]))
export function destroyedSourceMatches(fingerprints,sessionId,messageId){
return !!sessionId&&!!messageId&&!!fingerprints?.has(sourceFingerprint(sessionId,messageId))
}
export function scrubDestroyedEvidence(text,fingerprints,sessionId,messageId){
const raw=String(text||'')
if(!fingerprints?.size)return raw
const parts=raw.match(/[^。！？；;\n]+[。！？；;]?/gu)||[]
const kept=parts.filter(part=>!textMatchesFingerprints(part,fingerprints))
// If an exact old source was revoked but its original is a paraphrase of the
// destroyed fact, do not use that old source as background material. Original
// chat remains unchanged. A separate current message can still be written explicitly.
if(kept.length===parts.length)return destroyedSourceMatches(fingerprints,sessionId,messageId)?'':raw
return kept.join('').trim()
}
export function rememberDestroyedIntercept(person, record, storage = defaultStorage()) {
// 销毁指纹是数据类写入：残留 journal 期间明示拒绝，不拼代落盘
// （调用方 failures 汇总，销毁未完整会报出来，不假装清完）。
assertNoLeftoverRestoreJournal(storage, '销毁指纹写入')
const prints = readDestroyedIntercept(person, storage)
for (const print of destroyedFingerprints(record)) prints.add(print)
const sessionId=record?.source?.sessionId||record?.sourceConversationId
// A legacy source range may span hundreds of unrelated messages. Only mark
// individually cited refs or an unambiguous single anchor, not the whole range.
const ids=new Set((record?.sourceMessageIds||[]).filter(Boolean))
if(record?.source?.startMessageId)ids.add(record.source.startMessageId)
if(record?.source?.endMessageId)ids.add(record.source.endMessageId)
if(sessionId&&ids.size===1)prints.add(sourceFingerprint(sessionId,[...ids][0]))
else if(sessionId&&record?.source?.coreQuote&&record.source.startMessageId)prints.add(sourceFingerprint(sessionId,record.source.startMessageId))
for(const ref of [...(record?.evidenceRefs||[]),...(record?.life?.points||[])])if(ref?.sessionId&&(ref.id||ref.messageId))prints.add(sourceFingerprint(ref.sessionId,ref.id||ref.messageId))
if(!storage)throw Error('销毁指纹存储不可用')
const key=DESTROYED_INTERCEPT_KEY + encodeURIComponent(person || '')
const encoded=JSON.stringify([...prints].slice(-20000))
storage.setItem(key,encoded)
if(storage.getItem(key)!==encoded)throw Error('销毁指纹回读失败')
return prints.size
}
// Latent 读结果拦截：递归走结果结构，命中指纹的文本片段整段替换为
// 明示占位（不静默吞，模型和用户都看得出有内容被销毁拦截）。
// 拦截必须明示不静默：占位写清 Latent 服务器上仍有活副本、栖间无
// 删除工具、这段未带回，模型与用户都看得出发生了什么（旧实现占位
// 是空串，命中片段无声消失，与注释承诺相反）。
export const DESTROYED_INTERCEPT_NOTICE = '[已销毁内容拦截：Latent 服务器上仍有活副本，栖间没有删除工具，这段未带回]'
export function interceptDestroyedText(text, fingerprints) {
if (typeof text!== 'string' ||!fingerprints?.size) return { text, hit: false}
// 按行/句切分，只拦命中的片段，其余照常返回。
const parts = text.split(/(?<=[。！？；;\n])/u)
let hit = false
const kept = parts.map(part => {
if (part.trim() && textMatchesFingerprints(part, fingerprints)) { hit = true; return DESTROYED_INTERCEPT_NOTICE}
return part
})
return { text: hit? kept.join(''): text, hit}
}
export function interceptDestroyedResult(result, fingerprints) {
if (!fingerprints?.size || result == null) return { result, hit: false}
let hit = false
const walk = value => {
if (typeof value === 'string') {
const out = interceptDestroyedText(value, fingerprints)
if (out.hit) hit = true
return out.text
}
if (Array.isArray(value)) return value.map(walk)
if (value && typeof value === 'object')
return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, walk(item)]))
return value
}
return { result: walk(result), hit}
}

// ── 本地副本清理 ────────────────────────────────────────────────────
export function scrubMidTermForDestroyed(person, record, storage = defaultStorage()) {
const phrases = destroyedPhrases(record)
const sourceIds = new Set(record?.sourceMessageIds || [])
const state = readMidTermState(person, storage)
let changed = 0
const days = {}
for (const [date, day] of Object.entries(state.days || {})) {
const detail = scrubDestroyedSentences(day.detail, phrases)
const highlights = (day.highlights || []).filter(item =>!textMatchesDestroyed(item, phrases))
const events = (day.events || []).filter(event =>!textMatchesDestroyed(event.text, phrases)
&&!(event.sourceRefs || []).some(ref => sourceIds.has(ref.messageId)))
const sourceRefs = (day.sourceRefs || []).filter(ref =>!sourceIds.has(ref.messageId))
if (detail!== day.detail || highlights.length!== (day.highlights || []).length
|| events.length!== (day.events || []).length || sourceRefs.length!== (day.sourceRefs || []).length) changed++
if (detail || highlights.length || events.length)
days[date] = {...day, detail, highlights, events, sourceRefs}
}
if (changed) writeMidTermState(person, {...state, days}, storage)
return changed
}

const parseMap = raw => {
if (typeof raw!== 'string') return null
try { const v = JSON.parse(raw); return v && typeof v === 'object' &&!Array.isArray(v)? v: null} catch { return null}
}
// 旧 memory/memoryEntries 死状态兼容清理（镜像键 + 旧快照字段）：删该
// id 条目、含特征短语的文本行。App 已不再把这两字段放进 React 状态/
// 普通快照/镜像写回，清理后普通聊天保存不会再把旧条目写回复活；这里
// 只清存量镜像与快照缓存，旧备份恢复带回的旧字段同样靠它销毁。镜像
// 写失败不静默吞：抛给 propagateDestroy 进 failures 明示。
export async function scrubDeadMemoryState(person, record, storage = defaultStorage()) {
// R1：销毁是权威删除，先等重键预热再读镜像——冷读空值派生的清理
// 写回会经冷写合并把已销毁条目并集复活。预热失败明示失败（调用方
// failures 汇总），不假装清完。
if (storage && storage === globalThis.localStorage && !idbStateWarmed(storage)) {
const status = await warmupIdbState(storage)
if (!status.ok) throw new Error('大体积数据预热失败，旧记忆镜像未清理：' + (status.error || '原因不明'))
}
const phrases = destroyedPhrases(record)
let changed = 0
const scrubEntries = entries => (Array.isArray(entries)? entries: []).filter(entry => {
if (entry?.id === record.id) { changed++; return false}
const text = typeof entry === 'string'? entry: [entry?.title, entry?.content, entry?.text].filter(Boolean).join('\n')
if (text && textMatchesDestroyed(text, phrases)) { changed++; return false}
return true
})
const entriesMap = parseMap(readHeavyLocal('ai-home.memoryEntries', storage))
let mirrorEntriesChanged = 0
if (entriesMap && Array.isArray(entriesMap[person])) {
const before = entriesMap[person].length
const beforeChanged = changed
entriesMap[person] = scrubEntries(entriesMap[person])
mirrorEntriesChanged = changed - beforeChanged
if (entriesMap[person].length!== before)
await writeHeavyLocal('ai-home.memoryEntries', JSON.stringify(entriesMap), storage, { authoritativeWrite: true })
}
const memoryMap = parseMap(readHeavyLocal('ai-home.memory', storage))
let mirrorMemoryChanged = false
if (memoryMap && typeof memoryMap[person] === 'string' && textMatchesDestroyed(memoryMap[person], phrases)) {
memoryMap[person] = scrubDestroyedSentences(memoryMap[person], phrases)
changed++; mirrorMemoryChanged = true
await writeHeavyLocal('ai-home.memory', JSON.stringify(memoryMap), storage, { authoritativeWrite: true })
}
// 旧快照字段同改：直接改缓存对象，导出叠回与下一次保存都以清理后
// 为准（新快照不再带这两字段）；镜像已改，读侧叠回也不会复活。快照字段可能
// 正是镜像叠回的同一份（P1-16 仲裁），计数不双记：只加镜像没
// 数到的超出部分。
const snapshot = storage === globalThis.localStorage? readLocalStateSync(storage): null
if (snapshot) {
if (Array.isArray(snapshot.memoryEntries?.[person])) {
const beforeChanged = changed
snapshot.memoryEntries[person] = scrubEntries(snapshot.memoryEntries[person])
const snapshotChanged = changed - beforeChanged
changed = beforeChanged + Math.max(0, snapshotChanged - mirrorEntriesChanged)
}
if (typeof snapshot.memory?.[person] === 'string' && textMatchesDestroyed(snapshot.memory[person], phrases)) {
snapshot.memory[person] = scrubDestroyedSentences(snapshot.memory[person], phrases)
if (!mirrorMemoryChanged) changed++
}
}
return changed
}

// 画像/梦记：证据引用该记录/其来源消息、或正文含特征短语的行删除
// （画像标 deletedAt 保留墓碑式痕迹但不注入；梦记整行删）。
export async function scrubDreamAndProfiles(person, record, db) {
const phrases = destroyedPhrases(record)
const sourceIds = new Set([record.id,...(record.sourceMessageIds || [])])
db??= await warmupLocalMemory()
const scope = memoryScope(person)
const tables = ['userProfiles', 'assistantProfiles', 'procedures', 'dreamNotes']
return new Promise((resolve, reject) => {
const tx = db.transaction(tables, 'readwrite')
let changed = 0, pending = tables.length
for (const name of tables) {
const store = tx.objectStore(name)
const read = store.index('scope').getAll(scope)
read.onsuccess = () => {
for (const row of read.result || []) {
const evidenceHit = (row.evidenceMessageIds || []).some(id => sourceIds.has(id))
|| (row.evidence || []).some(ref => sourceIds.has(ref?.id))
const text = [row.statement, row.title, row.text, row.content, row.summary].filter(Boolean).join('\n')
if (!evidenceHit &&!textMatchesDestroyed(text, phrases)) continue
changed++
if (name === 'dreamNotes') store.delete([...MEMORY_SCOPE.map(field => row[field]), row.id])
else if (!row.deletedAt) store.put({...row, deletedAt: Date.now(), updatedAt: Date.now()})
}
if (--pending === 0) { /* tx completes */}
}
}
tx.oncomplete = () => resolve(changed)
tx.onabort = () => reject(tx.error || new Error('销毁传播到画像/梦记失败'))
})
}

export async function scrubVectorForDestroyed(person, record, store = vectorStore()) {
const phrases = destroyedPhrases(record)
const sourceIds = new Set(record?.sourceMessageIds || [])
const rows = await store.getAll(person).catch(() => [])
// 消息向量 snippet 同样是已销毁事实的副本（旧实现只清 kind=memory，
// 消息 snippet 照常被语义召回带回）：全 kind 按 snippet 正文匹配；
// 来源消息的向量按 refId 清（snippet 截断 500 字时正文匹配会漏）；
// title 只认记忆行（消息行 title 是会话名，命中会误删整会话向量）。
const keys = rows.filter(row => row.refId === record.id
|| sourceIds.has(row.refId)
|| textMatchesDestroyed(row.snippet || row.text || '', phrases)
|| (row.kind === 'memory' && textMatchesDestroyed(row.title || '', phrases)))
.map(row => row.key)
if (keys.length) await store.deleteKeys(keys)
return keys.length
}

// ── 跨助手传播 ──────────────────────────────────────────────────────
// 群聊事实两位助手各一份（items/中期/画像/向量/死状态/Latent 私池
// 都是按人分开的副本）：只清销毁发起者那份，另一位照常召回。传播
// 前先枚举本机所有助手：助手列表/快照 map/按人键/死状态 map/记忆
// 库 items 作用域（已删助手的残留副本也算），枚举不到的来源跳过、
// 不让单点失败堵住其余清理。
const PERSON_KEY_PREFIXES = ['ai-home.midTermMemory.', DESTROYED_INTERCEPT_KEY,
'ai-home.memoryAuto.', 'ai-home.memoryModels.', 'ai-home.profileTraits.']
function personsFromStorage(storage) {
const persons = new Set()
const add = value => { if (typeof value === 'string' && value.trim()) persons.add(value) }
const parse = raw => { try { return JSON.parse(raw || 'null') } catch { return null } }
const assistants = parse(storage?.getItem?.('ai-home.assistants'))
if (Array.isArray(assistants)) for (const row of assistants) add(row?.id)
const snapshot = (storage === globalThis.localStorage ? readLocalStateSync(storage) : null)
|| parse(storage?.getItem?.('ai-home.local.state'))
if (snapshot && typeof snapshot === 'object') {
if (Array.isArray(snapshot.assistants)) for (const row of snapshot.assistants) add(row?.id)
for (const field of ['conversations', 'messages', 'activeConversationIds', 'memory', 'memoryEntries'])
if (snapshot[field] && typeof snapshot[field] === 'object')
for (const key of Object.keys(snapshot[field])) add(key)
}
for (const key of ['ai-home.memory', 'ai-home.memoryEntries']) {
const map = parseMap(readHeavyLocal(key, storage))
if (map) for (const person of Object.keys(map)) add(person)
}
try {
for (let i = 0; i < (storage?.length || 0); i++) {
const key = storage.key(i)
if (!key) continue
for (const prefix of PERSON_KEY_PREFIXES) {
if (!key.startsWith(prefix)) continue
const raw = key.slice(prefix.length)
try { add(decodeURIComponent(raw)) } catch { add(raw) }
}
}
} catch { /* 键枚举失败时靠其余来源 */ }
return persons
}
async function personsFromMemoryDb(db) {
const persons = new Set()
if (!db?.objectStoreNames?.contains?.('items')) return persons
await new Promise(resolve => {
try {
const index = db.transaction('items', 'readonly').objectStore('items').index('scope')
const request = index.openKeyCursor()
request.onsuccess = () => {
const cursor = request.result
if (!cursor) { resolve(); return }
const assistantId = Array.isArray(cursor.key) ? cursor.key[2] : ''
if (typeof assistantId === 'string' && assistantId) persons.add(assistantId)
cursor.continue()
}
request.onerror = () => resolve()
} catch { resolve() }
})
return persons
}
export async function discoverDestroyPersons(person, { storage = defaultStorage(), db } = {}) {
const persons = personsFromStorage(storage)
if (person) persons.add(person)
for (const found of await personsFromMemoryDb(db)) persons.add(found)
// 发起者排第一，其余按字典序，传播顺序稳定可预期。
return [person, ...[...persons].filter(found => found && found !== person).sort()]
.filter(Boolean)
}
// 另一位助手 items 里的同一事实副本：同 id、或标题/正文/摘要命中
// 特征短语即删，并给该作用域写销毁标记，旧备份恢复不复活副本。
export async function scrubMemoryCopiesForDestroyed(persons, record, db) {
const phrases = destroyedPhrases(record)
db ??= await warmupLocalMemory()
if (!db?.objectStoreNames?.contains?.('items')) return 0
let changed = 0
for (const person of persons) {
const rows = await new Promise((resolve, reject) => {
const request = db.transaction('items', 'readonly').objectStore('items')
.index('scope').getAll(memoryScope(person))
request.onsuccess = () => resolve(request.result || [])
request.onerror = () => reject(request.error || new Error('读取记忆副本失败'))
})
const copies = rows.filter(row => row.id === record.id
|| textMatchesDestroyed([row.title, row.content, row.summary].filter(Boolean).join('\n'), phrases))
if (!copies.length) continue
const hasControls = db.objectStoreNames.contains('memoryControls')
await new Promise((resolve, reject) => {
const tx = db.transaction(hasControls ? ['items', 'memoryControls'] : ['items'], 'readwrite')
const store = tx.objectStore('items')
for (const row of copies) {
store.delete([...MEMORY_SCOPE.map(field => row[field]), row.id])
if (hasControls) tx.objectStore('memoryControls').put({
...Object.fromEntries(MEMORY_SCOPE.map(field => [field, row[field]])),
id: 'destroyed:' + row.id, memoryId: row.id, destroyedAt: new Date().toISOString(),
})
changed++
}
tx.oncomplete = () => resolve()
tx.onabort = () => reject(tx.error || new Error('销毁跨助手记忆副本失败'))
})
}
return changed
}

// 销毁后传播总入口：逐项尽力、失败明示不静默。跨助手传播到本机
// 所有助手的副本（群聊事实各一份，只清发起者另一位照常召回）；
// Latent 无删除工具，每位助手私池都登记拦截指纹并明示活副本。
export async function propagateDestroy(person, record, { storage = defaultStorage(), db, vectorStoreImpl} = {}) {
const result = { vector: 0, midTermDays: 0, profilesAndDreams: 0, deadState: 0,
memoryCopies: 0, persons: [person], latentLiveCopy: true, failures: []}
const run = async (label, task) => {
try { return await task()} catch (error) {
result.failures.push(label + '：' + String(error?.message || error))
return 0
}
}
await run('本机销毁拦截登记',async()=>rememberDestroyedIntercept(person,record,storage))
let resolvedDb = db
if (!resolvedDb) resolvedDb = await run('记忆库', () => warmupLocalMemory()) || undefined
const persons = await run('枚举助手', () => discoverDestroyPersons(person, { storage, db: resolvedDb }))
result.persons = Array.isArray(persons) && persons.length ? persons : [person]
const others = result.persons.filter(found => found !== person)
for(const owner of others)await run('本机销毁拦截登记（'+owner+'）',async()=>rememberDestroyedIntercept(owner,record,storage))
if (others.length)
result.memoryCopies = await run('跨助手记忆副本',
() => scrubMemoryCopiesForDestroyed(others, record, resolvedDb))
for (const owner of result.persons) {
const label = owner === person ? '' : '（' + owner + '）'
result.vector += await run('向量' + label, () => scrubVectorForDestroyed(owner, record, vectorStoreImpl))
result.midTermDays += await run('中期摘要' + label, async () => scrubMidTermForDestroyed(owner, record, storage))
result.profilesAndDreams += await run('画像/梦记' + label, () => scrubDreamAndProfiles(owner, record, resolvedDb))
result.deadState += await run('旧记忆状态' + label, () => scrubDeadMemoryState(owner, record, storage))

}
return result
}
