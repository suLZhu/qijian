// 联网搜索：Bing 主源多源兜底解析与顺序回归。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  decodeHtml, parseDuckDuckGoResults, parseBingResults, parseDuckDuckGoLiteResults,
  runWebSearch, SEARCH_SOURCES,
} from '../src/webSearch.mjs'

const ddgHtml = `
<div class="result results_links">
  <h2 class="result__title">
    <a rel="nofollow" class="result__a" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fexample.com%2Fa%3Fx%3D1&amp;rut=abc">桂花茶 <b>怎么泡</b></a>
  </h2>
  <a class="result__snippet" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fexample.com%2Fa">用 85 度的水，泡三分钟。</a>
</div>
<div class="result results_links">
  <h2 class="result__title">
    <a rel="nofollow" class="result__a" href="https://example.org/b">第二个 &amp; 结果</a>
  </h2>
  <a class="result__snippet">摘要二</a>
</div>
`

const bingRedirect = 'a1' + Buffer.from('https://example.com/a?x=1').toString('base64url')
const bingHtml = `
<ol id="b_results">
<li class="b_algo"><h2><a href="https://www.bing.com/ck/a?!&&p=abc&u=${bingRedirect}&ntb=1">桂花茶怎么泡 - Bing</a></h2>
<div class="b_caption"><p>用 <strong>85 度</strong>的水冲泡。</p></div></li>
<li class="b_algo"><h2><a href="https://example.org/b">第二个结果</a></h2>
<div class="b_caption"><p>摘要二</p></div></li>
</ol>`

const liteHtml = `
<table>
<tr><td><a rel="nofollow" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fexample.net%2Fc" class="result-link">Lite 结果</a></td></tr>
<tr><td class="result-snippet">Lite 摘要</td></tr>
</table>`

const captchaHtml = '<html><body><div class="captcha">请完成验证以继续</div></body></html>'

test('DuckDuckGo 解析出标题、真实链接与摘要', () => {
  const results = parseDuckDuckGoResults(ddgHtml)
  assert.equal(results.length, 2)
  assert.equal(results[0].title, '桂花茶 怎么泡')
  assert.equal(results[0].url, 'https://example.com/a?x=1')
  assert.equal(results[0].snippet, '用 85 度的水，泡三分钟。')
  assert.equal(results[1].url, 'https://example.org/b')
  assert.equal(results[1].title, '第二个 & 结果')
})

test('限制条数、跳过无链接项、实体解码', () => {
  assert.equal(parseDuckDuckGoResults(ddgHtml, 1).length, 1)
  assert.equal(parseDuckDuckGoResults('<a class="result__a">没有链接</a>').length, 0)
  assert.equal(decodeHtml('&lt;b&gt;&#x4F60;&#22909;'), '<b>你好')
})

test('Bing 解析：跳转链接还原真实地址、摘要提取', () => {
  const results = parseBingResults(bingHtml)
  assert.equal(results.length, 2)
  assert.equal(results[0].url, 'https://example.com/a?x=1')
  assert.equal(results[0].title, '桂花茶怎么泡 - Bing')
  assert.equal(results[0].snippet, '用 85 度 的水冲泡。')
  assert.equal(results[1].url, 'https://example.org/b')
})

test('DuckDuckGo Lite 解析', () => {
  const results = parseDuckDuckGoLiteResults(liteHtml)
  assert.equal(results.length, 1)
  assert.equal(results[0].url, 'https://example.net/c')
  assert.equal(results[0].snippet, 'Lite 摘要')
})

test('验证码页与空页各源都返回空，不伪造', () => {
  for (const source of SEARCH_SOURCES) {
    assert.equal(source.parse(captchaHtml).length, 0, source.id)
    assert.equal(source.parse('').length, 0, source.id)
  }
})

test('源顺序 Bing 第一', () => {
  assert.deepEqual(SEARCH_SOURCES.map(s => s.id), ['bing', 'duckduckgo', 'duckduckgo-lite'])
})

