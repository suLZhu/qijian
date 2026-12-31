// 销毁传播：销毁一条记忆要清全部 core 副本、消息向量 snippet、梦记相关句；
// 指纹留 core 墓碑，旧备份/Latent 导入回来时拦截，永不复活。
import { vectorStore} from './vectorRecall.mjs'
import { readCoreState, saveCoreState, protectCoreSources } from './memoryCoreStore.mjs'
import { cleanupRecord, detachCoreConversationSource, scrubDestroyed, mergeTombstones, textMatchesDestroyedPrints, destroyedWindowHash } from './memoryCore.mjs'
import { dreamTransaction } from './dreamStore.mjs'
import {centralSet,centralAssertNoLeftover} from './centralWriteGate.mjs'
import {purgeChatPreviousGenerations} from './largeChatStore.mjs'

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
const bodySentences = [record?.content, record?.text, record?.currentState, record?.summary,
...(record?.chain || []).map(c => c?.text)]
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
const hashWindow = destroyedWindowHash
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
export const textMatchesFingerprints = textMatchesDestroyedPrints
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
centralAssertNoLeftover(storage, '销毁指纹写入')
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
centralSet(storage,key,encoded)
if(storage.getItem(key)!==encoded)throw Error('销毁指纹回读失败')
return prints.size
}
// Latent 读结果拦截：递归走结果结构，命中指纹的文本片段整段替换为
// 明示占位（不静默吞，模型和用户都看得出有内容被销毁拦截）。
// 拦截必须明示不静默：占位写清 Latent 服务器上仍有活副本、栖间无
// 删除工具、这段未带回，模型与用户都看得出发生了什么（旧实现占位
// 是空串，命中片段无声消失，与注释承诺相反）。
export const DESTROYED_INTERCEPT_NOTICE = '[已销毁内容拦截：这段已永久销毁，未带回]'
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

// 发现本机全部 core 归属（销毁要 scrub 所有人，群聊相通不能留副本）。
// 含 assistant-unknown 与已移除助手残留 core；损坏保留键不是归属。
export function discoverCorePersons(storage = defaultStorage()) {
  const people = new Set()
  try {
    for (let i = 0; i < (storage?.length || 0); i++) {
      const key = storage.key(i)
      if (!key?.startsWith('ai-home.memoryCore.')) continue
      const person = key.slice('ai-home.memoryCore.'.length)
      if (person && !person.endsWith('.corrupt-backup') && !person.endsWith('.corrupt-backup.prev'))
        people.add(person)
    }
  } catch { /* 枚举失败只 scrub 已知 person */ }
  return [...people]
}

// 销毁传播：全部 core 同文/同 legacyId 记录销毁 scrub + 墓碑指纹并入，
// 消息向量命中行删除，梦记相关句剔除。失败逐项汇总明示，不假装清完。
export async function propagateDestroy(person, record, { storage = defaultStorage(), people, vectorStoreImpl } = {}) {
  const failures = []
  const phrases = destroyedPhrases(record)
  const prints = destroyedFingerprints(record)
  // 调用方传的当前名单不作数全集：并入本机全扫，unknown/已移除
  // 助手的残留 core 同样 scrub+登记墓碑，不留副本复活。
  const targets = [...new Set([person, ...(people || []), ...discoverCorePersons(storage)].filter(Boolean))]
  for (const target of targets) {
    try {
      let state = readCoreState(target, storage)
      const hits = state.records.filter(row =>
        (record?.id && (row.id === record.id || row.legacyId === record.id)) ||
        (record?.text && row.text === record.text) ||
        textMatchesDestroyed(row.text, phrases))
      for (const hit of hits) state = cleanupRecord(state, hit.id, { destroy: true }).state
      // 墓碑指纹并入（导入/旧备份拦截用），不存原文；scrub 按
      // prints 清改述副本/便条/未解决/线索。
      if (prints.length) {
        state = { ...state, tombstones: mergeTombstones([...state.tombstones, { prints, at: new Date().toISOString() }]) }
      }
      saveCoreState(target, scrubDestroyed(state), storage)
      // Latent harvest 拦截指纹同步登记，云端活副本取回时先拦
      try { rememberDestroyedIntercept(target, record, storage) }
      catch (error) { failures.push(target + ' intercept: ' + (error instanceof Error ? error.message : String(error))) }
    } catch (error) { failures.push(target + ' core: ' + (error instanceof Error ? error.message : String(error))) }
    try {
      await dreamTransaction(target, ['dreamNotes'], (rows, tables) => {
        for (const note of rows.dreamNotes) {
          const monologue = scrubDestroyedSentences(note.monologue, phrases)
          const summary = scrubDestroyedSentences(note.summary, phrases)
          if (monologue !== note.monologue || summary !== note.summary) {
            if (monologue) tables.dreamNotes.put({ ...note, monologue, summary: summary || monologue.slice(0, 160) })
            else tables.dreamNotes.delete([note.workspaceId, note.userId, note.assistantId, note.personaVersion, note.id])
          }
        }
      })
    } catch (error) { failures.push(target + ' dream: ' + (error instanceof Error ? error.message : String(error))) }
  }
  try {
    const store = vectorStoreImpl || vectorStore()
    for (const target of targets) {
      try {
        const rows=await store.getAll(target)
        const keys=rows.filter(row=>textMatchesDestroyed(row.snippet||row.text||'',phrases)).map(row=>row.key)
        if(keys.length)await store.deleteKeys(keys)
      }catch(error){failures.push(target+' vector: '+(error instanceof Error?error.message:String(error)))}
    }
  } catch (error) { failures.push('vector: ' + (error instanceof Error ? error.message : String(error))) }
  // 销毁覆盖残余整份副本：聊天专库双代旧槽 + legacyBackup/
  // recoveryBackup，含已销毁内容的旧代不留。
  try { await purgeChatPreviousGenerations() }
  catch (error) { failures.push('chat-copies: ' + (error instanceof Error ? error.message : String(error))) }
  return { failures, persons: targets }
}

// 与删除会话调用同一权威 core 写入/回读；不走已经退役的
// /api/memory/source。只删指向该会话的原文证据和 message 向量，
// 与销毁独立记忆严格区分。仅在用户确认真删时调用。
export async function detachConversationSource(person,sessionId,{storage=defaultStorage(),people,vectorStoreImpl,sourceConversations=[]}={}){
  if(!person||!sessionId)throw Error('删除原话来源缺少会话标识')
  centralAssertNoLeftover(storage,'删除原话来源')
  const targets=[...new Set([person,...(people||[]),...discoverCorePersons(storage)].filter(Boolean))]
  const vectors=vectorStoreImpl||vectorStore()
  const at=Date.now(), changed=[]
  // 异步向量读取期间可能有新记忆入库。先收集向量键，再在同步写入前读最新 core。
  const keys=[]
  for(const target of targets){
    const rows=await vectors.getAll(target)
    for(const row of rows)if(row.kind==='message'&&row.sessionId===sessionId)keys.push(row.key)
  }
  for(const target of targets){const plan=detachCoreConversationSource(protectCoreSources(target,readCoreState(target,storage),sourceConversations,storage),sessionId,{at});if(plan.changed){saveCoreState(target,plan.state,storage);changed.push(target)}}
  if(keys.length)await vectors.deleteKeys([...new Set(keys)])
  return {changed,removedVectors:new Set(keys).size}
}
