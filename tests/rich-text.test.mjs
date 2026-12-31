// 聊天富文本：Markdown（表格/折叠/列表）与内联样式的白名单过滤。
// 这里测的是纯函数；浏览器端的 DOMPurify 消毒由 RichText.tsx 负责，
// 它只接收这里过滤过的 style，并被标签白名单约束。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { sanitizeInlineStyle, normalizeRichText, markdownToHtml } from '../src/richText.mjs'

test('内联样式只保留颜色 / 字号 / 字重 / 下划线', () => {
  assert.equal(sanitizeInlineStyle('color:red;font-size:15px;font-weight:bold;text-decoration:underline'),
    'color:red;font-size:15px;font-weight:bold;text-decoration:underline')
  assert.equal(sanitizeInlineStyle('color:#c46a5a;background-color:rgba(0,0,0,.1)'),
    'color:#c46a5a;background-color:rgba(0,0,0,.1)')
})

test('危险或越界的样式被丢弃', () => {
  assert.equal(sanitizeInlineStyle('position:fixed;top:0;left:0;display:none'), '')
  assert.equal(sanitizeInlineStyle('background-image:url(https://x.test/a.png)'), '')
  assert.equal(sanitizeInlineStyle('font-size:99px;font-size:2px'), '', '超出 8–48px 的字号不要')
  assert.equal(sanitizeInlineStyle('font-size:15px;position:absolute'), 'font-size:15px')
  assert.equal(sanitizeInlineStyle('color:expression(alert(1))'), '')
})

test('字号边界：8–48px / 0.6–3em / 50–300%', () => {
  assert.equal(sanitizeInlineStyle('font-size:8px'), 'font-size:8px')
  assert.equal(sanitizeInlineStyle('font-size:48px'), 'font-size:48px')
  assert.equal(sanitizeInlineStyle('font-size:49px'), '')
  assert.equal(sanitizeInlineStyle('font-size:1.2em'), 'font-size:1.2em')
  assert.equal(sanitizeInlineStyle('font-size:4em'), '')
  assert.equal(sanitizeInlineStyle('font-size:120%'), 'font-size:120%')
})

test('旧式 <font color size> 转成 span 内联样式', () => {
  assert.equal(normalizeRichText('<font color="red" size="5">x</font>'), '<span style="color:red;font-size:19px">x</span>')
  assert.equal(normalizeRichText('<font color="#c46a5a">y</font>'), '<span style="color:#c46a5a">y</span>')
  assert.equal(normalizeRichText('<font>z</font>'), '<span>z</span>')
})

test('GFM 表格转成真正的 table 标签', () => {
  const html = markdownToHtml('| 项目 | 金额 |\n| --- | --- |\n| 咖啡 | 28 |')
  assert.match(html, /<table>/)
  assert.match(html, /<th>项目<\/th>/)
  assert.match(html, /<td>咖啡<\/td>/)
})

test('details/summary 折叠块原样保留，内部 Markdown 继续解析', () => {
  const html = markdownToHtml('<details>\n<summary>点我</summary>\n\n- 一\n- 二\n\n</details>')
  assert.match(html, /<details>/)
  assert.match(html, /<summary>点我<\/summary>/)
  assert.match(html, /<ul>/)
  assert.match(html, /<li>一<\/li>/)
})

test('常见 Markdown：粗体 / 列表 / 代码 / 标题', () => {
  const html = markdownToHtml('## 标题\n\n**粗体** 和 `code`\n\n- a\n- b')
  assert.match(html, /<h2>标题<\/h2>/)
  assert.match(html, /<strong>粗体<\/strong>/)
  assert.match(html, /<code>code<\/code>/)
  assert.match(html, /<li>a<\/li>/)
})

test('行内 span 样式原样进入 HTML，留给 DOMPurify 过滤', () => {
  const html = markdownToHtml('前 <span style="color:#c46a5a;font-size:15px;position:fixed">大字</span> 后')
  assert.match(html, /<span style="color:#c46a5a;font-size:15px;position:fixed">/)
})

test('空文本不产生空标签', () => {
  assert.equal(markdownToHtml(''), '')
  assert.equal(markdownToHtml('   '), '')
})

test('代码高亮仍转义 HTML 特殊字符',async()=>{
  const {highlightedCode}=await import('../src/richText.mjs')
  assert.match(highlightedCode('const n = 42; // demo','js'),/qj-syntax-keyword.*qj-syntax-number.*qj-syntax-comment/)
  assert.match(highlightedCode('<img onerror="script">','html'),/&lt;img/)
  assert.doesNotMatch(highlightedCode('<img onerror="script">','html'),/<img/)
  assert.match(markdownToHtml('```python\nreturn 4\n```'),/qj-syntax-keyword.*qj-syntax-number/)
})

