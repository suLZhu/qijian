import {useRef,useState} from 'react'
import {IconChevronRight,IconTranslate} from './icons'
import {cleanupMessageText} from './messageCleanup.mjs'
import './MessageReasoning.css'

type Props={
  source:string
  onTranslate?:(text:string)=>Promise<string>
  onInspect:(element:HTMLElement)=>void
}

export function MessageReasoning({source,onTranslate,onInspect}:Props){
  const header=useRef<HTMLElement>(null)
  const translating=useRef(false)
  const [busy,setBusy]=useState(false)
  const [translation,setTranslation]=useState<{source:string;text:string;error?:boolean}>()
  const result=translation?.source===source?translation:undefined
  async function translate(){
    if(!onTranslate||translating.current)return
    if(header.current)onInspect(header.current)
    translating.current=true
    setBusy(true)
    setTranslation(undefined)
    try{
      setTranslation({source,text:await onTranslate(source)})
    }catch(error){
      setTranslation({source,text:error instanceof Error?error.message:'翻译失败，请重试。',error:true})
    }finally{
      translating.current=false
      setBusy(false)
    }
  }
  return <details className="reasoning qj-model-reasoning">
    <summary ref={header} onClick={event=>onInspect(event.currentTarget)}>
      <IconChevronRight size={12} className="qj-reasoning-chevron"/>思考过程
    </summary>
    {onTranslate&&<div className="qj-reasoning-tools">
      {busy&&<span className="qj-reasoning-progress" role="status" aria-label="正在翻译">
        <i aria-hidden="true"/><i aria-hidden="true"/><i aria-hidden="true"/>
      </span>}
      <button type="button" className="qj-reasoning-translate" aria-label="翻译思考过程" title="翻译"
        disabled={busy} onClick={()=>void translate()}><IconTranslate size={14}/></button>
    </div>}
    <div className="qj-reasoning-body">
      <div>{cleanupMessageText(source)}</div>
      {result&&<div className="qj-reasoning-result" role={result.error?'status':undefined}>{result.text}</div>}
    </div>
  </details>
}
