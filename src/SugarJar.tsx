import {ExpandableTextarea} from './ExpandableTextarea'
import {recordFailure} from './useFailureNotice'
import {useState,useEffect,type FormEvent} from 'react'
import {ChatHtmlPreview} from './ChatHtmlPreview'
import {SugarJarScopeContext} from './sugarJarContext'
import {writeClipboardText} from './nativeSystem.mjs'
import {
  readSugarJar,removeSugarCard,saveSugarCard,readUserFavorites,removeUserFavorite,
  USER_SUGAR_OWNER,SUGAR_JAR_UPDATED,type SugarCard,type SugarCardInput,
} from './sugarJar.mjs'
import {confirmDialog} from './uiDialog'
import {SelectField} from './ThemedFields'
import type {CandyChatTarget} from './CandyCabinet'
import './SugarJar.css'
import jarArt from './assets/phone-objects/sugar.svg'

// 糖罐一页两区、归属分清不串：
// - 我的收藏（顾惟）：聊天里收藏的文字句与代码/交互卡，带锚点跳回原处；
// - {助手}的糖罐：他自己存的代码卡，顾惟串门看。
// 糖果柜是助手的情感糖，在另一页，不混进来；这里不预填任何收藏。
type Assistant={id:string;name:string}
const newCard=():SugarCardInput=>({title:'',source:'',kind:'code'})
const kindLabel=(card:SugarCard)=>card.kind==='html'?'HTML 动画'
  :card.kind==='text'?'文字':(card.language?card.language+' 代码':'代码片段')
// 作者标记（P1-7）：助手罐里分清谁放的、谁最后改的；存量无标记
// 如实说未标记。顾惟收藏区沿用 authorName（原话作者），不套这套。
const authorLabel=(card:SugarCard,scopeName:string,userName:string)=>{
  const name=(id?:string)=>id==='user'?userName:id?scopeName:''
  const author=card.authorId?name(card.authorId)+'放的':'作者未标记（旧卡片）'
  return card.lastEditedBy&&card.lastEditedBy!==card.authorId
    ?author+' · '+name(card.lastEditedBy)+'改过':author
}

