// 聊天里的富文本渲染：Markdown + 安全 HTML（折叠 / 表格 / 颜色 / 字号）。
// 先由 marked 转 HTML，再交给 DOMPurify 白名单消毒；最终用 React 注入。
import { Fragment, memo, useContext, useEffect, useMemo, useRef } from 'react'
import DOMPurify from 'dompurify'
import { markdownWithMath, sanitizeInlineStyle, partitionHtmlPreviews } from './richText.mjs'
import katex from 'katex'
import 'katex/dist/katex.min.css'
import './RichText.css'
import {writeClipboardText} from './nativeSystem.mjs'
import {openInAppBrowser} from './openWebPage.mjs'
import {ChatHtmlPreview} from './ChatHtmlPreview'
import {SugarJarScopeContext} from './sugarJarContext'
import {saveUserFavorite} from './sugarJar.mjs'
import {isChatStickerMarkup} from './chatStickerDisplay.mjs'
import {bindCheckedPostimages,usesCheckedPostimage} from './checkedChatImage'

// 只放行排版、链接与受约束的图片；script/iframe/form/svg 等不在名单里。
const ALLOWED_TAGS = [
  'p', 'br', 'strong', 'em', 'del', 'code', 'pre', 'blockquote', 'ul', 'ol', 'li',
  'h1', 'h2', 'h3', 'h4', 'hr', 'table', 'thead', 'tbody', 'tr', 'th', 'td',
  'details', 'summary', 'span', 'div', 'sup', 'sub', 'mark', 'kbd', 'a', 'img',
]
const ALLOWED_ATTR = ['href', 'title', 'target', 'rel', 'colspan', 'rowspan', 'align', 'open', 'style', 'src', 'alt', 'width', 'height', 'loading', 'referrerpolicy', 'class', 'data-qj-math', 'data-lang']

let hooksInstalled = false
function ensureHooks() {
  if (hooksInstalled) return
  hooksInstalled = true
  DOMPurify.addHook('uponSanitizeAttribute', (_node, data) => {
    if(data.attrName==='class'&&!/^(?:qj-syntax-(?:comment|tag|string|number|keyword|type|function)|qj-task-check)$/.test(data.attrValue))data.keepAttr=false
    if (data.attrName === 'style') {
      const clean = sanitizeInlineStyle(data.attrValue)
      if (!clean) data.keepAttr = false
      else data.attrValue = clean
    }
    // 只允许真正的安全链接，javascript: / data: 直接丢弃。
    if (data.attrName === 'href' && !/^(https?:|mailto:|tel:|#)/i.test(String(data.attrValue || '').trim())) {
      data.keepAttr = false
    }
  })
  DOMPurify.addHook('afterSanitizeAttributes', node => {
    if (node.tagName === 'A') {
      node.setAttribute('target', '_blank')
      node.setAttribute('rel', 'noopener noreferrer')
    }
    if (node.tagName === 'IMG') {
      const src = node.getAttribute('src') || ''
      if (!/^(https?:\/\/|data:image\/)/i.test(src)) { node.removeAttribute('src'); return }
      node.setAttribute('loading', 'lazy')
      node.setAttribute('referrerpolicy', 'no-referrer')
    }
  })
}

function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch] || ch))
}

