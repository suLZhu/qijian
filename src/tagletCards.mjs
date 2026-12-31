// 互动卡片协议（L1 单选卡 / L2 快捷追问与确认卡）。
// 协议思路参考 Taglet（skylar0510/taglet-generative-ui，MIT）的
// <option>/<action> 标签设计；本文件为栖间自有实现，未搬运其代码。
// 不接 <widget>。纯逻辑：无 DOM、无存储，可直接单测。
//
// 模型在回复正文里输出：
//   <option>{"question":"…","choices":["…","…"]}</option>
//   <action>{"type":"prompt","title":"…"}</action>
//   <action>{"type":"confirm","title":"…","note":"…","confirm":"…","cancel":"…"}</action>
// 解析成有序块：text / option / action / pending（流式未闭合占位）。
// 代码块（fenced/inline）内的示例标签不解析；非法 JSON 或字段不合规
// 整段降级为纯文本，正文不吞、不崩。

export const TAGLET_CARD_PROMPT = [
  '【互动卡片】你可以在回复里放可点选的卡片，用户点一下就等于把那句话发给你，省得打字。三种写法，标签里只放一行 JSON，不要用代码块包，不要在正文里解释标签本身：',
  '单选卡（明确二选一/几选一时）：<option>{"question":"今晚想怎么过？","choices":["看部电影","出去散步","早点睡"]}</option>，choices 2-4 个、具体到能直接当用户的回答。',
  '快捷接话胶囊（预判用户接下来可能想说的话）：<action>{"type":"prompt","title":"再讲讲刚才那个"}</action>，一次最多 2 个，title 写成用户口吻的一句话。',
  '确认卡（要做一件需要用户点头的事，如定提醒、改安排）：<action>{"type":"confirm","title":"明早八点叫你起床","note":"叫不醒会再叫一次","confirm":"好，明早八点叫我","cancel":"先不用了"}</action>，confirm/cancel 是用户点后以用户的口吻发回的话。',
  '克制使用：日常闲聊不要每条都挂卡，不要用卡代替正常说话；只有真有明确选项、真能帮用户少打字、或真需要用户确认时才放。一条回复最多一张单选卡。选项要具体，不要「好的/不好」这种空话。',
].join('\n')

const MAX_OPTION_CARDS = 2
const MAX_ACTION_CARDS = 4
const OPEN_TAG = /<(option|action)\s*>/g

function clip(value, max) {
  const text = typeof value === 'string' ? value.trim() : ''
  return text.length > max ? text.slice(0, max) : text
}

// 代码区域（fenced + inline）清单，[start, end) 区间内的标签不解析。
function codeSpans(text) {
  const spans = []
  const lines = text.split('\n')
  let offset = 0
  let fence = null // {char, length, start}
  for (const line of lines) {
    const lineEnd = offset + line.length
    const match = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line)
    if (fence) {
      if (match && match[1][0] === fence.char && match[1].length >= fence.length && !match[2].trim()) {
        spans.push([fence.start, lineEnd])
        fence = null
      }
    } else if (match && !(match[1][0] === '`' && match[2].includes('`'))) {
      fence = { char: match[1][0], length: match[1].length, start: offset }
    }
    offset = lineEnd + 1
  }
  if (fence) spans.push([fence.start, text.length])
  // inline code：fenced 之外找等长反引号串配对；未配对的反引号是普通文本。
  const inFence = index => spans.some(([start, end]) => index >= start && index < end)
  let i = 0
  while (i < text.length) {
    if (text[i] !== '`' || inFence(i)) { i++; continue }
    let run = 1
    while (text[i + run] === '`') run++
    const closer = '`'.repeat(run)
    let search = i + run
    let found = -1
    while (search < text.length) {
      const at = text.indexOf(closer, search)
      if (at === -1) break
      // 闭合串长度必须恰好相等（前后不能再挨着反引号）。
      if (text[at - 1] !== '`' && text[at + run] !== '`' && !inFence(at)) { found = at; break }
      search = at + 1
    }
    if (found === -1) { i += run; continue }
    spans.push([i, found + run])
    i = found + run
  }
  return spans.sort((a, b) => a[0] - b[0])
}

function parseCardJson(inner) {
  let body = inner.trim()
  // 容忍模型把 JSON 包进 ```json 围栏。
  const fenced = /^```(?:json)?\s*\n?([\s\S]*?)\n?```$/.exec(body)
  if (fenced) body = fenced[1].trim()
  try {
    const value = JSON.parse(body)
    return value && typeof value === 'object' && !Array.isArray(value) ? value : null
  } catch { return null }
}

function optionBlock(data) {
  if (!Array.isArray(data.choices)) return null
  const choices = data.choices.map(choice => clip(choice, 120)).filter(Boolean).slice(0, 4)
  if (choices.length < 2) return null
  return { kind: 'option', question: clip(data.question, 200), choices }
}

function actionBlock(data) {
  const title = clip(data.title, 120)
  if (!title) return null
  if (data.type === 'prompt') {
    const detail = clip(data.detail, 300)
    return { kind: 'action', actionType: 'prompt', title, detail,
      sendText: detail ? title + '（' + detail + '）' : title }
  }
  if (data.type === 'confirm') {
    return { kind: 'action', actionType: 'confirm', title,
      note: clip(data.note, 300), tag: clip(data.tag, 40), dueAt: clip(data.due_at ?? data.dueAt, 40),
      confirmText: clip(data.confirm ?? data.confirm_text ?? data.confirmText, 200) || '确认：' + title,
      cancelText: clip(data.cancel ?? data.cancel_text ?? data.cancelText, 200) || '先不用了',
      confirmLabel: clip(data.confirm_label ?? data.confirmLabel, 20) || '确认',
      cancelLabel: clip(data.cancel_label ?? data.cancelLabel, 20) || '取消' }
  }
  return null
}

