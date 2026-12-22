// 每轮零模型规则速记（Lapis 借鉴4）：明确记住/偏好边界/承诺跟进/
// 作息当轮幂等写入，不等整理轮、不烧模型。疑问句/假设/玩笑语气排除，
// 只认他亲口陈述（role=user）；与整理蒸馏同源去重（同正文不双份）。
import { memoryTransaction } from './memoryDatabase.mjs'
import { normalizeMemory } from './memorySchema.mjs'
import { hasSensitiveContent } from './backgroundOutput.mjs'

const PROTECTED = /(?:密码|验证码|身份证|银行卡|API[ _-]?key|密钥|https?:\/\/|Bearer\s)/iu
const NOT_STATEMENT = /[吗么？?]|如果|假如|要是|万一|开玩笑|假设|梦里|梦见/u

const PATTERNS = [
  { kind: 'explicit', category: '重要事实',
    re: /^(?:请记住|帮我记住|帮我记一下|请记一下|记一下|记住)[：:，,\s]\s*(.{2,120})$/u },
  { kind: 'boundary', category: '关系边界',
    re: /^我(?:对)?(.{1,20}?)(?:过敏|不能吃|不吃|忌口)(.{0,30})$/u },
  { kind: 'preference', category: '长期偏好',
    re: /^我(?:现在|已经|从今以后)?(不喜欢|讨厌|喜欢|爱吃|爱喝)([^。！？?\n，,；;]{2,40}?)(?:了)?[。！!]?$/u },
  { kind: 'routine', category: '长期偏好',
    re: /^我(?:一般|通常|每天|平时|习惯)(.{2,60})$/u },
  { kind: 'commitment', category: '承诺',
    re: /^(?:我答应|我承诺|说好了|约好了)[，,：:]?\s*(.{2,80})$/u },
  { kind: 'commitment', category: '承诺',
    re: /^记得提醒我(.{2,60})$/u },
]

export function parseRuleQuickNotes(text, { role = 'user' } = {}) {
  const raw = String(text || '').trim()
  if (role !== 'user' || !raw || raw.length > 300 || PROTECTED.test(raw)) return []
  const notes = []
  for (const sentence of raw.split(/(?<=[。！!])\s*/u).filter(Boolean)) {
    const s = sentence.trim().replace(/[。！!]$/u, '')
    if (!s || NOT_STATEMENT.test(s)) continue
    for (const { kind, category, re } of PATTERNS) {
      const m = re.exec(s)
      if (!m) continue
      const content = kind === 'explicit' ? m[1].trim() : s
      if (content.length < 2 || PROTECTED.test(content)) break
      if (!notes.some(n => n.content === content))
        // 敏感速记（住址/病名/工资额/邮箱等）带 sensitive 标记进库，
        // 不当普通 active 随口召回（P1-3）。
        notes.push({ kind, category, content: content.slice(0, 200),
          ...(hasSensitiveContent(content) ? { sensitive: true } : {}) })
      break
    }
    if (notes.length >= 3) break
  }
  return notes.slice(0, 3)
}

const hash = text => {
  let h = 0x811c9dc5
  for (let i = 0; i < text.length; i++) { h ^= text.charCodeAt(i); h = Math.imul(h, 0x01000193) }
  return (h >>> 0).toString(36)
}

// 当轮进库：确定性 id（person+消息id+正文）幂等，重发/重试不双份；
// 已有同正文活跃记录（整理蒸馏先写过）跳过，防双份注入。
export async function applyRuleQuickNotes(person, message, { db, now = Date.now(), stillCurrent = () => true } = {}) {
  const notes = parseRuleQuickNotes(message?.content, { role: message?.role })
  if (!person || !notes.length || !message?.id) return { created: [], notes }
  const at = Date.parse(message.at || '') || now
  const stamp = new Date(now).toISOString()
  const created = await memoryTransaction(person, (rows, store) => {
    if (!stillCurrent()) return []
    const out = []
    const fold = s => String(s || '').normalize('NFKC').trim().toLowerCase()
    for (const note of notes) {
      const id = 'quick:' + hash([person, message.id, note.content].join('|'))
      if (rows.some(r => r.id === id)) continue
      if (rows.some(r => !r.deletedAt && r.lifecycle === 'active' && fold(r.content) === fold(note.content))) continue
      const record = normalizeMemory({
        person, id, title: note.content.slice(0, 60), content: note.content,
        summary: note.content, category: note.category,
        // 敏感速记 keywords 不再整句复述原文（敏感值多存一份、且整句
        // 当关键词永远命中不了问句）；召回靠正文词面证据线命中。
        keywords: note.sensitive ? '' : note.content.slice(0, 40), scope: 'private',
        createdBy: 'rule-quick-note', lifecycle: 'active', factState: 'current',
        factKind: 'fact', createdAt: stamp, updatedAt: stamp,
        ...(note.sensitive ? { sensitive: true, sensitivity: 'sensitive', privacyLevel: 'L2_personal' } : {}),
        occurredAt: new Date(at).toISOString(), recallCount: 0,
        sourceConversationId: message.sessionId || '',
        sourceMessageIds: [message.id],
        source: { sessionId: message.sessionId || '', startMessageId: message.id,
          endMessageId: message.id, occurredAt: new Date(at).toISOString(),
          coreQuote: String(message.content).slice(0, 220) },
      })
      store.add(record)
      out.push(record)
    }
    return out
  }, db)
  return { created, notes }
}
