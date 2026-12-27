// 聊天富文本：Markdown（表格、代码块、列表、标题）+ 少量安全 HTML。
//
// 纯函数放这里，便于 Node 单测；真正的 DOM 消毒在 RichText.tsx 用 DOMPurify 做。
// 只保留「排版」需要的内联样式，任何可能影响页面结构的 CSS（position / url / display…）
// 一律丢弃——模型输出不可信，绝不允许改到气泡以外的界面。
import { marked, Marked } from 'marked'
import { resolveChatStickerUrl } from './chatStickerMap.mjs'

marked.setOptions({ gfm: true, breaks: true })

const COLOR_RE = /^(#[0-9a-f]{3,8}|rgba?\([^)]{1,60}\)|hsla?\([^)]{1,60}\)|[a-z]{3,20})$/i
const SIZE_RE = /^(\d{1,3}(?:\.\d+)?)(px|em|rem|%)$/

/** 过滤内联 style：只留颜色 / 字号 / 字重 / 下划线，数值做上下限约束。 */
export function sanitizeInlineStyle(style) {
  const kept = []
  for (const part of String(style || '').split(';')) {
    const index = part.indexOf(':')
    if (index < 0) continue
    const prop = part.slice(0, index).trim().toLowerCase()
    const value = part.slice(index + 1).trim()
    if (!value) continue
    if (prop === 'color' || prop === 'background-color') {
      if (COLOR_RE.test(value)) kept.push(prop + ':' + value)
    } else if (prop === 'font-size') {
      const match = SIZE_RE.exec(value)
      if (!match) continue
      const size = Number(match[1])
      const unit = match[2]
      const ok = unit === 'px' ? size >= 8 && size <= 48
        : unit === '%' ? size >= 50 && size <= 300
          : size >= 0.6 && size <= 3
      if (ok) kept.push('font-size:' + value)
    } else if (prop === 'font-weight') {
      if (/^(normal|bold|[1-9]00)$/i.test(value)) kept.push('font-weight:' + value)
    } else if (prop === 'text-decoration') {
      if (/^(underline|line-through|none)$/i.test(value)) kept.push('text-decoration:' + value)
    }
  }
  return kept.join(';')
}

// <font color size> 在老模型输出里很常见；先转成可过滤的 span，再交给 DOMPurify。
const FONT_SIZES = ['', '12px', '13px', '15px', '17px', '19px', '22px', '26px']
export function normalizeRichText(text) {
  return String(text || '')
    .replace(/<font\b([^>]*)>/gi, (_match, attrs) => {
      const color = /color\s*=\s*["']?([^"'\s>]+)/i.exec(attrs)?.[1] || ''
      const size = /size\s*=\s*["']?([1-7])/i.exec(attrs)?.[1] || ''
      const styles = []
      if (color && COLOR_RE.test(color)) styles.push('color:' + color)
      if (size) styles.push('font-size:' + FONT_SIZES[Number(size)])
      return styles.length ? '<span style="' + styles.join(';') + '">' : '<span>'
    })
    .replace(/<\/font\s*>/gi, '</span>')
}

// 公式走 marked 自身的词法扩展；先识别真正的代码/行内代码，再识别公式。
// 不在 Markdown 原文上全局替换，避免代码中的美元符号和反引号被篡改。
function mathExtensions(maths){
  const render=token=>{
    const index=maths.length
    maths.push({tex:token.tex.trim(),display:token.display})
    return '<span data-qj-math="'+index+'"></span>'
  }
  return [{
    name:'qjMathBlock',level:'block',
    start(src){return /(?:^|\n) {0,3}(?:\$\$|\\\[)/.exec(src)?.index},
    tokenizer(src){
      const match=/^ {0,3}(?:\$\$([\s\S]+?)\$\$|\\\[([\s\S]+?)\\\])[ \t]*(?:\r?\n|$)/.exec(src)
      if(match)return {type:'qjMathBlock',raw:match[0],tex:match[1]??match[2],display:true}
    },
    renderer:render,
  },{
    name:'qjMathInline',level:'inline',
    start(src){return /\$|\\[[(]/.exec(src)?.index},
    tokenizer(src){
      const match=/^\$\$([\s\S]+?)\$\$|^\\\[([\s\S]+?)\\\]|^\\\(([^\n]+?)\\\)|^\$(?![\s$])((?:\\.|[^$\\\n])+?)(?<![\s\\])\$(?!\d)/.exec(src)
      if(!match)return
      if(match[4]&&!/[\\^_{}]|[a-zA-Z]/.test(match[4]))return
      return {type:'qjMathInline',raw:match[0],tex:match[1]??match[2]??match[3]??match[4],display:match[1]!==undefined||match[2]!==undefined}
    },
    renderer:render,
  }]
}

export function markdownWithMath(text, { softWrap = false } = {}) {
  const source=String(text||'')
  const maths=[]
  if (!source.trim()) return { html: '', maths }
  const renderer=new marked.Renderer()
  // 旧 font 只转换 HTML token，不能改写围栏/行内代码中的原始源码。
  renderer.html=({text})=>normalizeRichText(text)
  // GFM 勾选项只展示状态：不放行可操作 input，也不在消毒时丢掉完成标记。
  renderer.checkbox=({checked})=>'<span class="qj-task-check" aria-label="'+(checked?'已完成':'未完成')+'">'+(checked?'✓':'')+'</span>'
  renderer.code=({text,lang})=>{
    const label=String(lang||'').trim().split(/\s+/)[0].slice(0,32)
    return '<pre'+(label?' data-lang="'+label.replace(/[^A-Za-z0-9#+._-]/g,'')+'"':'')+'><code>'+highlightedCode(text,lang)+'\n</code></pre>\n'
  }
  const renderImage=renderer.image
  renderer.image=function(token){
    const href=resolveChatStickerUrl(token.href,token.text)
    return renderImage.call(this,href?{...token,href}:token)
  }
  const parser=new Marked({extensions:mathExtensions(maths)})
  const html = parser.parse(source, { async: false, gfm: true, breaks: !softWrap, renderer })
  return { html: typeof html === 'string' ? html : '', maths }
}

/** Markdown → HTML（不消毒；消毒在浏览器端交给 DOMPurify）。 */
export function markdownToHtml(text, options = {}) {
  return markdownWithMath(text, options).html
}

const ESCAPE={'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}
const escapeCode=s=>s.replace(/[&<>"']/g,c=>ESCAPE[c])
const keywords=/^(?:async|await|break|case|catch|class|const|continue|def|elif|else|enum|export|extends|false|finally|for|from|function|if|import|in|interface|let|new|nil|None|null|print|raise|return|self|static|struct|super|switch|this|throw|true|try|type|undefined|using|var|void|while|with|yield|True|False|SELECT|WHERE|FROM|INSERT|UPDATE|DELETE|JOIN|AND|AS)$/
const supported=/^(?:html?|xml|svg|css|scss|js|javascript|jsx|ts|typescript|tsx|json|py|python|sh|bash|shell|sql|go|rs|rust|java|c|cpp|cs)$/
export function highlightedCode(text,language){
  const source=String(text||'')
  const lang=String(language||'').toLowerCase().split(/\s+/)[0]
  if(!supported.test(lang)||source.length>40000)return escapeCode(source)
  const html=/^(?:html?|xml|svg)$/.test(lang)
  const scriptComment=!/^(?:css|scss|json|html?|xml|svg)$/.test(lang)
  const hashComment=/^(?:py|python|sh|bash|shell)$/.test(lang)
  const pattern=html? /<!--[\s\S]*?-->|<\/?[\w:-]+|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|\b\d+(?:\.\d+)?\b/g
    :new RegExp((scriptComment?'//[^\\n]*|':'')+(hashComment?'#[^\\n]*|':'')+String.raw`/\*[\s\S]*?\*/|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|\x60(?:\\.|[^\x60\\])*\x60|\b\d+(?:\.\d+)?\b|[A-Za-z_$][\w$]*`,'g')
  let last=0,out=''
  for(const match of source.matchAll(pattern)){
    const raw=match[0],start=match.index
    const after=source.slice(start+raw.length)
    const kind=/^(?:<!--|\/\/|\/\*|#)/.test(raw)?'comment':raw.startsWith('<')?'tag':/^["'\x60]/.test(raw)?'string':/^\d/.test(raw)?'number':keywords.test(raw)?'keyword'
      :/^[A-Z]/.test(raw)?'type':/^\s*\(/.test(after)?'function':''
    out+=escapeCode(source.slice(last,start))
    out+=kind?'<span class="qj-syntax-'+kind+'">'+escapeCode(raw)+'</span>':escapeCode(raw)
    last=start+raw.length
  }
  return out+escapeCode(source.slice(last))
}

export function partitionHtmlPreviews(source){
  const text=String(source||'')
  if(!/(?:`{3,}|~{3,})[ \t]*html?\b/i.test(text))return [{kind:'markdown',text}]
  const parts=[]
  let remaining='',count=0,unavailable=false
  for(const token of marked.lexer(text)){
    const fence=token.type==='code'&&/^ {0,3}(`{3,}|~{3,})[ \t]*html?(?:[ \t]+[^\r\n]+)?[ \t]*\r?\n/i.exec(token.raw)
    const closed=fence&&new RegExp('\\n {0,3}'+fence[1][0]+'{'+fence[1].length+',}[ \\t]*(?:\\n|$)').test(token.raw.slice(fence[0].length-1))
    if(!closed||!token.text?.trim()){remaining+=token.raw;continue}
    if(count>=3||token.text.length>40000){remaining+=token.raw;unavailable=true;continue}
    if(remaining.trim())parts.push({kind:'markdown',text:remaining,...(unavailable?{previewUnavailable:true}:{})})
    parts.push({kind:'preview',text:token.text})
    remaining='';unavailable=false;count++
  }
  if(remaining.trim()||!parts.length)parts.push({kind:'markdown',text:remaining,...(unavailable?{previewUnavailable:true}:{})})
  return parts
}