type StickerTextProps={text:string;stickerSources?:ReadonlySet<string>;softWrap?:boolean}
function MarkdownFragment({text,stickerSources,softWrap}:StickerTextProps) {
  const ref=useRef<HTMLDivElement>(null)
  const scope=useContext(SugarJarScopeContext)
  const owner=scope?.assistantId||null
  const canFavorite=!!owner&&scope?.canFavorite!==false
  const html = useMemo(() => {
    if (!text) return ''
    try {
      ensureHooks()
      const rendered=markdownWithMath(text,{softWrap})
      const fragment=DOMPurify.sanitize(rendered.html, {
        RETURN_DOM_FRAGMENT:true,
        ALLOWED_TAGS,
        ALLOWED_ATTR,
        ALLOW_DATA_ATTR: false,
        FORBID_TAGS: ['style', 'script', 'iframe', 'object', 'embed', 'form', 'input', 'button', 'video', 'audio', 'svg', 'math'],
      })
      if(!fragment)return escapeHtml(text)
      for(const slot of fragment.querySelectorAll('[data-qj-math]')){
        const math=rendered.maths[Number(slot.getAttribute('data-qj-math'))]
        if(!math){slot.remove();continue}
        slot.className=math.display?'qj-math qj-math-display':'qj-math'
        slot.removeAttribute('data-qj-math')
        try{slot.innerHTML=katex.renderToString(math.tex,{displayMode:math.display,throwOnError:false,trust:false,strict:false})}
        catch{slot.textContent=math.tex}
      }
      for(const image of fragment.querySelectorAll('img')){
        const src=image.getAttribute('src')||''
        if(stickerSources&&isChatStickerMarkup({src,alt:image.getAttribute('alt'),title:image.getAttribute('title')},stickerSources)){
          image.classList.add('qj-chat-sticker')
        }
        if(usesCheckedPostimage(src)){
          image.removeAttribute('src')
          image.dataset.checkedPostimage=src
          image.hidden=true
        }
      }
      for(const target of fragment.querySelectorAll('table, pre, blockquote')){
        if(target.parentElement?.closest('table, pre, blockquote'))continue
        const wrapper=document.createElement('div')
        wrapper.className='qj-rich-copy-block'+(target.tagName==='PRE'?' is-code':'')
        const toolbar=document.createElement('div')
        toolbar.className='qj-rich-copy-toolbar'
        const lang=target.tagName==='PRE'?target.getAttribute('data-lang'):''
        if(target.tagName==='PRE'){const label=document.createElement('span');label.className='qj-code-lang';label.textContent=lang||'代码';toolbar.append(label)}
        const button=document.createElement('button')
        button.type='button'
        button.dataset.copyBlock=''
        button.textContent='复制'
        button.setAttribute('aria-label',target.tagName==='TABLE'?'复制表格':target.tagName==='PRE'?'复制代码':'复制这段')
        toolbar.append(button)
        if(canFavorite&&target.tagName==='PRE'&&target.querySelector('code')){
          const save=document.createElement('button');save.type='button';save.dataset.sugarBlock='';save.textContent='收藏';save.setAttribute('aria-label','收藏代码到糖罐');toolbar.append(save)
        }
        target.replaceWith(wrapper)
        wrapper.append(toolbar,target)
      }
      const serialized=document.createElement('template')
      serialized.content.append(fragment)
      return serialized.innerHTML
    } catch {
      return escapeHtml(text)
    }
  },[text,stickerSources,softWrap,canFavorite])

  const markup=useMemo(()=>({__html:html}),[html])
  useEffect(()=>ref.current?bindCheckedPostimages(ref.current):undefined,[html])

  // 链接在栖间内置浏览器打开（花园论坛等不跳外部浏览器），关闭即返回聊天。
  const onClick = (event: React.MouseEvent<HTMLDivElement>) => {
    const save=(event.target as HTMLElement).closest<HTMLButtonElement>('button[data-sugar-block]')
    if(save&&owner&&canFavorite){
      event.preventDefault();event.stopPropagation()
      const block=save.closest('.qj-rich-copy-block')
      const source=block?.querySelector('pre code')?.textContent||''
      const language=block?.querySelector('pre')?.getAttribute('data-lang')||undefined
      try{saveUserFavorite(localStorage,{kind:language==='html'||language==='htm'?'html':'code',source,language,authorName:scope?.authorName,
        ...(scope?.private?{private:true}:{}),
        anchor:scope?.conversationId&&scope?.messageId?{conversationId:scope.conversationId,messageId:scope.messageId,assistantId:owner,...(scope.source?{source:scope.source}:{})}:undefined})
        save.textContent='已收藏';save.title='已收藏到糖罐'}
      catch(error){save.textContent='保存失败';save.title=error instanceof Error?error.message:'保存失败'}
      setTimeout(()=>{if(save.isConnected)save.textContent='收藏'},1800);return
    }
    const copy=(event.target as HTMLElement).closest<HTMLButtonElement>('button[data-copy-block]')
    if(copy){
      const block=copy.closest('.qj-rich-copy-block')?.lastElementChild
      if(!block)return
      event.preventDefault();event.stopPropagation()
      const value=block instanceof HTMLTableElement
        ?Array.from(block.rows).map(row=>Array.from(row.cells).map(cell=>cell.innerText.replace(/\s+/gu,' ').trim()).join('\t')).join('\n')
        :block instanceof HTMLElement&&block.tagName==='BLOCKQUOTE'?block.innerText:block.textContent||''
      void writeClipboardText(value).then(ok=>{
        copy.textContent=ok?'已复制':'复制失败'
        setTimeout(()=>{if(copy.isConnected)copy.textContent='复制'},1400)
      })
      return
    }
    const anchor = (event.target as HTMLElement).closest('a')
    if (!anchor) return
    const href = anchor.getAttribute('href') || ''
    if (!/^https?:/i.test(href)) return
    event.preventDefault()
    openInAppBrowser(href, anchor.textContent?.trim().slice(0,80) || '')
  }

  return <div ref={ref} className="rich-markdown" onClick={onClick} dangerouslySetInnerHTML={markup} />
}

export const RichText=memo(function RichText({text,previewHtml=false,stickerSources,softWrap}:StickerTextProps&{previewHtml?:boolean}){
  const parts=useMemo(()=>previewHtml?partitionHtmlPreviews(text):[{kind:'markdown',text}],[text,previewHtml])
  return <div className={'rich-text'+(parts.every(part=>part.kind==='preview')?' qj-html-only':'')}>{parts.map((part,index)=>part.kind==='preview'?<ChatHtmlPreview key={index} source={part.text}/>:<Fragment key={index}>{'previewUnavailable' in part&&part.previewUnavailable&&<p role="status">网页卡超过预览上限（每张 40000 字符、每条 3 张），仅显示源码。</p>}<MarkdownFragment text={part.text} stickerSources={stickerSources} softWrap={softWrap}/></Fragment>)}</div>})