export function SugarJar({owner,assistants,onOpenChat,messageExists,userName='我',section:controlledSection,onSectionChange}:{
  owner:string;assistants:Assistant[];userName?:string;section?:'mine'|'assistant';onSectionChange?:(section:'mine'|'assistant')=>void
  onOpenChat?:(target:CandyChatTarget)=>void
  messageExists?:(target:CandyChatTarget)=>boolean
}){
  const selected=owner
  const [localSection,setLocalSection]=useState<'mine'|'assistant'>('mine')
  const section=controlledSection??localSection
  const setSection=onSectionChange??setLocalSection
  const [open,setOpen]=useState<string|null>(null)
  const [draft,setDraft]=useState<SugarCardInput|null>(null)
  const [notice,setNotice]=useState('')
  const [,refresh]=useState(0)
  const scope=assistants.find(item=>item.id===selected)
  useEffect(()=>{
    const update=(event:Event)=>{
      const detail=(event as CustomEvent).detail
      if(detail===selected||detail===USER_SUGAR_OWNER||event.type==='storage')refresh(n=>n+1)
    }
    window.addEventListener(SUGAR_JAR_UPDATED,update);window.addEventListener('storage',update)
    return()=>{window.removeEventListener(SUGAR_JAR_UPDATED,update);window.removeEventListener('storage',update)}
  },[selected])
  let cards:SugarCard[]=[],readError=''
  try{cards=section==='mine'?readUserFavorites(localStorage):scope?readSugarJar(localStorage,scope.id):[]}
  catch(error){readError=error instanceof Error?error.message:'糖罐读取失败，原数据已保留'}
  const card=cards.find(row=>row.id===open)
  if(!scope&&section==='assistant')return <p role="status">找不到这只糖罐。</p>
  const mine=section==='mine'
  function save(event:FormEvent){
    event.preventDefault()
    if(!draft||!scope)return
    try{const result=saveSugarCard(localStorage,scope.id,{...draft,actorId:'user'});setOpen(result.id);setDraft(null);refresh(n=>n+1);setNotice('已保存，标明是你动的')}
    catch(error){setNotice(recordFailure(error instanceof Error?error.message:'保存失败','糖罐'))}
  }
  const remove=async(row:SugarCard)=>{
    if(!await confirmDialog({title:mine?'取消收藏？':'移出糖罐？',message:mine?'只删这张本地卡，不改原来的聊天。':'这是'+(scope?.name||'助手')+'糖罐里的卡，移出后他那边就没有了。只删这张本地卡，不改原来的聊天。',confirmLabel:mine?'取消收藏':'移出'}))return
    try{
      const done=mine?removeUserFavorite(localStorage,row.id):scope?removeSugarCard(localStorage,scope.id,row.id):false
      if(done){refresh(n=>n+1);setOpen(current=>current===row.id?null:current);setNotice(mine?'已取消收藏':'已移出糖罐')}
    }catch{setNotice(recordFailure('没有删掉，请重试','糖罐'))}
  }
  const targetOf=(row:SugarCard):CandyChatTarget|null=>row.anchor?{
    owner:row.anchor.assistantId||selected,
    conversationId:row.anchor.conversationId,
    messageId:row.anchor.messageId,
    source:row.anchor.source==='group'?'group':'private',
  }:null
  return <section className="qj-sugar-jar" aria-label="糖罐">
    <div className="qj-sugar-head">
      <span className="qj-sugar-title"><img src={jarArt} alt="" aria-hidden="true"/><span>
        <small>收藏 · SUGAR JAR</small>
        <b>{mine?userName+'的收藏':(scope?.name||'')+'的糖罐'}</b>
        <small>{cards.length} 张{mine?'收藏':'收藏卡片'}</small></span></span>
      {!mine&&<button type="button" disabled={!!readError} onClick={()=>{setDraft(newCard());setOpen(null);setNotice('')}}>新卡片</button>}
    </div>
    <div className="qj-sugar-sections" role="tablist" aria-label="糖罐分区">
      <button type="button" role="tab" aria-selected={mine} aria-pressed={mine}
        onClick={()=>{setSection('mine');setOpen(null);setDraft(null);setNotice('')}}>我的收藏</button>
      <button type="button" role="tab" aria-selected={!mine} aria-pressed={!mine}
        onClick={()=>{setSection('assistant');setOpen(null);setDraft(null);setNotice('')}}>{scope?.name||'助手'}的糖罐</button>
    </div>
    {!mine&&<p className="qj-sugar-notice">{scope?.name}的糖罐，你串门查看；新建、编辑、移出会标明是你动的。这里没有分享给另一位的入口。</p>}
    {readError?<p role="alert">{readError}</p>:draft?<form className="qj-sugar-form" onSubmit={save}>
      <label>卡片名称<input maxLength={64} value={draft.title} onChange={e=>setDraft({...draft,title:e.currentTarget.value})}/></label>
      <label>类型<SelectField ariaLabel="类型" value={draft.kind} options={[{value:'code',label:'代码片段'},{value:'html',label:'HTML 动画'}]} onChange={next=>setDraft({...draft,kind:next==='html'?'html':'code'})}/></label>
      <ExpandableTextarea fieldLabel="源码" required maxLength={40000} value={draft.source} spellCheck={false} onChange={e=>setDraft({...draft,source:e.currentTarget.value})}/>
      <div className="qj-sugar-actions"><button type="button" onClick={()=>setDraft(null)}>取消</button><button type="submit">保存</button></div>
    </form>:card?(()=>{const target=targetOf(card);const exists=target?(messageExists?messageExists(target):true):false
      return <article className="qj-sugar-card" key={card.id}>
      <div className="qj-sugar-actions">
        <button type="button" onClick={()=>{setOpen(null);setNotice('')}}>返回卡片</button>
        {!mine&&<button type="button" onClick={()=>setDraft(card)}>编辑</button>}
        <button type="button" onClick={()=>void writeClipboardText(card.source).then(ok=>setNotice(ok?'已复制':recordFailure('复制失败','糖罐')))}>复制</button>
        {target&&exists&&onOpenChat&&<button type="button" onClick={()=>onOpenChat(target)}>回原聊天</button>}
        <button type="button" onClick={()=>void remove(card)}>{mine?'取消收藏':'移出'}</button>
      </div>
      <h2>{card.title}</h2>
      <p className="qj-sugar-meta">{kindLabel(card)}
        {mine?(card.authorName?' · '+card.authorName:''):' · '+authorLabel(card,scope?.name||'助手',userName)}
        {card.partial?' · 选中的一句':''}
        {target&&!exists?' · 原消息已删除，快照还留着':''}</p>
      {card.kind==='html'?<SugarJarScopeContext.Provider value={{assistantId:card.anchor?.assistantId||selected,authorName:card.authorName,canFavorite:false,private:card.private}}><ChatHtmlPreview source={card.source}/></SugarJarScopeContext.Provider>
        :card.kind==='text'?<p className="qj-sugar-text">{card.source}</p>
        :<pre><code>{card.source}</code></pre>}
    </article>})():cards.length?<ul className="qj-sugar-cards">{cards.map(row=><li key={row.id}>
      <button type="button" onClick={()=>{setOpen(row.id);setNotice('')}}><span className="qj-sugar-card-label"><i aria-hidden="true">{row.kind==='html'?'✧':row.kind==='text'?'❝':'⌘'}</i><b>{row.title}</b></span><small>{kindLabel(row)}{mine?(row.authorName?' · '+row.authorName:''):' · '+authorLabel(row,scope?.name||'助手',userName)}</small></button>
    </li>)}</ul>:<p className="qj-sugar-empty">{mine
      ?'收藏还是空的。聊天里轻点一句话选「收藏」，文字和代码都能收进这里。'
      :'糖罐还是空的。看到喜欢的网页预览，可以在聊天里存进来。'}</p>}
    {notice&&<p role="status" className="qj-sugar-notice">{notice}</p>}
  </section>
}
