import {isPrivateMemory} from './memoryPrivacy.mjs'

// Original conversation recall index. It stores text only, never attachment bytes or keys.
// Each assistant has a strict person partition. Indexed rows mirror /api/state snapshots.
export function initMemoryIndex(db) {
  db.exec(`CREATE VIRTUAL TABLE IF NOT EXISTS conversation_recall USING fts5(
    person UNINDEXED, conversation_id UNINDEXED, title UNINDEXED,
    message_index UNINDEXED, role UNINDEXED, content,
    tokenize='trigram'
  )`)
  db.exec('CREATE TABLE IF NOT EXISTS conversation_recall_meta (id INTEGER PRIMARY KEY CHECK(id=1), privacy_version INTEGER NOT NULL)')
  if (!db.prepare('SELECT privacy_version FROM conversation_recall_meta WHERE id=1').get()?.privacy_version) {
    const saved = db.prepare('SELECT payload FROM app_state WHERE id=1').get()
    try {
      rebuildMemoryIndex(db, saved ? JSON.parse(saved.payload) : {})
      db.prepare('INSERT OR REPLACE INTO conversation_recall_meta VALUES (1,1)').run()
    } catch (error) {
      // On an unusable snapshot do not keep an index of potentially private rows.
      db.exec('DELETE FROM conversation_recall')
      console.warn('[recall] initial indexing skipped:', error.message)
    }
  }
}

export function rebuildMemoryIndex(db, state) {
  const insert = db.prepare('INSERT INTO conversation_recall (person,conversation_id,title,message_index,role,content) VALUES (?,?,?,?,?,?)')
  db.prepare('DELETE FROM conversation_recall').run()
  // v3 snapshots key conversations by assistantId; legacy Chinese keys are
  // mapped once so old exports still index under the stable id.
  const toId = (k) => ({ '晏未晞': 'assistant-yanweixi', '言朔': 'assistant-yanshuo' }[k] || k)
  const people = [...new Set(Object.keys(state?.conversations || {}).map(toId))]
  for (const person of people) {
    const sourceKey = Object.keys(state?.conversations || {}).find(k => toId(k) === person) || person
    const conversations = Array.isArray(state?.conversations?.[sourceKey]) ? state.conversations[sourceKey] : []
    for (const conversation of conversations) {
      if (isPrivateMemory(conversation) || typeof conversation?.id !== 'string' || !Array.isArray(conversation.messages)) continue
      const title = conversation.messages.some(isPrivateMemory) ? '历史会话' : String(conversation.title || '未命名会话').slice(0, 120)
      for (const [index, message] of conversation.messages.entries()) {
        if (message?.nonFactual || isPrivateMemory(message) || !['user','assistant'].includes(message?.role)) continue
        const content = typeof message.content === 'string' ? message.content.trim() : ''
        if (content.length < 2) continue
        insert.run(person, conversation.id.slice(0, 120), title, index, message.role, content)
      }
    }
  }
}

export function searchMemoryIndex(db, { person, query, exclude = '', limit = 5 }) {
  if (!/^assistant-[a-zA-Z0-9-]{4,}$/.test(String(person))) throw new Error('invalid person')
  const words = String(query).trim().slice(0, 160).split(/[\s，。！？、,.!?；;：:（）()]+/).filter(x => x.length >= 2).slice(0, 8)
  if (!words.length) return []
  // trigram FTS5 accelerates substring matching of 3+ chars, including Chinese.
  // Two-character queries use a bounded LIKE scan. Parameters prevent query injection.
  const terms = [...new Set(words.flatMap(w => {
    if (!/[\u3400-\u9fff]/u.test(w) || w.length <= 4) return [w.slice(0,50)]
    const segments = []
    for (let i = 0; i + 3 <= w.length && segments.length < 12; i += 2) segments.push(w.slice(i,i+3))
    return segments
  }))].slice(0, 20)
  const clauses = terms.map(() => 'instr(content, ?) > 0').join(' OR ')
  const rows = db.prepare(`SELECT conversation_id AS conversationId,title,message_index AS messageIndex,role,content FROM conversation_recall WHERE person=? AND conversation_id != ? AND (${clauses}) ORDER BY rowid DESC LIMIT ?`).all(person, exclude, ...terms, Math.min(30, Math.max(1,limit*6)))
  return rows.map(r => {
    const positions = terms.map(term => r.content.indexOf(term)).filter(index => index >= 0)
    const start = Math.max(0, Math.min(...positions) - 160)
    return {...r, content:r.content.slice(start, start + 700), score:positions.length}
  }).sort((a,b)=>b.score-a.score).slice(0,limit)
}
