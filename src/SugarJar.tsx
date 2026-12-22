import {ExpandableTextarea} from './ExpandableTextarea'
import {useState,useEffect,type FormEvent} from 'react'
import {ChatHtmlPreview} from './ChatHtmlPreview'
import {writeClipboardText} from './nativeSystem.mjs'
import {readSugarJar,removeSugarCard,saveSugarCard,SUGAR_JAR_UPDATED,type SugarCard,type SugarCardInput} from './sugarJar.mjs'
import {confirmDialog} from './uiDialog'
import {SelectField} from './ThemedFields'
import './SugarJar.css'

type Assistant={id:string;name:string}
const newCard=():SugarCardInput=>({title:'',source:'',kind:'code'})
export function SugarJar({owner,assistants}:{owner:string;assistants:Assistant[]}){
  const [selected,setSelected]=useState(owner)
  const [open,setOpen]=useState<string|null>(null)
  const [draft,setDraft]=useState<SugarCardInput|null>(null)
  const [notice,setNotice]=useState('')
  const [,refresh]=useState(0)
  const scope=assistants.find(item=>item.id===selected)
  useEffect(()=>{
    const update=(event:Event)=>{if((event as CustomEvent).detail===selected||event.type==='storage')refresh(n=>n+1)}
    window.addEventListener(SUGAR_JAR_UPDATED,update);window.addEventListener('storage',update)
    return()=>{window.removeEventListener(SUGAR_JAR_UPDATED,update);window.removeEventListener('storage',update)}
  },[selected])
  let cards:SugarCard[]=[],readError=''
  try{cards=scope?readSugarJar(localStorage,scope.id):[]}catch(error){readError=error instanceof Error?error.message:'糖罐读取失败，原数据已保留'}
  const card=cards.find(row=>row.id===open)
  if(!scope)return <p role="status">找不到这只糖罐。</p>
  const choose=(id:string)=>{setSelected(id);setOpen(null);setDraft(null);setNotice('')}
  function save(event:FormEvent){
    event.preventDefault()
    if(!draft||!scope)return
    try{const result=saveSugarCard(localStorage,scope.id,draft);setOpen(result.id);setDraft(null);refresh(n=>n+1);setNotice('已存进糖罐')}
    catch(error){setNotice(error instanceof Error?error.message:'保存失败')}
  }
  const remove=async(row:SugarCard)=>{
    const selectedScope=scope.id
    if(!await confirmDialog({title:'移出糖罐？',message:'只删这张本地卡，不改原来的聊天。',confirmLabel:'移出'}))return
    try{if(removeSugarCard(localStorage,selectedScope,row.id)){refresh(n=>n+1);setOpen(current=>current===row.id?null:current);setNotice('已移出糖罐')}}
    catch{setNotice('没有删掉，请重试')}
  }
  return <section className="qj-sugar-jar" aria-label="糖罐">
    <div className="qj-sugar-head">
      <span>{scope.name}的糖罐</span>
      <button type="button" disabled={!!readError} onClick={()=>{setDraft(newCard());setOpen(null);setNotice('')}}>新卡片</button>
    </div>
    {assistants.length>1&&<div className="qj-sugar-scopes" role="group" aria-label="选择助手的糖罐">{assistants.map(item=>
      <button type="button" key={item.id} aria-pressed={item.id===scope.id} onClick={()=>choose(item.id)}>{item.name}</button>
    )}</div>}
    {readError?<p role="alert">{readError}</p>:draft?<form className="qj-sugar-form" onSubmit={save}>
      <label>卡片名称<input maxLength={64} value={draft.title} onChange={e=>setDraft({...draft,title:e.currentTarget.value})}/></label>
      <label>类型<SelectField ariaLabel="类型" value={draft.kind} options={[{value:'code',label:'代码片段'},{value:'html',label:'HTML 动画'}]} onChange={next=>setDraft({...draft,kind:next==='html'?'html':'code'})}/></label>
      <ExpandableTextarea fieldLabel="源码" required maxLength={40000} value={draft.source} spellCheck={false} onChange={e=>setDraft({...draft,source:e.currentTarget.value})}/>
      <div className="qj-sugar-actions"><button type="button" onClick={()=>setDraft(null)}>取消</button><button type="submit">保存</button></div>
    </form>:card?<article className="qj-sugar-card" key={card.id}>
      <div className="qj-sugar-actions">
        <button type="button" onClick={()=>{setOpen(null);setNotice('')}}>返回卡片</button>
        <button type="button" onClick={()=>setDraft(card)}>编辑</button>
        <button type="button" onClick={()=>void writeClipboardText(card.source).then(ok=>setNotice(ok?'已复制源码':'复制失败'))}>复制源码</button>
        <button type="button" onClick={()=>void remove(card)}>移出</button>
      </div>
      <h2>{card.title}</h2>
      {card.kind==='html'?<ChatHtmlPreview source={card.source}/>:<pre><code>{card.source}</code></pre>}
    </article>:cards.length?<ul className="qj-sugar-cards">{cards.map(row=><li key={row.id}>
      <button type="button" onClick={()=>{setOpen(row.id);setNotice('')}}><b>{row.title}</b><small>{row.kind==='html'?'HTML 动画':'代码片段'}</small></button>
    </li>)}</ul>:<p className="qj-sugar-empty">糖罐还是空的。看到喜欢的网页预览，可以在聊天里存进来。</p>}
    {notice&&<p role="status" className="qj-sugar-notice">{notice}</p>}
  </section>
}