// 流式尾巴：文本以「<option> / <action> 的前缀」结尾时，半截标签不能上屏。
function partialTagTail(text, spans) {
  for (const tag of ['<option>', '<action>']) {
    for (let length = Math.min(tag.length - 1, text.length); length >= 1; length--) {
      const at = text.length - length
      if (text.slice(at) === tag.slice(0, length)
        && !spans.some(([start, end]) => at >= start && at < end)) return at
    }
  }
  return -1
}

/**
 * 解析一段助手回复为有序块。
 * streaming=true 时未闭合的卡片块整段隐藏并给出 pending 占位，
 * 半截标签/JSON 不露到屏幕；闭合后自然渲染成卡。
 */
export function parseTagletBlocks(input, { streaming = false } = {}) {
  const text = typeof input === 'string' ? input : ''
  if (!text) return []
  const spans = codeSpans(text)
  const inCode = index => spans.some(([start, end]) => index >= start && index < end)
  const blocks = []
  let cursor = 0
  let ordinal = 0
  let optionCount = 0
  let actionCount = 0
  let promptRunStart = -1
  const pushText = value => {
    if (!value) return
    const last = blocks[blocks.length - 1]
    if (last?.kind === 'text') last.text += value
    else blocks.push({ kind: 'text', text: value })
    if (value.trim()) promptRunStart = -1 // 胶囊间只有空白仍算同一组
  }
  OPEN_TAG.lastIndex = 0
  let match
  while ((match = OPEN_TAG.exec(text)) !== null) {
    const [open, name] = match
    const start = match.index
    if (start < cursor || inCode(start)) continue
    const closeTag = '</' + name + '>'
    const closeAt = text.indexOf(closeTag, start + open.length)
    if (closeAt === -1) {
      if (streaming) {
        pushText(text.slice(cursor, start))
        blocks.push({ kind: 'pending', cardKind: name })
        cursor = text.length
        break
      }
      continue // 非流式未闭合：当普通文本，后面的卡照常解析
    }
    const raw = text.slice(start, closeAt + closeTag.length)
    const data = parseCardJson(text.slice(start + open.length, closeAt))
    const card = data ? (name === 'option' ? optionBlock(data) : actionBlock(data)) : null
    const overLimit = card && (card.kind === 'option' ? optionCount >= MAX_OPTION_CARDS : actionCount >= MAX_ACTION_CARDS)
    pushText(text.slice(cursor, start))
    if (!card || overLimit) {
      pushText(raw) // 非法/超限：原样降级纯文本，不吞正文。
    } else {
      if (card.kind === 'option') optionCount++; else actionCount++
      card.blockKey = 'b' + ordinal++
      card.raw = raw
      if (card.kind === 'action' && card.actionType === 'prompt') {
        // 连续的追问胶囊是一组：点掉一个，整组已处理。
        if (promptRunStart === -1) promptRunStart = ordinal - 1
        card.groupKey = 'g' + promptRunStart
      } else promptRunStart = -1
      blocks.push(card)
    }
    cursor = closeAt + closeTag.length
    OPEN_TAG.lastIndex = cursor
  }
  if (cursor < text.length) {
    let rest = text.slice(cursor)
    if (streaming) {
      const tail = partialTagTail(text, spans)
      if (tail >= cursor) rest = text.slice(cursor, tail)
    }
    pushText(rest)
  }
  return blocks
}

export function hasTagletCards(blocks) {
  return blocks.some(block => block.kind === 'option' || block.kind === 'action')
}

/**
 * 已选状态：按 blockKey 记在消息对象上（随消息落盘/备份）。
 * resolution = {choice, outcome?:'confirmed'|'cancelled', at}
 */
export function applyTagletResolution(resolutions, blockKey, resolution) {
  const next = { ...(resolutions && typeof resolutions === 'object' ? resolutions : {}) }
  if (resolution) next[blockKey] = resolution
  else delete next[blockKey]
  return next
}

// 某张卡是否已处理（含追问胶囊整组）；返回命中的 resolution 或 null。
export function tagletResolutionFor(blocks, resolutions, block) {
  if (!resolutions || typeof resolutions !== 'object') return null
  if (resolutions[block.blockKey]) return resolutions[block.blockKey]
  if (block.groupKey) {
    for (const other of blocks) {
      if (other.groupKey === block.groupKey && resolutions[other.blockKey]) return resolutions[other.blockKey]
    }
  }
  return null
}

// 朗读/复制用：有效卡片换成可读文本，非法标签原样保留。
export function stripTagletCards(input) {
  const blocks = parseTagletBlocks(input)
  if (!hasTagletCards(blocks)) return typeof input === 'string' ? input : ''
  return blocks.map(block => {
    if (block.kind === 'text') return block.text
    if (block.kind === 'option')
      return (block.question ? block.question + ' ' : '') + '（选项：' + block.choices.join(' / ') + '）'
    if (block.actionType === 'confirm') return '（确认：' + block.title + (block.note ? '，' + block.note : '') + '）'
    return ''
  }).join('').replace(/\n{3,}/g, '\n\n').trim()
}
