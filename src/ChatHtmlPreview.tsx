import {useContext,useMemo,useState} from 'react'
import {highlightedCode} from './richText.mjs'
import {SugarJarScopeContext} from './sugarJarContext'
import {saveUserFavorite} from './sugarJar.mjs'
import {sandboxStateKey} from './sandboxCard.mjs'
import {handleWidgetRequest,readWidgetInitialState} from './widgetContext.mjs'
import {SandboxCard} from './SandboxCard'
import {QjChevron} from './icons'
import {writeClipboardText} from './nativeSystem.mjs'

// 聊天 HTML 块 = 真沙盒卡：围栏闭合（流式落定）后才挂载执行，普通网页
// 写法（onclick/addEventListener/定时器/表单）直接能跑；隔离与桥见
// SandboxCard。状态身份只认助手+内容：流式中/落盘后/糖罐里/L3 里
// 同一张卡同一桶（收藏可见性与身份解耦，见 sugarJarContext）。
// 旧分叉桶（shared-preview）兼容读垫底、首次写入折叠迁移。
export function ChatHtmlPreview({source}:{source:string}){
  const scope=useContext(SugarJarScopeContext)
  const owner=scope?.assistantId||null
  const id=useMemo(()=>sandboxStateKey(owner,source),[owner,source])
  // 与自定义微件一样，换助手/内容必须换 React 实例和 iframe，不能复用旧 JS 状态。
  return <ChatHtmlCard key={id} source={source} id={id}/>
}
function ChatHtmlCard({source,id}:{source:string;id:string}){
  const scope=useContext(SugarJarScopeContext)
  const owner=scope?.assistantId||null
  const [saved,setSaved]=useState<{source:string;message:string}|null>(null)
  const person=owner||'shared-preview'
  const legacy=useMemo(()=>owner?{person:'shared-preview',id:sandboxStateKey(null,source)}:undefined,[owner,source])
  const initialState=useMemo(()=>readWidgetInitialState(localStorage,person,id,legacy),[person,id,legacy])
  const code=useMemo(()=>highlightedCode(source,'html'),[source])
  const canFavorite=!!owner&&scope?.canFavorite!==false
  return <section className="qj-html-preview" aria-label="互动卡片">
    <SandboxCard html={source} initialState={initialState}
      onRequest={(op,key,value)=>handleWidgetRequest({op,key,value},
        // qijian.context() 与微件同口径：有助手身份即接通有限摘要
        // （readWidgetContext 已滤 L3/私密），无身份不给。
        {person,id,approved:!!owner,legacy})}/>
    <div className="qj-html-preview-foot">
      <button type="button" aria-label="复制卡片源码" onClick={()=>{void writeClipboardText(source).then(ok=>setSaved({source,message:ok?'已复制源码':'复制失败'}))}}>复制源码</button>
      {canFavorite&&<button type="button" onClick={()=>{
        try{saveUserFavorite(localStorage,{kind:'html',source,language:'html',authorName:scope?.authorName,
          ...(scope?.private?{private:true}:{}),
          anchor:scope?.conversationId&&scope?.messageId?{conversationId:scope.conversationId,messageId:scope.messageId,assistantId:owner,...(scope.source?{source:scope.source}:{})}:undefined});setSaved({source,message:'已收藏到糖罐'})}
        catch(error){setSaved({source,message:error instanceof Error?error.message:'保存失败'})}
      }}>收藏到糖罐</button>}
      {saved?.source===source&&<span role="status" className="qj-sugar-save-feedback">{saved.message}</span>}
      <details><summary><span className="qj-disclosure-label">查看源码</span><QjChevron/></summary>
        <pre><code dangerouslySetInnerHTML={{__html:code}}/></pre></details>
    </div>
  </section>
}
