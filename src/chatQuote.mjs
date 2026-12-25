// 引用回复（微信式）：整段或选中部分，锚点 conversationId+messageId
// 原样保留（与糖果柜/相册/搜索同一契约）。引用快照随用户消息落盘，
// 原消息删掉后灰引用块仍显示快照、跳回时明示已删，不假装能跳。
// 上下文注入只在发送/历史映射处拼一行引用说明，不改上下文顺序。

const MAX_QUOTE_CHARS = 2000
const str = (value, max) => typeof value === 'string' ? value.slice(0, max) : ''

export function normalizeQuote(raw) {
  if (!raw || typeof raw !== 'object') return null
  const text = str(raw.text, MAX_QUOTE_CHARS).trim()
  const messageId = str(raw.messageId, 200)
  const conversationId = str(raw.conversationId, 400)
  if (!text || !messageId || !conversationId) return null
  return {
    conversationId,
    messageId,
    authorName: str(raw.authorName, 80),
    text,
    ...(raw.partial ? { partial: true } : {}),
    ...(raw.source === 'group' ? { source: 'group' } : {}),
    ...(str(raw.assistantId, 200) ? { assistantId: str(raw.assistantId, 200) } : {}),
  }
}

// selectedText 是用户在气泡里选中的部分（与整段不同才算 partial）；
// 没选中或选的等于整段，就带整段。
export function makeQuote({ conversationId, messageId, authorName, text, selectedText, source, assistantId } = {}) {
  const whole = String(text || '').trim()
  const selected = String(selectedText || '').trim()
  const partial = !!selected && selected !== whole && whole.includes(selected)
  return normalizeQuote({
    conversationId, messageId, authorName, source, assistantId,
    text: partial ? selected : whole,
    partial,
  })
}

// 进模型上下文的一行：带锚点 id，他看得见回的是哪句，模型也对得上。
export function quoteContextText(quote) {
  const q = normalizeQuote(quote)
  if (!q) return ''
  const who = q.authorName || '对方'
  return '【引用' + who + '的话（锚点 ' + q.conversationId + ' / ' + q.messageId + '）】「' +
    q.text.slice(0, 600) + '」\n'
}

export function withQuoteContext(content, quote) {
  const head = quoteContextText(quote)
  const body = String(content || '')
  return head ? head + body : body
}

// 从一条消息原文里抽代码块（收藏代码用）：```lang ... ``` 与 ~~~。
// html 块单独标 kind，收藏后可打开预览；其余保存原文+语言。
export function extractCodeBlocks(text) {
  const source = String(text || '')
  const blocks = []
  const fence = /^[ \t]{0,3}(`{3,}|~{3,})[ \t]*([A-Za-z0-9#+._-]*)[^\n]*\n([\s\S]*?)^[ \t]{0,3}\1[ \t]*$/gm
  for (const match of source.matchAll(fence)) {
    const code = match[3].replace(/\n$/, '')
    if (!code.trim()) continue
    const language = (match[2] || '').toLowerCase()
    blocks.push({
      language,
      code: code.slice(0, 40000),
      kind: language === 'html' || language === 'htm' ? 'html' : 'code',
    })
    if (blocks.length >= 8) break
  }
  return blocks
}
