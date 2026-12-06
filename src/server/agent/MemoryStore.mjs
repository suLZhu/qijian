// Memory governance store (DuduLove-style light lifecycle):
//
//   candidate --confirm--> active --archive--> archived
//       |                     |
//       +----reject-----------+--> rejected (tombstone: the row is kept
//                                forever so the same content can never be
//                                silently re-proposed or re-injected)
//
// Auto-extraction (the model calling the memory_add tool) only ever lands in
// `candidate`; a memory becomes injectable exclusively through a user
// confirmation. Rejection never deletes the row — the tombstone doubles as an
// audit trail and as the duplicate detector for future proposals.
//
// The Recall Ledger (recall_ledger) records which memories were injected into
// which conversation and when. A recall for the same conversation inside the
// short window never returns the same memory twice — no matter how often the
// user keeps talking about the same topic.
//
// Search stays on FTS5 (trigram, same tokenizer as conversation_recall) with
// an instr()-based clause for Chinese substrings; only `active` records are
// indexed, so candidates and tombstones can never leak into a prompt.
import { randomUUID } from 'node:crypto'
import { encodeVector } from './memoryVectors.mjs'
import { INTIMATE_MEMORY_LEVEL, isPrivateMemory, memoryPrivacyLevel } from '../../memoryPrivacy.mjs'
import { normalizeMemoryAutoRules, planMemoryMaintenance } from '../../memoryAutoRules.mjs'

export const MEMORY_LIFECYCLES = ['candidate', 'active', 'archived', 'rejected']
export const MEMORY_SCOPES = ['world', 'private', 'ops']
// Short-term re-injection window: a memory recalled for this conversation in
// the last 30 minutes is skipped.
export const RECALL_WINDOW_MS = 30 * 60 * 1000

const ALLOWED_TRANSITIONS = {
  candidate: ['active', 'rejected'],
  active: ['archived', 'rejected'],
  archived: ['active'],
  // Tombstones can be explicitly restored, but never silently.
  rejected: ['active'],
}

