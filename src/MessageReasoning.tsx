import {useEffect,useRef,useState} from 'react'
import {IconTranslate,QjChevron} from './icons'
import {cleanupMessageText} from './messageCleanup.mjs'
import {needsChineseTranslation} from './messagePresentation.mjs'
import './MessageReasoning.css'

type Props={
  source:string
  onTranslate?:(text:string)=>Promise<string>
  /** 思考耗时标签（开关开且有真数据才传，如「思考 12.3s」）。 */
  durationLabel?:string
  /** 自动翻译英文思考：生成完成、英文为主时自动走手动翻译通道。 */
  autoTranslate?:boolean
}

// 自动翻译节制：同一段思考整个会话只自动翻一次（成功结果缓存，
// 滚动重挂载不重复烧量）；失败不自动重试、明示错误，手动按钮
// 仍可重试。手动翻译成功同样进缓存。
const translationCache=new Map<string,string>()
const autoAttempted=new Set<string>()
const CACHE_LIMIT=64
function cacheTranslation(source:string,text:string){
  if(translationCache.size>=CACHE_LIMIT)translationCache.delete(translationCache.keys().next().value as string)
  translationCache.set(source,text)
}

function ReasoningParagraphs({text}:{text:string}){
  return <>{text.trim().split(/\r?\n(?:[ \t]*\r?\n)+/).filter(Boolean).map((paragraph,index)=>
    <p key={index}>{paragraph}</p>)}</>
}

export function MessageReasoning({source,onTranslate,durationLabel,autoTranslate}:Props){
  const translating=useRef(false)
  const [busy,setBusy]=useState(false)
  const [translation,setTranslation]=useState<{source:string;text:string;error?:boolean}|undefined>(()=>{
    const cached=translationCache.get(source)
    return cached?{source,text:cached}:undefined
  })
  const result=translation?.source===source?translation:undefined
  async function translate(auto=false){
    if(!onTranslate||translating.current)return
    const cached=translationCache.get(source)
    if(cached){setTranslation({source,text:cached});return}
    translating.current=true
    setBusy(true)
    setTranslation(undefined)
    try{
      const text=await onTranslate(source)
      cacheTranslation(source,text)
      setTranslation({source,text})
    }catch(error){
      // 失败明示不静默：错误行留在思考块里，手动按钮可重试。
      setTranslation({source,text:(auto?'自动翻译失败：':'翻译失败：')+(error instanceof Error?error.message:'请重试。'),error:true})
    }finally{
      translating.current=false
      setBusy(false)
    }
  }
  useEffect(()=>{
    if(!autoTranslate||!onTranslate)return
    if(!needsChineseTranslation(source))return
    if(translationCache.has(source)||autoAttempted.has(source))return
    autoAttempted.add(source)
    void translate(true)
    // translate 读最新 source/onTranslate；只按开关与原文触发一次。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  },[autoTranslate,source])
  return <details className="reasoning qj-model-reasoning">
    <summary>
      <QjChevron leading className="qj-reasoning-chevron"/><span className="qj-disclosure-label">思考过程{durationLabel?' · '+durationLabel:''}</span>
    {onTranslate&&<span className="qj-reasoning-tools">
      {busy&&<span className="qj-reasoning-progress" role="status" aria-label="正在翻译">
        <i aria-hidden="true"/><i aria-hidden="true"/><i aria-hidden="true"/>
      </span>}
      <button data-icon-action="" type="button" className="qj-reasoning-translate" aria-label="翻译思考过程" title="翻译"
        disabled={busy} onClick={event=>{event.preventDefault();event.stopPropagation();void translate()}}><IconTranslate size={11}/></button>
    </span>}
    </summary>
    <div className="qj-reasoning-body">
      <div><ReasoningParagraphs text={cleanupMessageText(source)}/></div>
      {result&&<div className="qj-reasoning-result" role={result.error?'status':undefined}><ReasoningParagraphs text={result.text}/></div>}
    </div>
  </details>
}
