import {useContext,useLayoutEffect,useMemo,useRef,useState} from 'react'
import createDOMPurify from 'dompurify'
import {highlightedCode} from './richText.mjs'
import {SugarJarScopeContext} from './sugarJarContext'
import {saveSugarCard} from './sugarJar.mjs'
import {QjChevron} from './icons'

// Separate purifier from the chat's rich text. Preview never needs links,
// resources, forms, event handlers, browsing context access, or JavaScript.
const purifier=createDOMPurify(window)
const tags=['main','section','article','aside','header','footer','nav','figure','figcaption','div','span','p','h1','h2','h3','h4','h5','h6','b','i','strong','em','sup','sub','br','hr','ul','ol','li','table','thead','tbody','tr','th','td','caption','pre','code','blockquote','details','summary','button','label','small','mark','progress','meter']
const attrs=['class','id','style','title','alt','lang','dir','start','colspan','rowspan','open','disabled','role','aria-label','value','max','min']
function makeFrame(source:string,theme:string){
  const styles=[...source.matchAll(/<style\b[^>]*>([\s\S]*?)<\/style\s*>/gi)].map(m=>m[1]).join('\n').slice(0,10000).replace(/</g,'')
  const body=purifier.sanitize(source,{
    ALLOWED_TAGS:tags,ALLOWED_ATTR:attrs,ALLOW_DATA_ATTR:false,ALLOW_ARIA_ATTR:false,
    FORBID_TAGS:['script','style','iframe','object','embed','form','link','base','meta','svg','math','img'],
  })
  const csp="default-src 'none'; style-src 'unsafe-inline'; script-src 'none'; connect-src 'none'; form-action 'none'; base-uri 'none'"
  return '<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta http-equiv="Content-Security-Policy" content="'+csp+'"><style>'+theme+'html{overflow-wrap:anywhere}body{margin:12px;font-family:system-ui,sans-serif}*,*::before,*::after{box-sizing:border-box}'+styles+'</style></head><body>'+body+'</body></html>'
}
export function ChatHtmlPreview({source}:{source:string}){
  const owner=useContext(SugarJarScopeContext)
  const [saved,setSaved]=useState<{source:string;message:string}|null>(null)
  const host=useRef<HTMLElement>(null)
  const [theme,setTheme]=useState('')
  useLayoutEffect(()=>{
    const el=host.current
    if(!el)return
    const update=()=>{
      const css=getComputedStyle(el)
      setTheme('html{color:'+css.color+';background:'+css.backgroundColor+'}')
    }
    update()
    const observer=new MutationObserver(update)
    for(const root of [el.closest('.assistant-theme-scope'),el.closest('.qj-preview'),document.documentElement]){
      if(root)observer.observe(root,{attributes:true,attributeFilter:['style','data-theme','class']})
    }
    return ()=>observer.disconnect()
  },[])
  const doc=useMemo(()=>makeFrame(source,theme),[source,theme])
  // Source shown strictly as escaped code; preview markup stays in sandbox.
  const code=useMemo(()=>highlightedCode(source,'html'),[source])
  return <section ref={host} className="qj-html-preview" aria-label="网页预览">
    <iframe title="网页预览" sandbox="" referrerPolicy="no-referrer" srcDoc={doc}/>
    {owner&&<button type="button" onClick={()=>{
      try{saveSugarCard(localStorage,owner,{kind:'html',source});setSaved({source,message:'已存进糖罐'})}
      catch(error){setSaved({source,message:error instanceof Error?error.message:'保存失败'})}
    }}>存进糖罐</button>}
    {saved?.source===source&&<span role="status" className="qj-sugar-save-feedback">{saved.message}</span>}
    <details><summary><span className="qj-disclosure-label">查看网页源码</span><QjChevron/></summary><pre><code dangerouslySetInnerHTML={{__html:code}}/></pre></details>
  </section>
}
