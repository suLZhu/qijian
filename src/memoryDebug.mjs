// 221 G3：记忆调试面板的数据读取与归一化（消费侧，记录由 G2 写入）。
//
// 接口假设（整合时与 G2 对齐）：G2 每轮把一条调试记录追加到
// localStorage['ai-home.memoryDebug.v1.<person>']（JSON 数组，最新在后），
// 单条形如 { at, conversationId?, query|terms, layers:[{name,text?,tokens}],
//   hits:[{id,title?,channel?,score?}], selected:[id|{id,...}],
//   filtered:[{id,title?,reason}], durationMs|elapsedMs }。
// 这里做别名兼容归一化；无记录时返回空数组，UI 诚实空态，不编造。
export const memoryDebugKey = person => 'ai-home.memoryDebug.v1.' + encodeURIComponent(person || '')

const text = x => typeof x === 'string' ? x : x == null ? '' : String(x)
const num = x => Number.isFinite(Number(x)) ? Number(x) : null
const list = x => Array.isArray(x) ? x : []

function normalizeHit(hit) {
  if (typeof hit === 'string') return { id: hit, title: '', channel: '', score: null }
  if (!hit || typeof hit !== 'object') return null
  const id = text(hit.id || hit.recordId)
  if (!id && !hit.title) return null
  return {
    id, title: text(hit.title), channel: text(hit.channel),
    score: num(hit.score ?? hit.similarity), reason: text(hit.reason),
  }
}

export function normalizeMemoryDebugRecord(raw) {
  if (!raw || typeof raw !== 'object') return null
  const layers = list(raw.layers ?? raw.sentLayers).map(layer => {
    const body = text(layer?.text ?? layer?.content)
    const originalChars = num(layer?.originalChars) ?? body.length
    return {
      name: text(layer?.name || layer?.label || '未命名层'),
      text: body,
      tokens: num(layer?.tokens ?? layer?.estimatedTokens),
      // 旧记录无标记时按原文长度推断不了截断，如实 false；
      // 新记录 truncated/originalChars 原样透传，面板明示。
      truncated: layer?.truncated === true || originalChars > body.length,
      originalChars,
    }
  })
  const terms = list(raw.terms ?? raw.searchTerms).map(text).filter(Boolean)
  return {
    at: text(raw.at || raw.time || raw.createdAt),
    conversationId: text(raw.conversationId || raw.sessionId),
    query: text(raw.query),
    terms: terms.length ? terms : (text(raw.query) ? [text(raw.query)] : []),
    layers,
    layerTokens: layers.reduce((sum, layer) => sum + (layer.tokens || 0), 0),
    hits: list(raw.hits).map(normalizeHit).filter(Boolean),
    selected: list(raw.selected ?? raw.picked).map(normalizeHit).filter(Boolean),
    filtered: list(raw.filtered ?? raw.rejected).map(item => ({
      id: text(item?.id || item?.recordId), title: text(item?.title),
      channel: text(item?.channel), score: num(item?.score),
      reason: text(item?.reason) || '未注明原因',
    })).filter(item => item.id || item.title),
    durationMs: num(raw.durationMs ?? raw.elapsedMs ?? raw.tookMs),
    vector: raw.vector && typeof raw.vector === 'object' ? {
      enabled: raw.vector.enabled === true, source: text(raw.vector.source),
      model: text(raw.vector.model), rerankUsed: raw.vector.rerankUsed === true,
      degraded: text(raw.vector.degraded),
    } : null,
  }
}

export function readMemoryDebugRecords(storage, person, limit = 30) {
  try {
    const parsed = JSON.parse(storage?.getItem(memoryDebugKey(person)) || '[]')
    return list(parsed).map(normalizeMemoryDebugRecord).filter(Boolean).slice(-limit).reverse()
  } catch { return [] }
}