test('仅完整 HTML 围栏进入网页预览，保留前后 Markdown 且不执行不完整片段',async()=>{
  const {partitionHtmlPreviews}=await import('../src/richText.mjs')
  const source='前置说明\n\n```html\n<h1>可见</h1>\n```\n\n后置说明'
  assert.deepEqual(partitionHtmlPreviews(source).map(x=>[x.kind,x.text.trim()]),[['markdown','前置说明'],['preview','<h1>可见</h1>'],['markdown','后置说明']])
  assert.deepEqual(partitionHtmlPreviews('```html\n<div>等待'),[{kind:'markdown',text:'```html\n<div>等待'}])
})

test('完整带文件名 HTML 围栏可以预览；超限仅显示源码并标明原因',async()=>{
  const {partitionHtmlPreviews}=await import('../src/richText.mjs')
  assert.deepEqual(partitionHtmlPreviews('```html index.html\n<button>点我</button>\n```'),[{kind:'preview',text:'<button>点我</button>'}])
  assert.deepEqual(partitionHtmlPreviews('```html index.html\n<button>流式中'),[{kind:'markdown',text:'```html index.html\n<button>流式中'}])
  assert.equal(partitionHtmlPreviews('```html\n'+'x'.repeat(40001)+'\n```')[0].previewUnavailable,true)
  const repeated=partitionHtmlPreviews(Array.from({length:4},()=>'```html\n<b>1</b>\n```').join('\n\n'))
  assert.equal(repeated.filter(p=>p.kind==='preview').length,3)
  assert.equal(repeated.at(-1).previewUnavailable,true)
})

test('助手正文的普通换行不强制断行，保留明确段落和图文位置', () => {
  const text = '晚安\n小溪\n\n明天见\n![思考](思考)\n睡个好觉'
  const html = markdownToHtml(text, { softWrap: true })
  assert.doesNotMatch(html, /<br>/)
  assert.match(html, /<p>晚安\n小溪<\/p>\n<p>明天见\n<img [^>]+alt="思考">\n睡个好觉<\/p>/)
  assert.match(markdownToHtml(text), /晚安<br>小溪/)
})

test('助手段落收行不破坏显式换行、列表、表格与代码', () => {
  const text = '第一行  \n第二行\n\n- 甲\n- 乙\n\n| 名称 |\n| --- |\n| 数据 |\n\n```\n行1\n行2\n```'
  const html = markdownToHtml(text, { softWrap: true })
  assert.match(html, /第一行<br>第二行/)
  assert.match(html, /<li>甲<\/li>\n<li>乙<\/li>/)
  assert.match(html, /<td>数据<\/td>/)
  assert.match(html, /<pre><code>行1\n行2\n<\/code><\/pre>/)
})

test('旧 font 格式只转换正文，不改写代码中的原始 HTML',()=>{
  const literal='<font color="red">x</font>'
  const body=markdownToHtml(literal)
  assert.match(body,/span style="color:red"/)
  const fenced=markdownToHtml('~~~html\n'+literal+'\n~~~')
  assert.match(fenced,/&lt;font/)
  assert.doesNotMatch(fenced,/&lt;span/)
  assert.match(markdownToHtml('`'+literal+'`'),/&lt;font/)
})
test('任务列表保留完成状态，不生成可操作输入框',()=>{
  const html=markdownToHtml('- [x] 完成\n- [ ] 未完成')
  assert.match(html,/aria-label="已完成">✓/)
  assert.match(html,/aria-label="未完成"></)
  assert.doesNotMatch(html,/<input/)
})
test('公式不改动缩进代码、多反引号和长围栏代码，跨段块级公式仍可渲染',async()=>{
  const {markdownWithMath}=await import('../src/richText.mjs')
  for(const source of ['    const formula = "$x^2$"','`` $x^2$ and ` ``','````js\nconst n=1;\n```\n$x^2$\n````']){
    const rendered=markdownWithMath(source)
    assert.deepEqual(rendered.maths,[])
    assert.ok(rendered.html.replace(/<[^>]*>/g,'').includes('$x^2$'))
  }
  assert.deepEqual(markdownWithMath('$$\na^2+\n\nb^2\n$$').maths,[{tex:'a^2+\n\nb^2',display:true}])
})
