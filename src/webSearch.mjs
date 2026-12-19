// 联网搜索：免费多源兜底（不需要 API Key）。
// 源顺序 Bing → DuckDuckGo HTML → DuckDuckGo Lite；任一源被拦/验证码/空结果自动换下一源，
// 结果合并去重上限 8 条。解析器为纯函数，服务端与本地原生模式共用同一 runWebSearch。
const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' }

export function decodeHtml(value) {
  return String(value || '')
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, dec) => String.fromCodePoint(parseInt(dec, 10)))
    .replace(/&([a-z]+);/gi, (_, name) => ENTITIES[name.toLowerCase()] || '')
}

export function stripHtml(value) {
  return decodeHtml(String(value || '').replace(/<[^>]*>/g, ' ')).replace(/\s+/g, ' ').trim()
}

function resolveUrl(raw) {
  let url = decodeHtml(raw).trim()
  if (url.startsWith('//')) url = 'https:' + url
  try {
    const parsed = new URL(url)
    if (/(^|\.)duckduckgo\.com$/i.test(parsed.hostname)) {
      const target = parsed.searchParams.get('uddg')
      if (target) return decodeURIComponent(target)
    }
    // Bing 跳转链接 /ck/a?...&u=a1<base64url 真实地址>
    if (/(^|\.)bing\.com$/i.test(parsed.hostname) && parsed.pathname.startsWith('/ck/')) {
      const u = parsed.searchParams.get('u') || ''
      if (u.startsWith('a1') && u.length > 2) {
        const b64 = u.slice(2).replace(/-/g, '+').replace(/_/g, '/')
        const padded = b64 + '='.repeat((4 - (b64.length % 4)) % 4)
        const decoded = typeof atob === 'function'
          ? decodeURIComponent(escape(atob(padded)))
          : Buffer.from(padded, 'base64').toString('utf8')
        if (/^https?:\/\//i.test(decoded)) return decoded
      }
      return ''
    }
  } catch { return '' }
  return /^https?:\/\//i.test(url) ? url : ''
}

function dedupePush(list, item, limit) {
  if (!item.url || !item.title) return
  if (list.some(existing => existing.url === item.url)) return
  if (list.length < Math.max(1, limit)) list.push(item)
}

/** Bing HTML：li.b_algo 块内 h2 链接 + b_caption 摘要。验证码/空页返回空数组。 */
export function parseBingResults(html, limit = 8) {
  const source = String(html || '')
  const results = []
  const blocks = source.split(/<li\b[^>]*class="[^"]*\bb_algo\b[^"]*"[^>]*>/i).slice(1)
  for (const block of blocks) {
    if (results.length >= Math.max(1, limit)) break
    const link = block.match(/<h2\b[^>]*>\s*<a\b([^>]*)>([\s\S]*?)<\/a>/i)
    if (!link) continue
    const href = link[1].match(/href="([^"]*)"/i)?.[1] || ''
    const url = resolveUrl(href)
    const title = stripHtml(link[2])
    const snippetHtml = block.match(/<div\b[^>]*class="[^"]*\bb_caption\b[^"]*"[^>]*>[\s\S]*?<p\b[^>]*>([\s\S]*?)<\/p>/i)?.[1]
      || block.match(/<p\b[^>]*>([\s\S]*?)<\/p>/i)?.[1] || ''
    dedupePush(results, { title, url, snippet: stripHtml(snippetHtml) }, limit)
  }
  return results
}

/** 从 DuckDuckGo HTML 里提取标题 / 链接 / 摘要，最多 limit 条。 */
export function parseDuckDuckGoResults(html, limit = 8) {
  const source = String(html || '')
  const titles = []
  const linkPattern = /<a\b([^>]*)>([\s\S]*?)<\/a>/gi
  let match
  while ((match = linkPattern.exec(source)) && titles.length < Math.max(1, limit)) {
    const attrs = match[1] || ''
    if (!/result__a/i.test(attrs)) continue
    const href = attrs.match(/href="([^"]*)"/i)?.[1] || ''
    const url = resolveUrl(href)
    const title = stripHtml(match[2])
    if (!url || !title) continue
    if (titles.some(item => item.url === url)) continue
    titles.push({ title, url })
  }
  const snippets = []
  const snippetPattern = /<a\b[^>]*class="[^"]*result__snippet[^"]*"[^>]*>([\s\S]*?)<\/a>/gi
  while ((match = snippetPattern.exec(source)) && snippets.length < titles.length) {
    snippets.push(stripHtml(match[1]))
  }
  return titles.map((item, index) => ({ ...item, snippet: snippets[index] || '' }))
}

