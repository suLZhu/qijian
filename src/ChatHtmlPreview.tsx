import {useContext,useMemo,useState} from 'react'
import {highlightedCode} from './richText.mjs'
import {SugarJarScopeContext} from './sugarJarContext'
import {saveUserFavorite} from './sugarJar.mjs'
import {sandboxStateKey} from './sandboxCard.mjs'
import {handleWidgetRequest,widgetStorageKey} from './widgetContext.mjs'
import {SandboxCard} from './SandboxCard'
import {QjChevron} from './icons'

// 聊天 HTML 块 = 真沙盒卡：围栏闭合（流式落定）后才挂载执行，普通网页
// 写法（onclick/addEventListener/定时器/表单）直接能跑；隔离与桥见
// SandboxCard。状态按内容哈希落本地，同一张卡重开恢复，改内容是新卡。
function readInitialState(person:string,id:string):Record<string,unknown>{
  try{
    const saved=JSON.parse(localStorage.getItem(widgetStorageKey(person,id))||'{}')
    if(!saved||typeof saved!=='object'||Array.isArray(saved))return {}
    const snapshot=saved.qijianState&&typeof saved.qijianState==='object'&&!Array.isArray(saved.qijianState)?saved.qijianState:{}
    return {...saved,...snapshot}
  }catch{return {}}
}

export function ChatHtmlPreview({source}:{source:string}){
  const scope=useContext(SugarJarScopeContext)
  const owner=scope?.assistantId||null
  const [saved,setSaved]=useState<{source:string;message:string}|null>(null)
  const person=owner||'shared-preview'
  const id=useMemo(()=>sandboxStateKey(owner,source),[owner,source])
  const initialState=useMemo(()=>readInitialState(person,id),[person,id])
  const code=useMemo(()=>highlightedCode(source,'html'),[source])
  return <section className="qj-html-preview" aria-label="互动卡片">
    <SandboxCard html={source} initialState={initialState}
      onRequest={(op,key,value)=>handleWidgetRequest({op,key,value},{person,id,approved:false})}/>
    <div className="qj-html-preview-foot">
      {owner&&<button type="button" onClick={()=>{
        try{saveUserFavorite(localStorage,{kind:'html',source,language:'html',authorName:scope?.authorName,
          anchor:scope?.conversationId&&scope?.messageId?{conversationId:scope.conversationId,messageId:scope.messageId,assistantId:owner,...(scope.source?{source:scope.source}:{})}:undefined});setSaved({source,message:'已收藏到糖罐'})}
        catch(error){setSaved({source,message:error instanceof Error?error.message:'保存失败'})}
      }}>收藏到糖罐</button>}
      {saved?.source===source&&<span role="status" className="qj-sugar-save-feedback">{saved.message}</span>}
      <details><summary><span className="qj-disclosure-label">查看源码</span><QjChevron/></summary>
        <pre><code dangerouslySetInnerHTML={{__html:code}}/></pre></details>
    </div>
  </section>
}
