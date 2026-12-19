import {useRef,useState} from 'react'
import {IconTranslate,QjChevron} from './icons'
import {cleanupMessageText} from './messageCleanup.mjs'
import './MessageReasoning.css'

type Props={
  source:string
  onTranslate?:(text:string)=>Promise<string>
}

function ReasoningParagraphs({text}:{text:string}){
  return <>{text.trim().split(/\r?\n(?:[ \t]*\r?\n)+/).filter(Boolean).map((paragraph,index)=>
    <p key={index}>{paragraph}</p>)}</>
}

export function MessageReasoning({source,onTranslate}:Props){
  const translating=useRef(false)
  const [busy,setBusy]=useState(false)
  const [translation,setTranslation]=useState<{source:string;text:string;error?:boolean}>()
  const result=translation?.source===source?translation:undefined
  async function translate(){
    if(!onTranslate||translating.current)return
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
    <summary>
      <QjChevron leading className="qj-reasoning-chevron"/><span className="qj-disclosure-label">思考过程</span>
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