/** DuckDuckGo Lite：a.result-link + td.result-snippet。 */
export function parseDuckDuckGoLiteResults(html, limit = 8) {
  const source = String(html || '')
  const titles = []
  const linkPattern = /<a\b([^>]*class="[^"]*\bresult-link\b[^"]*"[^>]*)>([\s\S]*?)<\/a>/gi
  let match
  while ((match = linkPattern.exec(source)) && titles.length < Math.max(1, limit)) {
    const href = match[1].match(/href="([^"]*)"/i)?.[1] || ''
    const url = resolveUrl(href)
    const title = stripHtml(match[2])
    if (!url || !title) continue
    if (titles.some(item => item.url === url)) continue
    titles.push({ title, url })
  }
  const snippets = []
  const snippetPattern = /<td\b[^>]*class="[^"]*\bresult-snippet\b[^"]*"[^>]*>([\s\S]*?)<\/td>/gi
  while ((match = snippetPattern.exec(source)) && snippets.length < titles.length) {
    snippets.push(stripHtml(match[1]))
  }
  return titles.map((item, index) => ({ ...item, snippet: snippets[index] || '' }))
}

// 兼容旧名
export const parseSearchResults = parseDuckDuckGoResults

export const SEARCH_SOURCES = [
  {
    id: 'bing', label: 'Bing',
    url: query => 'https://www.bing.com/search?q=' + encodeURIComponent(query) + '&setlang=zh-CN&cc=CN',
    parse: parseBingResults,
  },
  {
    id: 'duckduckgo', label: 'DuckDuckGo',
    url: query => 'https://html.duckduckgo.com/html/?q=' + encodeURIComponent(query),
    parse: parseDuckDuckGoResults,
  },
  {
    id: 'duckduckgo-lite', label: 'DuckDuckGo Lite',
    url: query => 'https://lite.duckduckgo.com/lite/?q=' + encodeURIComponent(query),
    parse: parseDuckDuckGoLiteResults,
  },
]

const SEARCH_HEADERS = {
  'User-Agent': 'Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124 Mobile Safari/537.36',
  Accept: 'text/html',
  'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.6',
}

/**
 * 多源顺序兜底搜索。fetchImpl(url, {headers, signal}) 返回 Response 形态 {ok,status,text()}。
 * 任一源有结果即合并去重，凑满 limit 停；单源失败/被拦/空结果换下一源；
 * 全部失败抛错，error.attempts 逐源说明情况。总预算 totalTimeoutMs 不拖死聊天。
 */
export async function runWebSearch(query, fetchImpl, options = {}) {
  const limit = Math.max(1, options.limit || 8)
  const totalTimeoutMs = options.totalTimeoutMs || 20000
  const perSourceTimeoutMs = options.perSourceTimeoutMs || 8000
  const sources = options.sources || SEARCH_SOURCES
  const deadline = Date.now() + totalTimeoutMs
  const results = []
  const attempts = []
  for (const source of sources) {
    if (results.length >= limit) break
    const remaining = deadline - Date.now()
    if (remaining <= 0) {
      attempts.push({ source: source.id, label: source.label, ok: false, reason: '总超时预算已用完，未尝试' })
      continue
    }
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), Math.min(perSourceTimeoutMs, remaining))
    try {
      const response = await fetchImpl(source.url(query), { headers: SEARCH_HEADERS, signal: controller.signal })
      if (!response.ok) {
        attempts.push({ source: source.id, label: source.label, ok: false, reason: 'HTTP ' + response.status })
        continue
      }
      const parsed = source.parse(await response.text(), limit)
      if (!parsed.length) {
        attempts.push({ source: source.id, label: source.label, ok: false, reason: '无结果（可能被拦或验证码页）' })
        continue
      }
      let added = 0
      for (const item of parsed) {
        const before = results.length
        dedupePush(results, { ...item, source: source.label }, limit)
        if (results.length > before) added++
      }
      attempts.push({ source: source.id, label: source.label, ok: true, count: added })
    } catch (error) {
      const reason = error?.name === 'AbortError' || error?.name === 'TimeoutError'
        ? '超时'
        : (error?.cause?.code || error?.message || String(error))
      attempts.push({ source: source.id, label: source.label, ok: false, reason: String(reason) })
    } finally { clearTimeout(timer) }
  }
  if (!results.length) {
    const detail = attempts.map(a => a.label + '：' + (a.ok ? a.count + ' 条' : a.reason)).join('；')
    const error = new Error('搜索没有返回结果（' + detail + '），稍后再试或换个关键词')
    error.attempts = attempts
    throw error
  }
  return { query, results, attempts }
}
