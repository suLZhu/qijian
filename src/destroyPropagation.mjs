// 销毁传播：销毁一条记忆不只删 items 行。同一事实的副本散在向量
// snippet、中期摘要、画像、梦记、旧 memory/memoryEntries 死状态里，
// 都要清；Latent 私池是活副本且无删除工具——本地存内容哈希指纹，
// Latent 读结果回来时拦截命中片段，明示用户那份还在服务器上。
import { readMidTermState, writeMidTermState} from './midTermMemory.mjs'
import { readHeavyLocal, writeHeavyLocal, readLocalStateSync} from './idbStateStore.mjs'
import { vectorStore} from './vectorRecall.mjs'
import { warmupLocalMemory} from './memoryDatabase.mjs'
import { MEMORY_SCOPE, memoryScope} from './memorySchema.mjs'

export const DESTROYED_INTERCEPT_KEY = 'ai-home.destroyedIntercept.v1.'

const normalize = text => String(text || '').normalize('NFKC').toLowerCase().replace(/\s+/gu, '')
// 特征短语：标题 + 正文逐句（≥6 字）+ 关键词。太短的短语不单独匹配，
// 免得销毁一条顺手删掉无关内容里常见的词。
export function destroyedPhrases(record) {
const phrases = new Set()
const add = text => {
const value = String(text || '').trim()
if (normalize(value).length >= 6) phrases.add(value)
}
add(record?.title)
for (const sentence of String(record?.content || '').split(/[。！？；;\n]+/u)) add(sentence)
for (const keyword of String(record?.keywords || '').split(/[,，、\s]+/u)) add(keyword)
return [...phrases]
}
export function textMatchesDestroyed(text, phrases) {
const haystack = normalize(text)
if (!haystack) return false
return (phrases || []).some(phrase => {
const needle = normalize(phrase)
if (needle.length < 6) return false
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
// 归一化文本的 10 字滑窗哈希；Latent 结果同样滑窗，命中任一即拦截
// 该片段。哈希用 FNV-1a 32 位双路（正/反序）降低误撞。
function hashWindow(text) {
let a = 2166136261, b = 2166136261
for (let i = 0; i < text.length; i++) {
a = Math.imul(a ^ text.charCodeAt(i), 16777619) >>> 0
b = Math.imul(b ^ text.charCodeAt(text.length - 1 - i), 16777619) >>> 0
}
return a.toString(36) + '.' + b.toString(36)
}
export function destroyedFingerprints(record) {
const prints = new Set()
for (const phrase of destroyedPhrases(record)) {
const text = normalize(phrase)
if (text.length < 10) { prints.add(hashWindow(text)); continue}
for (let i = 0; i + 10 <= text.length; i++) prints.add(hashWindow(text.slice(i, i + 10)))
}
return [...prints].slice(0, 4000)
}
export function textMatchesFingerprints(text, fingerprints) {
if (!fingerprints?.size) return false
const normalized = normalize(text)
if (normalized.length < 6) return false
if (normalized.length < 10) return fingerprints.has(hashWindow(normalized))
for (let i = 0; i + 10 <= normalized.length; i++)
if (fingerprints.has(hashWindow(normalized.slice(i, i + 10)))) return true
return false
}
function defaultStorage() { try { return globalThis.localStorage} catch { return null}}
export function readDestroyedIntercept(person, storage = defaultStorage()) {
try {
const rows = JSON.parse(storage?.getItem(DESTROYED_INTERCEPT_KEY + encodeURIComponent(person || '')) || '[]')
return new Set(Array.isArray(rows)? rows.filter(row => typeof row === 'string'): [])
} catch { return new Set()}
}
export function rememberDestroyedIntercept(person, record, storage = defaultStorage()) {
const prints = readDestroyedIntercept(person, storage)
for (const print of destroyedFingerprints(record)) prints.add(print)
try {
storage?.setItem(DESTROYED_INTERCEPT_KEY + encodeURIComponent(person || ''),
JSON.stringify([...prints].slice(-20000)))
} catch { /* 写不进时本次销毁仍生效，拦截指纹下次销毁再补 */}
return prints.size
}
// Latent 读结果拦截：递归走结果结构，命中指纹的文本片段整段替换为
// 明示占位（不静默吞，模型和用户都看得出有内容被销毁拦截）。
export const DESTROYED_INTERCEPT_NOTICE = ''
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
// 旧 memory/memoryEntries 死状态（镜像键 + 快照字段）：删该 id 条目、
// 含特征短语的文本行。快照只改内存缓存对应字段并经镜像写回由调用方
// 下一次保存落盘——这里直接改镜像键，启动水合以镜像为准。
export async function scrubDeadMemoryState(person, record, storage = defaultStorage()) {
const phrases = destroyedPhrases(record)
let changed = 0
const scrubEntries = entries => (Array.isArray(entries)? entries: []).filter(entry => {
if (entry?.id === record.id) { changed++; return false}
const text = typeof entry === 'string'? entry: [entry?.title, entry?.content, entry?.text].filter(Boolean).join('\n')
if (text && textMatchesDestroyed(text, phrases)) { changed++; return false}
return true
})
const entriesMap = parseMap(readHeavyLocal('ai-home.memoryEntries', storage))
if (entriesMap && Array.isArray(entriesMap[person])) {
const before = entriesMap[person].length
entriesMap[person] = scrubEntries(entriesMap[person])
if (entriesMap[person].length!== before)
await writeHeavyLocal('ai-home.memoryEntries', JSON.stringify(entriesMap), storage).catch(() => {})
}
const memoryMap = parseMap(readHeavyLocal('ai-home.memory', storage))
if (memoryMap && typeof memoryMap[person] === 'string' && textMatchesDestroyed(memoryMap[person], phrases)) {
memoryMap[person] = scrubDestroyedSentences(memoryMap[person], phrases)
changed++
await writeHeavyLocal('ai-home.memory', JSON.stringify(memoryMap), storage).catch(() => {})
}
// 快照字段同改：直接改缓存对象，下一次快照保存落盘；镜像已改，
// 启动 stripMirroredHeavyFields 也不会拿旧快照盖回。
const snapshot = storage === globalThis.localStorage? readLocalStateSync(storage): null
if (snapshot) {
if (Array.isArray(snapshot.memoryEntries?.[person]))
snapshot.memoryEntries[person] = scrubEntries(snapshot.memoryEntries[person])
if (typeof snapshot.memory?.[person] === 'string' && textMatchesDestroyed(snapshot.memory[person], phrases))
snapshot.memory[person] = scrubDestroyedSentences(snapshot.memory[person], phrases)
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
const rows = await store.getAll(person).catch(() => [])
const keys = rows.filter(row => row.refId === record.id
|| (row.kind === 'memory' && textMatchesDestroyed(row.snippet || row.title || '', phrases)))
.map(row => row.key)
if (keys.length) await store.deleteKeys(keys)
return keys.length
}

// 销毁后传播总入口：逐项尽力、失败明示不静默。Latent 无删除工具，
// 只登记拦截指纹并在结果里明示活副本。
export async function propagateDestroy(person, record, { storage = defaultStorage(), db, vectorStoreImpl} = {}) {
const result = { vector: 0, midTermDays: 0, profilesAndDreams: 0, deadState: 0, latentLiveCopy: true, failures: []}
const run = async (label, task) => {
try { return await task()} catch (error) {
result.failures.push(label + '：' + String(error?.message || error))
return 0
}
}
result.vector = await run('向量', () => scrubVectorForDestroyed(person, record, vectorStoreImpl))
result.midTermDays = await run('中期摘要', async () => scrubMidTermForDestroyed(person, record, storage))
result.profilesAndDreams = await run('画像/梦记', () => scrubDreamAndProfiles(person, record, db))
result.deadState = await run('旧记忆状态', () => scrubDeadMemoryState(person, record, storage))
await run('Latent 拦截登记', async () => rememberDestroyedIntercept(person, record, storage))
return result
}
