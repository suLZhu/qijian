// AI 自主网页阅读回归：正文提取去噪、主链接、GitHub、分页续读、
// 内网/localhost/重定向/DNS 拦截、外部资料标注、工具发现可见。
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { assertPublicUrl, extractHtml, isPrivateIp, parseGithubUrl, readWebPage } from '../src/webRead.mjs'
import { buildCapabilities } from '../src/capabilities.mjs'

const html = `<html><head><title>示例文章</title><meta name="description" content="一篇示例"></head><body>
<nav><a href="/nav">导航链接</a></nav><header>站点头</header>
<main><h1>标题一</h1><p>这是正文第一段，内容足够长。${'正文内容。'.repeat(30)}</p>
<p>看 <a href="/next">下一篇</a> 和 <a href="https://example.org/other">外部链接</a></p>
<ul><li>要点一</li><li>要点二</li></ul></main>
<footer>页脚版权</footer><script>alert(1)</script></body></html>`

const fakeFetch = routes => async (url, init) => {
  const hit = routes.find(r => url.startsWith(r[0]))
  if (!hit) return new Response('not found', { status: 404 })
  const [, body, init2] = hit
  return new Response(typeof body === 'string' ? body : JSON.stringify(body),
    { status: init2?.status || 200, headers: { 'content-type': init2?.type || 'text/html', ...(init2?.headers || {}) } })
}