function fakeFetch(map) {
  const calls = []
  const impl = async url => {
    calls.push(url)
    for (const [needle, reply] of Object.entries(map)) {
      if (url.includes(needle)) {
        if (reply instanceof Error) throw reply
        return { ok: reply.status === undefined || reply.status < 400, status: reply.status || 200, text: async () => reply.body || '' }
      }
    }
    return { ok: false, status: 404, text: async () => '' }
  }
  impl.calls = calls
  return impl
}

test('Bing 有结果即用，不打后面的源', async () => {
  const fetchImpl = fakeFetch({ 'bing.com': { body: bingHtml }, 'duckduckgo.com': { body: ddgHtml } })
  const data = await runWebSearch('桂花茶', fetchImpl, { limit: 2 })
  assert.equal(data.results.length, 2)
  assert.equal(data.results[0].source, 'Bing')
  assert.equal(fetchImpl.calls.length, 1)
})

test('Bing 被拦（验证码空结果）自动换 DuckDuckGo', async () => {
  const fetchImpl = fakeFetch({ 'bing.com': { body: captchaHtml }, 'html.duckduckgo.com': { body: ddgHtml } })
  const data = await runWebSearch('桂花茶', fetchImpl, { limit: 2 })
  assert.equal(data.results.length, 2)
  assert.equal(data.results[0].source, 'DuckDuckGo')
  assert.equal(data.attempts[0].ok, false)
  assert.match(data.attempts[0].reason, /无结果/)
})

test('Bing HTTP 403、DDG 抛错，落到 Lite', async () => {
  const fetchImpl = fakeFetch({
    'bing.com': { status: 403, body: 'blocked' },
    'html.duckduckgo.com': new Error('socket hang up'),
    'lite.duckduckgo.com': { body: liteHtml },
  })
  const data = await runWebSearch('桂花茶', fetchImpl)
  assert.equal(data.results.length, 1)
  assert.equal(data.results[0].source, 'DuckDuckGo Lite')
  assert.deepEqual(data.attempts.map(a => a.ok), [false, false, true])
})

test('多源合并去重上限 8', async () => {
  const manyBing = '<ol>' + Array.from({ length: 6 }, (_, i) =>
    `<li class="b_algo"><h2><a href="https://example.com/${i}">B${i}</a></h2><div class="b_caption"><p>s${i}</p></div></li>`).join('') + '</ol>'
  const manyDdg = Array.from({ length: 6 }, (_, i) =>
    `<a class="result__a" href="https://example.com/${i + 4}">D${i + 4}</a><a class="result__snippet">s</a>`).join('')
  const fetchImpl = fakeFetch({ 'bing.com': { body: manyBing }, 'html.duckduckgo.com': { body: manyDdg } })
  const data = await runWebSearch('x', fetchImpl)
  assert.equal(data.results.length, 8)
  assert.equal(new Set(data.results.map(r => r.url)).size, 8)
})

test('全部失败抛错并逐源说明', async () => {
  const fetchImpl = fakeFetch({
    'bing.com': { status: 403, body: '' },
    'html.duckduckgo.com': { body: captchaHtml },
    'lite.duckduckgo.com': new Error('ECONNRESET'),
  })
  await assert.rejects(runWebSearch('x', fetchImpl), error => {
    assert.match(error.message, /Bing：HTTP 403/)
    assert.match(error.message, /DuckDuckGo：无结果/)
    assert.match(error.message, /DuckDuckGo Lite：ECONNRESET/)
    assert.equal(error.attempts.length, 3)
    return true
  })
})

test('单源超时换下一源', async () => {
  const fetchImpl = async (url, { signal }) => {
    if (url.includes('bing.com')) {
      return new Promise((_, reject) => signal.addEventListener('abort', () => {
        const e = new Error('aborted'); e.name = 'AbortError'; reject(e)
      }))
    }
    return { ok: true, status: 200, text: async () => ddgHtml }
  }
  const data = await runWebSearch('x', fetchImpl, { limit: 2, perSourceTimeoutMs: 30, totalTimeoutMs: 5000 })
  assert.equal(data.results[0].source, 'DuckDuckGo')
  assert.equal(data.attempts[0].reason, '超时')
})
