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
    // L3/私密来源标记：快照随消息落盘显示，但普通回合不带入模型
    // 上下文（见 quoteContextText），搜索也不拿它命中。
    ...(raw.private ? { private: true } : {}),
    ...(raw.source === 'group' ? { source: 'group' } : {}),
    ...(str(raw.assistantId, 200) ? { assistantId: str(raw.assistantId, 200) } : {}),
  }
}

// selectedText 是用户在气泡里选中的部分（与整段不同才算 partial）；
// 没选中或选的等于整段，就带整段。
export function makeQuote({ conversationId, messageId, authorName, text, selectedText, source, assistantId, private: isPrivate } = {}) {
  const whole = String(text || '').trim()
  const selected = String(selectedText || '').trim()
  const partial = !!selected && selected !== whole && whole.includes(selected)
  return normalizeQuote({
    conversationId, messageId, authorName, source, assistantId, private: isPrivate,
    text: partial ? selected : whole,
    partial,
  })
}

// 进模型上下文的一行：带锚点 id，他看得见回的是哪句，模型也对得上。
export function quoteContextText(quote, { current = false } = {}) {
  const q = normalizeQuote(quote)
  if (!q) return ''
  // 用户主动引用自己的 L3：只在引用发出的这一回合带入上下文；
  // 之后的历史重放（普通回合）不再把私密快照带给模型。
  if (q.private && !current) return ''
  const who = q.authorName || '对方'
  return '【引用' + who + '的话（锚点 ' + q.conversationId + ' / ' + q.messageId + '）】「' +
    q.text.slice(0, 600) + '」\n'
}

export function withQuoteContext(content, quote, options) {
  const head = quoteContextText(quote, options)
  const body = String(content || '')
  return head ? head + body : body
}

// 从一条消息原文里抽代码块（收藏代码用）：```lang ... ``` 与 ~~~。
// html 块单独标 kind，收藏后可打开预览；其余保存原文+语言。
const fenceRe = () => /^[ \t]{0,3}(`{3,}|~{3,})[ \t]*([A-Za-z0-9#+._-]*)[^\n]*\n([\s\S]*?)^[ \t]{0,3}\1[ \t]*$/gm

export function extractCodeBlocks(text) {
  const source = String(text || '')
  const blocks = []
  const fence = fenceRe()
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

// 整条收藏的统一口径（私聊/群聊气泡共用）：有正文又有代码块时
// 正文整条存一张文字卡、代码另存代码卡，两边都不丢并明示；
// 只有代码没有正文时只存代码（不重复存一份围栏原文）；选中部分
// 只存选中的一句。正文超过糖罐单卡上限时明示只收藏代码。
const FAVORITE_TEXT_LIMIT = 40000
export function planFavoriteCards({ plain, selectedText, authorName, anchor, private: isPrivate } = {}) {
  const whole = String(plain || '').trim()
  const selected = String(selectedText || '').trim()
  const base = {
    ...(authorName ? { authorName } : {}),
    ...(anchor ? { anchor } : {}),
    ...(isPrivate ? { private: true } : {}),
  }
  if (selected && selected !== whole)
    return { cards: [{ kind: 'text', source: selected, partial: true, ...base }], notice: '已收藏到糖罐' }
  if (!whole) return { cards: [], notice: '' }
  const blocks = extractCodeBlocks(whole)
  if (!blocks.length)
    return { cards: [{ kind: 'text', source: whole, ...base }], notice: '已收藏到糖罐' }
  const prose = whole.replace(fenceRe(), '').trim()
  const cards = []
  let skippedProse = false
  if (prose) {
    if (whole.length <= FAVORITE_TEXT_LIMIT) cards.push({ kind: 'text', source: whole, ...base })
    else skippedProse = true
  }
  for (const block of blocks)
    cards.push({ kind: block.kind, source: block.code, ...(block.language ? { language: block.language } : {}), ...base })
  const notice = skippedProse
    ? '正文太长，只收藏了 ' + blocks.length + ' 段代码到糖罐'
    : prose
      ? '已收藏正文和 ' + blocks.length + ' 段代码到糖罐'
      : blocks.length > 1 ? '已收藏 ' + blocks.length + ' 段代码到糖罐' : '已收藏代码到糖罐'
  return { cards, notice }
}