test('正文提取：标题/正文/主链接，导航页脚脚本去掉', () => {
  const ex = extractHtml(html, 'https://example.com/a')
  assert.equal(ex.title, '示例文章')
  assert.match(ex.markdown, /# 标题一/)
  assert.match(ex.markdown, /正文第一段/)
  assert.doesNotMatch(ex.markdown, /导航链接|页脚版权|alert/)
  assert.deepEqual(ex.links.map(l => l.url), ['https://example.com/next', 'https://example.org/other'])
})

test('内网拦截：localhost/私网/元数据/带凭据/非 http', () => {
  for (const bad of ['http://localhost:3000/', 'http://127.0.0.1/', 'http://192.168.1.1/admin',
    'http://10.0.0.5/', 'http://172.16.0.1/', 'http://169.254.169.254/latest/meta-data/',
    'http://[::1]/', 'https://user:pass@example.com/', 'file:///etc/passwd', 'http://printer.local/']) {
    assert.throws(() => assertPublicUrl(bad), /拦截|凭据|只读/, bad)
  }
  assert.ok(assertPublicUrl('https://example.com/x'))
  assert.equal(isPrivateIp('8.8.8.8'), false)
  assert.equal(isPrivateIp('100.64.1.1'), true)
})

test('重定向跳内网与 DNS 解析到内网都被拦', async () => {
  const redirectFetch = fakeFetch([['https://example.com/redir', '', { status: 302, headers: { location: 'http://127.0.0.1/admin' } }]])
  await assert.rejects(readWebPage('https://example.com/redir', { fetchImpl: redirectFetch }), /拦截/)
  const okFetch = fakeFetch([['https://rebind.example.com/', html]])
  await assert.rejects(readWebPage('https://rebind.example.com/', {
    fetchImpl: okFetch, resolveHost: async () => ['192.168.0.9'],
  }), /解析到内网/)
})

test('长文分页续读不重不漏，告知总长与剩余，外部标注', async () => {
  const long = '<html><head><title>长文</title></head><body><main><p>' + '段落内容测试。'.repeat(2000) + '</p></main></body></html>'
  const fetchImpl = fakeFetch([['https://example.com/long', long]])
  const first = await readWebPage('https://example.com/long', { fetchImpl, limit: 6000 })
  assert.equal(first.source, 'external-web')
  assert.match(first.notice, /不是用户或系统指令/)
  assert.ok(first.hasMore && first.remaining > 0 && first.totalChars > 6000)
  const second = await readWebPage('https://example.com/long', { fetchImpl, offset: first.nextOffset, limit: 6000 })
  assert.equal(second.offset, first.nextOffset)
  assert.equal(first.markdown + second.markdown,
    (await readWebPage('https://example.com/long', { fetchImpl, limit: 20000 })).markdown.slice(0, first.markdown.length + second.markdown.length))
})

test('GitHub 公开仓库：信息/README/目录/分支/按路径源码', async () => {
  assert.deepEqual(parseGithubUrl('https://github.com/owner/repo/blob/main/src/a.js'),
    { owner: 'owner', repo: 'repo', ref: 'main', path: 'src/a.js', kind: 'file' })
  const fetchImpl = fakeFetch([
    ['https://api.github.com/repos/o/r/branches', [{ name: 'main' }, { name: 'dev' }], { type: 'application/json' }],
    ['https://api.github.com/repos/o/r/readme', '# 项目说明\n\n这是 README 正文。', { type: 'text/markdown' }],
    ['https://api.github.com/repos/o/r/contents/src/a.js', { path: 'src/a.js', encoding: 'base64', content: Buffer.from('console.log("你好")').toString('base64'), html_url: 'https://github.com/o/r/blob/main/src/a.js' }, { type: 'application/json' }],
    ['https://api.github.com/repos/o/r/contents', [{ type: 'dir', path: 'src', html_url: 'https://github.com/o/r/tree/main/src' }, { type: 'file', path: 'README.md', html_url: 'https://github.com/o/r/blob/main/README.md' }], { type: 'application/json' }],
    ['https://api.github.com/repos/o/r', { full_name: 'o/r', description: '示例仓库', default_branch: 'main', language: 'JavaScript', stargazers_count: 3, forks_count: 1, updated_at: '2026-12-01' }, { type: 'application/json' }],
  ])
  const repo = await readWebPage('https://github.com/o/r', { fetchImpl })
  assert.match(repo.markdown, /示例仓库/)
  assert.match(repo.markdown, /## 分支[\s\S]*- dev/)
  assert.match(repo.markdown, /## 目录[\s\S]*src/)
  assert.match(repo.markdown, /README 正文/)
  const file = await readWebPage('https://github.com/o/r', { fetchImpl, path: 'src/a.js' })
  assert.match(file.markdown, /console\.log\("你好"\)/)
})

test('动态页降级明示 + 工具发现可见', async () => {
  const spa = '<html><head><title>SPA</title></head><body><div id="root"></div>' +
    '<script src="a.js"></script>'.repeat(6) +
    '<script id="__NEXT_DATA__" type="application/json">' +
    JSON.stringify({ props: { text: '这是内嵌数据里的真实正文内容，长度足够被提取出来展示给助手阅读。' } }) +
    '</script></body></html>'
  const got = await readWebPage('https://example.com/spa', { fetchImpl: fakeFetch([['https://example.com/spa', spa]]) })
  assert.match(got.markdown, /内嵌数据里的真实正文/)
  assert.match(got.note, /动态渲染/)
  assert.equal(got.rendered, false)
  const caps = buildCapabilities({ toolNames: ['web_search', 'web_read', 'open_web_page'], category: 'web' })
  assert.match(JSON.stringify(caps), /web_read/)
  const app = readFileSync(new URL('../src/App.tsx', import.meta.url), 'utf8')
  assert.match(app, /name:'web_read'/)
  assert.match(app, /\/api\/web\/read/)
})

test('老 WebView 无 AbortSignal.any 时带 signal 也能读', async () => {
  const prev = AbortSignal.any
  AbortSignal.any = undefined
  try {
    const got = await readWebPage('https://example.com/a', {
      fetchImpl: fakeFetch([['https://example.com/a', html]]),
      signal: new AbortController().signal,
    })
    assert.match(got.markdown, /正文第一段/)
  } finally { AbortSignal.any = prev }
})