export function initMemoryStore(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS memory_records (
      id TEXT PRIMARY KEY,
      person TEXT NOT NULL,
      scope TEXT NOT NULL DEFAULT 'private',
      lifecycle TEXT NOT NULL DEFAULT 'candidate',
      title TEXT NOT NULL,
      content TEXT NOT NULL,
      keywords TEXT NOT NULL DEFAULT '',
      category TEXT NOT NULL DEFAULT '其他',
      source_conversation_id TEXT,
      source_run_id TEXT,
      source_message_ids TEXT NOT NULL DEFAULT '[]',
      created_by TEXT NOT NULL DEFAULT 'model',
      recall_count INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS memory_records_person_idx ON memory_records(person, lifecycle, updated_at);
    CREATE TABLE IF NOT EXISTS recall_ledger (
      id TEXT PRIMARY KEY,
      person TEXT NOT NULL,
      conversation_id TEXT NOT NULL,
      memory_id TEXT NOT NULL,
      run_id TEXT,
      injected_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS recall_ledger_conv_idx ON recall_ledger(conversation_id, memory_id, injected_at);
    CREATE VIRTUAL TABLE IF NOT EXISTS memory_records_fts USING fts5(
      memory_id UNINDEXED, person UNINDEXED, title, content, keywords,
      tokenize='trigram'
    );
  `)
  // 记忆增强列：事件发生时间、向量与向量模型（旧库自动补齐，幂等）
  const columns = db.prepare('PRAGMA table_info(memory_records)').all().map(row => row.name)
  if (!columns.includes('occurred_at')) db.exec("ALTER TABLE memory_records ADD COLUMN occurred_at TEXT NOT NULL DEFAULT ''")
  if (!columns.includes('revision_history')) db.exec("ALTER TABLE memory_records ADD COLUMN revision_history TEXT NOT NULL DEFAULT '[]'")
  if (!columns.includes('privacy_level')) db.exec("ALTER TABLE memory_records ADD COLUMN privacy_level TEXT NOT NULL DEFAULT ''")
  if (!columns.includes('embedding')) db.exec('ALTER TABLE memory_records ADD COLUMN embedding BLOB')
  if (!columns.includes('embed_model')) db.exec("ALTER TABLE memory_records ADD COLUMN embed_model TEXT NOT NULL DEFAULT ''")
  // 自动整理按 run 归属：整理完成后只把这一轮产生的候选转正，绝不误伤聊天里同时提议的记忆。
  if (!columns.includes('source_run_id')) db.exec('ALTER TABLE memory_records ADD COLUMN source_run_id TEXT')
}

function normalizeHistory(value){
  if(!Array.isArray(value))return []
  return value.flatMap(item=>{
    if(!item||typeof item!=='object'||!Number.isFinite(Date.parse(item.changedAt))||!item.state||typeof item.state!=='object')return []
    const {state}=item
    return [{changedAt:new Date(item.changedAt).toISOString(),reason:String(item.reason||'edit').slice(0,40),state:{
      ...(typeof state.title==='string'?{title:state.title.slice(0,160)}:{}),
      ...(typeof state.summary==='string'?{summary:state.summary.slice(0,4000)}:{}),
      ...(typeof state.content==='string'?{content:state.content.slice(0,4000)}:{}),
      ...(typeof state.keywords==='string'?{keywords:state.keywords.slice(0,500)}:{}),
      ...(memoryPrivacyLevel(state)?{privacyLevel:memoryPrivacyLevel(state)}:{}),
      ...(typeof state.category==='string'?{category:state.category.slice(0,40)}:{}),
      ...(MEMORY_LIFECYCLES.includes(state.lifecycle)?{lifecycle:state.lifecycle}:{}),
    }}]
  })
}
function decodeHistory(text){
  try{return normalizeHistory(JSON.parse(text||'[]'))}catch{return []}
}

export function mapRecord(row) {
  if (!row) return null
  let sourceMessageIds = []
  try { sourceMessageIds = JSON.parse(row.source_message_ids || '[]') } catch { sourceMessageIds = [] }
  const history=decodeHistory(row.revision_history)
  const privacyLevel=memoryPrivacyLevel({privacy_level:row.privacy_level,category:row.category,history})
  return {
    ...(history.length?{history}:{}),
    ...(privacyLevel?{privacyLevel}:{}),
    id: row.id,
    person: row.person,
    scope: row.scope,
    lifecycle: row.lifecycle,
    title: row.title,
    content: row.content,
    keywords: row.keywords,
    category: row.category,
    occurredAt: row.occurred_at || '',
    embedModel: row.embed_model || '',
    hasEmbedding: !!row.embedding,
    sourceConversationId: row.source_conversation_id || '',
    sourceRunId: row.source_run_id || '',
    sourceMessageIds: Array.isArray(sourceMessageIds) ? sourceMessageIds : [],
    createdBy: row.created_by,
    recallCount: row.recall_count,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }
}

// Keep the FTS mirror in sync: only `active` records are searchable. Every
// lifecycle flip goes through this helper so the index can never drift.
function reindex(db, record) {
  db.prepare('DELETE FROM memory_records_fts WHERE memory_id=?').run(record.id)
  if (record.lifecycle === 'active' && !isPrivateMemory(record)) {
    db.prepare('INSERT INTO memory_records_fts (memory_id,person,title,content,keywords) VALUES (?,?,?,?,?)')
      .run(record.id, record.person, record.title, record.content, record.keywords)
  }
}

/** 备份恢复：按原 id / 生命周期 / 时间戳写回；同 id 覆盖，不会重复。 */
export function importMemoryRecords(db, person, records) {
  const list = Array.isArray(records) ? records.slice(0, 1000) : []
  const now = new Date().toISOString()
  const upsert = db.prepare(`INSERT INTO memory_records
    (id,person,scope,lifecycle,title,content,keywords,category,source_conversation_id,source_run_id,source_message_ids,created_by,recall_count,created_at,updated_at,occurred_at,privacy_level)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
    ON CONFLICT(id) DO UPDATE SET person=excluded.person, scope=excluded.scope, lifecycle=excluded.lifecycle,
      title=excluded.title, content=excluded.content, keywords=excluded.keywords, category=excluded.category,
      source_conversation_id=excluded.source_conversation_id, source_run_id=excluded.source_run_id,
      source_message_ids=excluded.source_message_ids, created_by=excluded.created_by, recall_count=excluded.recall_count,
      created_at=excluded.created_at, updated_at=excluded.updated_at, occurred_at=excluded.occurred_at, privacy_level=excluded.privacy_level`)
  const existingOwner = db.prepare('SELECT person,privacy_level,category,revision_history FROM memory_records WHERE id=?')
  const setVector = db.prepare('UPDATE memory_records SET embedding=?, embed_model=? WHERE id=?')
  const validDate = (value, fallback) => {
    const text = String(value || '')
    return Number.isFinite(Date.parse(text)) ? new Date(text).toISOString() : fallback
  }
  let imported = 0
  db.exec('SAVEPOINT memory_import')
  try {
    for (const raw of list) {
      if (!raw || typeof raw !== 'object') continue
      const title = String(raw.title || '').trim().slice(0, 120)
      const content = String(raw.content || '').trim().slice(0, 4000)
      if (!title || !content) continue
      const id = String(raw.id || '').trim().slice(0, 80) || crypto.randomUUID()
      const owner = existingOwner.get(id)
      if (owner && owner.person !== person) throw new Error('记忆编号属于其他助手，不能覆盖')
      if (raw.embedding !== undefined && raw.embedding !== null && (!Array.isArray(raw.embedding) || !raw.embedding.length || raw.embedding.length > 4096 || !raw.embedding.every(Number.isFinite))) throw new Error('记忆向量格式无效')
      const scope = MEMORY_SCOPES.includes(raw.scope) ? raw.scope : 'private'
      const lifecycle = MEMORY_LIFECYCLES.includes(raw.lifecycle) ? raw.lifecycle : 'candidate'
      const keywords = String(raw.keywords || '').trim().slice(0, 500)
      const category = String(raw.category || '其他').trim().slice(0, 40)
      const sourceMessageIds = JSON.stringify(Array.isArray(raw.sourceMessageIds) ? raw.sourceMessageIds.slice(0, 50) : [])
      const createdBy = ['model', 'user', 'system'].includes(raw.createdBy) ? raw.createdBy : 'user'
      const recallCount = Number.isFinite(Number(raw.recallCount)) ? Math.max(0, Math.floor(Number(raw.recallCount))) : 0
      const createdAt = validDate(raw.createdAt, now)
      const updatedAt = validDate(raw.updatedAt, createdAt)
      const occurredAt = /^\d{4}-\d{2}-\d{2}/.test(String(raw.occurredAt || '')) ? String(raw.occurredAt).slice(0, 10) : ''
      const oldPrivacy=owner&&memoryPrivacyLevel({privacy_level:owner.privacy_level,category:owner.category,history:decodeHistory(owner.revision_history)})
      const privacyLevel=oldPrivacy===INTIMATE_MEMORY_LEVEL ? oldPrivacy : memoryPrivacyLevel(raw) || oldPrivacy || ''
      upsert.run(id, person, scope, lifecycle, title, content, keywords, category,
        String(raw.sourceConversationId || '').slice(0, 120), String(raw.sourceRunId || '').slice(0, 160),
        sourceMessageIds, createdBy, recallCount, createdAt, updatedAt, occurredAt, privacyLevel)
      if (Array.isArray(raw.history)) db.prepare('UPDATE memory_records SET revision_history=? WHERE id=? AND person=?').run(JSON.stringify(normalizeHistory(raw.history)),id,person)
      if (Array.isArray(raw.embedding)) setVector.run(encodeVector(raw.embedding), String(raw.embedModel || '').slice(0, 160), id)
      reindex(db, { id, person, lifecycle, title, content, keywords, privacyLevel })
      imported++
    }
    db.exec('RELEASE memory_import')
  } catch (error) {
    db.exec('ROLLBACK TO memory_import; RELEASE memory_import')
    throw error
  }
  return { imported }
}

// MemoryProvider contract (what any backend must implement):
//   propose(input)                        -> { record, duplicate } — lands as candidate
//   transition(id, lifecycle)             -> record               — validated state machine
//   confirm(id) / reject(id) / archive(id)-> record               — sugar over transition
//   get(id) / list({person, lifecycle, limit}) -> record | record[]
//   search({person, query, limit, conversationId, runId}) -> record[]
//                                            — active only, ledger-aware, records injections
//   recordRecall({person, conversationId, memoryId, runId}) -> void
// SQLiteMemoryProvider is the reference implementation; a future remote or
// vector backend only needs to satisfy the same surface.
export function SQLiteMemoryProvider(db) {
  function get(id) {
    return mapRecord(db.prepare('SELECT * FROM memory_records WHERE id=?').get(String(id || '')))
  }

  function list({ person, lifecycle = '', limit = 50, offset = 0 } = {}) {
    const capped = Math.min(1000, Math.max(1, Number(limit) || 50))
    const skipped = Math.min(1000000, Math.max(0, Math.trunc(Number(offset) || 0)))
    if (lifecycle) {
      if (!MEMORY_LIFECYCLES.includes(lifecycle)) throw Object.assign(new Error('记忆状态无效'), { status: 400 })
      return db.prepare('SELECT * FROM memory_records WHERE person=? AND lifecycle=? ORDER BY updated_at DESC, id DESC LIMIT ? OFFSET ?')
        .all(person, lifecycle, capped, skipped).map(mapRecord)
    }
    return db.prepare('SELECT * FROM memory_records WHERE person=? ORDER BY updated_at DESC, id DESC LIMIT ? OFFSET ?')
      .all(person, capped, skipped).map(mapRecord)
  }

  function transition(id, next) {
    if (!MEMORY_LIFECYCLES.includes(next)) throw Object.assign(new Error('记忆状态无效'), { status: 400 })
    const row = db.prepare('SELECT * FROM memory_records WHERE id=?').get(String(id || ''))
    if (!row) throw Object.assign(new Error('记忆不存在'), { status: 404 })
    if (row.lifecycle === next) return mapRecord(row)
    if (!ALLOWED_TRANSITIONS[row.lifecycle].includes(next)) {
      throw Object.assign(new Error(`记忆不能从 ${row.lifecycle} 变为 ${next}`), { status: 409 })
    }
    const now = new Date().toISOString()
    db.prepare('UPDATE memory_records SET lifecycle=?, updated_at=? WHERE id=?').run(next, now, row.id)
    const updated = mapRecord(db.prepare('SELECT * FROM memory_records WHERE id=?').get(row.id))
    reindex(db, updated)
    return updated
  }

  function edit(id,person,patch){
    const row=db.prepare('SELECT * FROM memory_records WHERE id=? AND person=?').get(String(id||''),String(person||''))
    if(!row)throw Object.assign(new Error('记忆不存在'),{status:404})
    const limits={title:160,content:4000,keywords:500,category:40}
    const next={}
    for(const [key,limit] of Object.entries(limits)){
      if(!Object.hasOwn(patch,key)){next[key]=row[key];continue}
      if(typeof patch[key]!=='string'||(key!=='keywords'&&!patch[key].trim()))throw Object.assign(new Error('记忆内容无效'),{status:400})
      next[key]=patch[key].trim().slice(0,limit)
    }
    const previous=mapRecord(row)
    const privacyLevel=isPrivateMemory(previous)?INTIMATE_MEMORY_LEVEL:memoryPrivacyLevel(patch)||previous.privacyLevel||''
    if(Object.keys(limits).every(key=>next[key]===row[key])&&privacyLevel===(row.privacy_level||''))return previous
    const updatedAt=new Date().toISOString()
    const history=normalizeHistory([...decodeHistory(row.revision_history),{
      changedAt:updatedAt,reason:'edit',state:{title:row.title,summary:row.content,content:row.content,keywords:row.keywords,category:row.category,lifecycle:row.lifecycle,privacyLevel:previous.privacyLevel},
    }])
    db.exec('SAVEPOINT memory_edit')
    try{
      const resetVector=privacyLevel===INTIMATE_MEMORY_LEVEL||next.title!==row.title||next.content!==row.content||next.keywords!==row.keywords
      db.prepare('UPDATE memory_records SET title=?,content=?,keywords=?,category=?,updated_at=?,revision_history=?,embedding=?,embed_model=?,privacy_level=? WHERE id=? AND person=?')
        .run(next.title,next.content,next.keywords,next.category,updatedAt,JSON.stringify(history),resetVector?null:row.embedding,resetVector?'':row.embed_model,privacyLevel,id,person)
      const updated=get(id)
      reindex(db,updated)
      db.exec('RELEASE memory_edit')
      return updated
    }catch(error){
      db.exec('ROLLBACK TO memory_edit; RELEASE memory_edit')
      throw error
    }
  }

  function propose(input) {
    const person = String(input.person || '')
    const title = String(input.title || '').trim().slice(0, 120)
    const content = String(input.content || '').trim().slice(0, 4000)
    if (!title || !content) throw Object.assign(new Error('记忆标题与内容都不能为空'), { status: 400 })
    const scope = MEMORY_SCOPES.includes(input.scope) ? input.scope : 'private'
    const keywords = String(input.keywords || '').trim().slice(0, 500)
    const category = String(input.category || '其他').trim().slice(0, 40)
    const sourceConversationId = typeof input.sourceConversationId === 'string' ? input.sourceConversationId.slice(0, 120) : ''
    const sourceRunId = typeof input.sourceRunId === 'string' ? input.sourceRunId.slice(0, 120) : ''
    const sourceMessageIds = (Array.isArray(input.sourceMessageIds) ? input.sourceMessageIds : [])
      .filter(x => typeof x === 'string').slice(0, 20).map(x => x.slice(0, 120))
    const createdBy = ['model', 'user', 'system'].includes(input.createdBy) ? input.createdBy : 'model'
    // 事件发生时间：优先用显式传入的日期，否则记创建时间（便于「前几天那件事」类检索）。
    const occurredAt = /^\d{4}-\d{2}-\d{2}/.test(String(input.occurredAt || ''))
      ? String(input.occurredAt).slice(0, 10)
      : new Date().toISOString().slice(0, 10)

    // Tombstone-aware dedupe: identical content for the same person is never
    // stored twice — a rejected proposal stays rejected, an active one stays.
    const existing = db.prepare('SELECT * FROM memory_records WHERE person=? AND content=? LIMIT 1').get(person, content)
    if (existing) {
      const record=mapRecord(existing)
      if(isPrivateMemory(input)&&!isPrivateMemory(record))return {record:edit(record.id,person,{privacyLevel:INTIMATE_MEMORY_LEVEL}),duplicate:true}
      return {record,duplicate:true}
    }

    // A user-created record skips the queue: the user *is* the confirmation.
    const lifecycle = createdBy === 'user' ? 'active' : 'candidate'
    const id = randomUUID()
    const now = new Date().toISOString()
    db.prepare(`INSERT INTO memory_records (id,person,scope,lifecycle,title,content,keywords,category,
      source_conversation_id,source_run_id,source_message_ids,created_by,recall_count,created_at,updated_at,occurred_at,privacy_level)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,0,?,?,?,?)`)
      .run(id, person, scope, lifecycle, title, content, keywords, category,
        sourceConversationId || null, sourceRunId || null, JSON.stringify(sourceMessageIds), createdBy, now, now, occurredAt, memoryPrivacyLevel(input)||'')
    const record = get(id)
    reindex(db, record)
    return { record, duplicate: false }
  }

  // 自动整理专用：只把这一个 run 产出的候选转正（用于「整理后自动生效」）。
  function confirmRun(runId, evidenceFor) {
    if (!runId || typeof evidenceFor!=='function') return 0
    const rows = db.prepare("SELECT * FROM memory_records WHERE source_run_id=? AND lifecycle='candidate'").all(String(runId))
    const setSource=db.prepare('UPDATE memory_records SET source_conversation_id=?, source_message_ids=? WHERE id=?')
    let count=0
    for (const row of rows){
      const source=evidenceFor(mapRecord(row))
      if(!source)continue
      if(source.conversationId)setSource.run(source.conversationId,JSON.stringify(source.id?[source.id]:[]),row.id)
      transition(row.id, 'active')
      count++
    }
    return count
  }

  function recordRecall({ person, conversationId, memoryId, runId }) {
    if (!conversationId) return
    db.prepare('INSERT INTO recall_ledger (id,person,conversation_id,memory_id,run_id,injected_at) VALUES (?,?,?,?,?,?)')
      .run(randomUUID(), person, String(conversationId).slice(0, 120), memoryId, runId || null, new Date().toISOString())
    db.prepare('UPDATE memory_records SET recall_count=recall_count+1 WHERE id=?').run(memoryId)
  }

  function search({ person, query, limit = 5, conversationId = '', runId = null }) {
    const words = String(query || '').trim().slice(0, 160).split(/[\s，。！？、,.!?；;：:（）()]+/).filter(x => x.length >= 2).slice(0, 8)
    if (!words.length) return []
    // Same substring strategy as conversation_recall: trigram segments for long
    // Chinese words, raw terms otherwise; parameters prevent query injection.
    const terms = [...new Set(words.flatMap(w => {
      if (!/[㐀-鿿]/u.test(w) || w.length <= 4) return [w.slice(0, 50)]
      const segments = []
      for (let i = 0; i + 3 <= w.length && segments.length < 12; i += 2) segments.push(w.slice(i, i + 3))
      return segments
    }))].slice(0, 20)
    const clauses = terms.map(() => 'instr(t.title || char(10) || t.content || char(10) || t.keywords, ?) > 0').join(' OR ')
    const rows = db.prepare(`SELECT t.memory_id, substr(r.title,1,120) AS title, substr(r.content,1,700) AS content,
        r.category, r.privacy_level, r.revision_history, r.source_conversation_id AS sourceConversationId, r.recall_count AS recallCount
      FROM memory_records_fts t JOIN memory_records r ON r.id = t.memory_id
      WHERE t.person=? AND r.lifecycle='active' AND r.privacy_level!='L3_intimate' AND (${clauses})
      ORDER BY r.updated_at DESC LIMIT ?`).all(person, ...terms, Math.min(30, Math.max(1, limit * 6)))

    let hits = rows.filter(r=>!isPrivateMemory({...r,history:decodeHistory(r.revision_history)})).map(r => ({
      id: r.memory_id, title: r.title, content: r.content, category: r.category,
      sourceConversationId: r.sourceConversationId || '', recallCount: r.recallCount,
      score: terms.reduce((n, t) => n + ((r.title + r.content).includes(t) ? 1 : 0), 0),
    })).sort((a, b) => b.score - a.score).slice(0, limit)

    // Recall Ledger: inside one conversation, a memory injected within the
    // short window is not offered again.
    if (conversationId) {
      const cutoff = new Date(Date.now() - RECALL_WINDOW_MS).toISOString()
      const seen = new Set(db.prepare('SELECT memory_id FROM recall_ledger WHERE conversation_id=? AND injected_at>?')
        .all(String(conversationId).slice(0, 120), cutoff).map(r => r.memory_id))
      hits = hits.filter(h => !seen.has(h.id))
    }
    for (const hit of hits) recordRecall({ person, conversationId, memoryId: hit.id, runId })
    return hits
  }

  function maintain(person, config, now = Date.now()) {
    const rules = normalizeMemoryAutoRules(config)
    if (!rules.autoMerge && !rules.archiveAfterDays) return { merged:0, archived:0 }
    const rows = db.prepare(`SELECT r.*, h.last_recalled_at FROM memory_records r
      LEFT JOIN (SELECT memory_id,MAX(injected_at) AS last_recalled_at FROM recall_ledger WHERE person=? GROUP BY memory_id) h ON h.memory_id=r.id
      WHERE r.person=? AND r.lifecycle='active'`).all(person,person)
      .map(row=>({...mapRecord(row),lastRecalledAt:row.last_recalled_at}))
    const plan = planMemoryMaintenance(rows,person,rules,now)
    // This legacy store has no revision/evidence relation table. Keep the
    // full duplicate row and its source metadata under archived, not deleted.
    db.exec('SAVEPOINT memory_auto_maintenance')
    try {
      for (const {sourceId} of plan.merge) transition(sourceId,'archived')
      for (const id of plan.archive) transition(id,'archived')
      db.exec('RELEASE memory_auto_maintenance')
    } catch (error) {
      db.exec('ROLLBACK TO memory_auto_maintenance; RELEASE memory_auto_maintenance')
      throw error
    }
    return {merged:plan.merge.length, archived:plan.archive.length}
  }

  return { get, list, edit, transition, maintain, confirm: id => transition(id, 'active'), reject: id => transition(id, 'rejected'), archive: id => transition(id, 'archived'), propose, search, recordRecall, confirmRun }
}
